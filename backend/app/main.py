import math
import sqlite3
from typing import Dict, List, Optional
import httpx
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from app.gps_validator import fetch_all_india_live_vehicles, fetch_network_status
from app.gtfs_store import (
    STATE_CENTERS,
    STATE_COLORS,
    ensure_feed_cached,
    get_feed_meta,
    get_india_bus_feeds,
    get_sqlite_conn,
    list_cached_feed_ids,
)
from app.models import (
    CityNetwork,
    DepartureItem,
    GeocodeSuggestion,
    JourneyLeg,
    JourneyOption,
    LiveVehiclesResponse,
    NetworkStatus,
    OrderedStop,
    RouteDetail,
    RouteScheduleSummary,
    RouteSummary,
    StopSummary,
)

app = FastAPI(
    title="Z Transit API — All India",
    description="India-wide Public Transport API backed by Reclaim City GTFS/GTFS-RT, OpenStreetMap Nominatim, and Neon.",
    version="2.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

_geocode_cache: Dict[str, List[GeocodeSuggestion]] = {}


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def _resolve_target_feeds(state: Optional[str], network: Optional[str]) -> List[str]:
    cached = set(list_cached_feed_ids())
    if network and network not in ("all", ""):
        # Ensure requested feed is cached on demand
        if network not in cached:
            ensure_feed_cached(network)
        return [network]

    feeds = get_india_bus_feeds()
    if state and state not in ("All India", ""):
        matched = [f["feed_id"] for f in feeds if f["state"].lower() == state.lower()]
        # Return cached ones first; if none cached for that state, cache the first feed automatically
        cached_in_state = [fid for fid in matched if fid in cached]
        if cached_in_state:
            return cached_in_state
        if matched:
            ensure_feed_cached(matched[0])
            return [matched[0]]
        return []

    return sorted(cached)


def _nearest_stop_across_cached(lat: float, lon: float, state_hint: Optional[str] = None) -> Optional[StopSummary]:
    feeds_map = {f["feed_id"]: f for f in get_india_bus_feeds()}
    cached_ids = list_cached_feed_ids()
    # Prefer feeds matching state_hint first, then search all cached feeds
    best: Optional[StopSummary] = None
    best_dist = float("inf")

    for fid in cached_ids:
        meta = feeds_map.get(fid, {})
        conn = get_sqlite_conn(fid)
        try:
            # Fast bounding-box prefilter (+/- 1.2 deg ~ 130km)
            rows = conn.execute(
                """
                SELECT stop_id, stop_code, stop_name, stop_lat, stop_lon
                FROM stops
                WHERE ABS(stop_lat - ?) < 1.2 AND ABS(stop_lon - ?) < 1.2
                """,
                (lat, lon),
            ).fetchall()
            for r in rows:
                d = _haversine_km(lat, lon, r["stop_lat"], r["stop_lon"])
                if d < best_dist:
                    best_dist = d
                    best = StopSummary(
                        feed_id=fid,
                        state=meta.get("state"),
                        network_name=meta.get("name"),
                        stop_id=r["stop_id"],
                        stop_code=r["stop_code"],
                        stop_name=r["stop_name"],
                        stop_lat=r["stop_lat"],
                        stop_lon=r["stop_lon"],
                        distance_km=round(d, 2),
                    )
        finally:
            conn.close()
    return best


@app.get("/api/v1/india/feeds")
def list_india_feeds():
    feeds = get_india_bus_feeds()
    states = sorted({f["state"] for f in feeds if f["state"]})
    return {
        "count": len(feeds),
        "states": ["All India"] + states,
        "state_colors": STATE_COLORS,
        "state_centers": STATE_CENTERS,
        "feeds": feeds,
    }


@app.post("/api/v1/india/ingest/{feed_id}")
def ingest_feed_endpoint(feed_id: str):
    try:
        p = ensure_feed_cached(feed_id)
        return {"ok": True, "feed_id": feed_id, "size_mb": round(p.stat().st_size / 1024 / 1024, 2)}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Failed to ingest {feed_id}: {exc}")


@app.get("/api/v1/cities", response_model=List[CityNetwork])
def list_cities():
    feeds = get_india_bus_feeds()
    return [
        CityNetwork(
            feed_id=f["feed_id"],
            network_name=f["name"],
            state=f["state"],
            city=f["city"],
            has_realtime=f["has_realtime"],
            realtime_network_id=f["feed_id"] if f["has_realtime"] else None,
            state_color=f["state_color"],
            is_cached=f["is_cached"],
        )
        for f in feeds
    ]


@app.get("/api/v1/geocode", response_model=List[GeocodeSuggestion])
def geocode_india_place(
    q: str = Query(..., min_length=2),
    state: Optional[str] = Query(None),
):
    query = q.strip()
    if state and state != "All India" and state.lower() not in query.lower():
        full_q = f"{query}, {state}, India"
    else:
        full_q = f"{query}, India"

    cache_key = full_q.lower()
    if cache_key in _geocode_cache:
        return _geocode_cache[cache_key]

    try:
        with httpx.Client(timeout=8.0, headers={"User-Agent": "ZTransit-India-BusApp/2.0"}) as client:
            resp = client.get(
                "https://nominatim.openstreetmap.org/search",
                params={"q": full_q, "countrycodes": "in", "format": "jsonv2", "addressdetails": 1, "limit": 5},
            )
            resp.raise_for_status()
            data = resp.json()
    except Exception:
        return []

    results: List[GeocodeSuggestion] = []
    for item in data:
        addr = item.get("address") or {}
        st = addr.get("state")
        dist = addr.get("state_district") or addr.get("county") or addr.get("city") or addr.get("town")
        lat = float(item["lat"])
        lon = float(item["lon"])
        nearest = _nearest_stop_across_cached(lat, lon, st)
        parts = [p.strip() for p in (item.get("display_name") or "").split(",")]
        short = ", ".join(parts[:3]) if parts else query
        results.append(
            GeocodeSuggestion(
                display_name=item.get("display_name") or short,
                short_name=short,
                state=st,
                district=dist,
                lat=lat,
                lon=lon,
                nearest_stop=nearest,
            )
        )
    _geocode_cache[cache_key] = results
    return results


@app.get("/api/v1/routes", response_model=List[RouteSummary])
def search_routes(
    network: str = Query("all"),
    state: Optional[str] = Query(None),
    q: str = Query("", description="Search by route number or name"),
    limit: int = Query(40, ge=1, le=120),
):
    feed_ids = _resolve_target_feeds(state, network)
    if not feed_ids:
        return []

    feeds_map = {f["feed_id"]: f for f in get_india_bus_feeds()}
    q_clean = q.strip()
    like_q = f"%{q_clean}%"
    prefix_q = f"{q_clean}%"

    results: List[RouteSummary] = []
    per_feed_limit = max(10, limit // max(1, len(feed_ids)) + 5)

    for fid in feed_ids:
        meta = feeds_map.get(fid, {})
        conn = get_sqlite_conn(fid)
        try:
            rows = conn.execute(
                """
                SELECT route_id, route_short_name, route_long_name, route_type, agency_id
                FROM routes
                WHERE route_short_name LIKE ? OR route_long_name LIKE ? OR route_id LIKE ?
                ORDER BY
                  CASE
                    WHEN LOWER(route_short_name) = LOWER(?) THEN 0
                    WHEN route_short_name LIKE ? THEN 1
                    ELSE 2
                  END,
                  route_short_name,
                  route_long_name
                LIMIT ?
                """,
                (like_q, like_q, like_q, q_clean, prefix_q, per_feed_limit),
            ).fetchall()
            for r in rows:
                results.append(
                    RouteSummary(
                        feed_id=fid,
                        state=meta.get("state"),
                        network_name=meta.get("name"),
                        route_id=r["route_id"],
                        route_short_name=r["route_short_name"] or r["route_id"],
                        route_long_name=r["route_long_name"] or "",
                        route_type=r["route_type"] or 3,
                        agency_id=r["agency_id"],
                    )
                )
        finally:
            conn.close()

    # Sort exact short-name matches first across feeds
    results.sort(
        key=lambda x: (
            0 if x.route_short_name.lower() == q_clean.lower() else 1 if x.route_short_name.lower().startswith(q_clean.lower()) else 2,
            x.route_short_name,
        )
    )
    return results[:limit]


@app.get("/api/v1/routes/{route_id}", response_model=RouteDetail)
def get_route_detail(
    route_id: str,
    network: str = Query("mtc"),
    direction: int = Query(0, ge=0, le=1),
):
    feeds_map = {f["feed_id"]: f for f in get_india_bus_feeds()}
    meta = feeds_map.get(network, {})
    conn = get_sqlite_conn(network)
    try:
        r = conn.execute(
            "SELECT route_id, route_short_name, route_long_name, route_type, agency_id FROM routes WHERE route_id = ?",
            (route_id,),
        ).fetchone()
        if not r:
            raise HTTPException(status_code=404, detail="Route not found")

        route = RouteSummary(
            feed_id=network,
            state=meta.get("state"),
            network_name=meta.get("name"),
            route_id=r["route_id"],
            route_short_name=r["route_short_name"] or r["route_id"],
            route_long_name=r["route_long_name"] or "",
            route_type=r["route_type"] or 3,
            agency_id=r["agency_id"],
        )

        # Count total daily trips and fetch representative trip with most stops for direction
        trip_count_row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM trips WHERE route_id = ?", (route_id,)
        ).fetchone()
        trips_per_day = int(trip_count_row["cnt"]) if trip_count_row else 0

        trip_row = conn.execute(
            """
            SELECT t.trip_id, t.trip_headsign, t.shape_id, t.service_id
            FROM trips t
            JOIN (
                SELECT trip_id, COUNT(*) AS cnt FROM stop_times GROUP BY trip_id
            ) sc ON sc.trip_id = t.trip_id
            WHERE t.route_id = ?
            ORDER BY CASE WHEN t.direction_id = ? THEN 0 ELSE 1 END, sc.cnt DESC
            LIMIT 1
            """,
            (route_id, direction),
        ).fetchone()

        if not trip_row:
            return RouteDetail(feed_id=network, route=route)

        trip_id = trip_row["trip_id"]
        headsign = trip_row["trip_headsign"]
        shape_id = trip_row["shape_id"]
        service_id = trip_row["service_id"]

        # Operating days from calendar
        op_days: List[str] = []
        if service_id:
            cal = conn.execute("SELECT * FROM calendar WHERE service_id = ?", (service_id,)).fetchone()
            if cal:
                for day_col, label in [
                    ("monday", "Mon"),
                    ("tuesday", "Tue"),
                    ("wednesday", "Wed"),
                    ("thursday", "Thu"),
                    ("friday", "Fri"),
                    ("saturday", "Sat"),
                    ("sunday", "Sun"),
                ]:
                    if cal[day_col]:
                        op_days.append(label)
        if not op_days:
            op_days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

        # All departure times for this route & direction (first stop departure of each trip)
        dep_rows = conn.execute(
            """
            SELECT MIN(st.departure_time) AS first_dep
            FROM trips t
            JOIN stop_times st ON st.trip_id = t.trip_id
            WHERE t.route_id = ? AND t.direction_id = ? AND st.departure_time <> ''
            GROUP BY t.trip_id
            ORDER BY first_dep
            """,
            (route_id, direction),
        ).fetchall()
        departures = sorted({row["first_dep"] for row in dep_rows if row["first_dep"]})
        if not departures:
            # Fallback across both directions
            dep_rows = conn.execute(
                """
                SELECT MIN(st.departure_time) AS first_dep
                FROM trips t
                JOIN stop_times st ON st.trip_id = t.trip_id
                WHERE t.route_id = ? AND st.departure_time <> ''
                GROUP BY t.trip_id
                ORDER BY first_dep
                """,
                (route_id,),
            ).fetchall()
            departures = sorted({row["first_dep"] for row in dep_rows if row["first_dep"]})

        schedule = RouteScheduleSummary(
            trips_per_day=trips_per_day,
            operating_days=op_days,
            first_departure=departures[0] if departures else None,
            last_departure=departures[-1] if departures else None,
            departures=departures[:80],
        )

        stop_rows = conn.execute(
            """
            SELECT st.stop_sequence, s.stop_id, s.stop_name, s.stop_lat, s.stop_lon, st.arrival_time, st.departure_time
            FROM stop_times st
            JOIN stops s ON s.stop_id = st.stop_id
            WHERE st.trip_id = ?
            ORDER BY st.stop_sequence
            """,
            (trip_id,),
        ).fetchall()

        stops = [
            OrderedStop(
                stop_sequence=row["stop_sequence"],
                stop_id=row["stop_id"],
                stop_name=row["stop_name"],
                stop_lat=row["stop_lat"],
                stop_lon=row["stop_lon"],
                arrival_time=row["arrival_time"],
                departure_time=row["departure_time"],
            )
            for row in stop_rows
        ]

        shape_pts: List[List[float]] = []
        if shape_id:
            s_rows = conn.execute(
                "SELECT shape_pt_lon, shape_pt_lat FROM shapes WHERE shape_id = ? ORDER BY shape_pt_sequence",
                (shape_id,),
            ).fetchall()
            shape_pts = [[r["shape_pt_lon"], r["shape_pt_lat"]] for r in s_rows]

        if not shape_pts and len(stops) > 1:
            shape_pts = [[s.stop_lon, s.stop_lat] for s in stops]

        return RouteDetail(
            feed_id=network,
            route=route,
            trip_id=trip_id,
            trip_headsign=headsign,
            stops=stops,
            shape=shape_pts,
            schedule=schedule,
        )
    finally:
        conn.close()


@app.get("/api/v1/stops", response_model=List[StopSummary])
def search_stops(
    network: str = Query("all"),
    state: Optional[str] = Query(None),
    q: str = Query("", description="Search stop name"),
    lat: Optional[float] = Query(None),
    lon: Optional[float] = Query(None),
    limit: int = Query(30, ge=1, le=100),
):
    feed_ids = _resolve_target_feeds(state, network)
    if not feed_ids:
        return []

    feeds_map = {f["feed_id"]: f for f in get_india_bus_feeds()}
    q_clean = q.strip()
    results: List[StopSummary] = []

    for fid in feed_ids:
        meta = feeds_map.get(fid, {})
        conn = get_sqlite_conn(fid)
        try:
            if lat is not None and lon is not None and not q_clean:
                rows = conn.execute(
                    """
                    SELECT stop_id, stop_code, stop_name, stop_lat, stop_lon
                    FROM stops
                    WHERE ABS(stop_lat - ?) < 0.8 AND ABS(stop_lon - ?) < 0.8
                    """,
                    (lat, lon),
                ).fetchall()
                for r in rows:
                    d = _haversine_km(lat, lon, r["stop_lat"], r["stop_lon"])
                    results.append(
                        StopSummary(
                            feed_id=fid,
                            state=meta.get("state"),
                            network_name=meta.get("name"),
                            stop_id=r["stop_id"],
                            stop_code=r["stop_code"],
                            stop_name=r["stop_name"],
                            stop_lat=r["stop_lat"],
                            stop_lon=r["stop_lon"],
                            distance_km=round(d, 2),
                        )
                    )
            else:
                # Split comma queries like "Hastampatti, Salem" -> search tokens too
                tokens = [t.strip() for t in q_clean.split(",") if t.strip()]
                like_main = f"%{tokens[0] if tokens else q_clean}%"
                rows = conn.execute(
                    """
                    SELECT stop_id, stop_code, stop_name, stop_lat, stop_lon
                    FROM stops
                    WHERE stop_name LIKE ? OR stop_id LIKE ?
                    ORDER BY
                      CASE WHEN LOWER(stop_name) = LOWER(?) THEN 0
                           WHEN stop_name LIKE ? THEN 1
                           ELSE 2 END,
                      stop_name
                    LIMIT ?
                    """,
                    (like_main, like_main, q_clean, f"{tokens[0] if tokens else q_clean}%", 20),
                ).fetchall()

                # If first token ("Hastampatti") had no GTFS match, try second token ("Salem")!
                if not rows and len(tokens) > 1:
                    like_sec = f"%{tokens[1]}%"
                    rows = conn.execute(
                        "SELECT stop_id, stop_code, stop_name, stop_lat, stop_lon FROM stops WHERE stop_name LIKE ? ORDER BY stop_name LIMIT ?",
                        (like_sec, 15),
                    ).fetchall()

                for r in rows:
                    results.append(
                        StopSummary(
                            feed_id=fid,
                            state=meta.get("state"),
                            network_name=meta.get("name"),
                            stop_id=r["stop_id"],
                            stop_code=r["stop_code"],
                            stop_name=r["stop_name"],
                            stop_lat=r["stop_lat"],
                            stop_lon=r["stop_lon"],
                        )
                    )
        finally:
            conn.close()

    if lat is not None and lon is not None and not q_clean:
        results.sort(key=lambda s: s.distance_km if s.distance_km is not None else 9999)
    else:
        results.sort(
            key=lambda s: (
                0 if s.stop_name.lower() == q_clean.lower() else 1 if s.stop_name.lower().startswith(q_clean.lower()) else 2,
                s.stop_name,
            )
        )
    return results[:limit]


@app.get("/api/v1/stops/{stop_id}/departures", response_model=List[DepartureItem])
def get_stop_departures(
    stop_id: str,
    network: str = Query("mtc"),
    after_time: Optional[str] = Query(None),
    limit: int = Query(40, ge=1, le=100),
):
    conn = get_sqlite_conn(network)
    try:
        if after_time:
            rows = conn.execute(
                """
                SELECT st.trip_id, t.route_id, r.route_short_name, r.route_long_name, t.trip_headsign, st.departure_time
                FROM stop_times st
                JOIN trips t ON t.trip_id = st.trip_id
                JOIN routes r ON r.route_id = t.route_id
                WHERE st.stop_id = ? AND st.departure_time >= ?
                ORDER BY st.departure_time
                LIMIT ?
                """,
                (stop_id, after_time, limit),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT st.trip_id, t.route_id, r.route_short_name, r.route_long_name, t.trip_headsign, st.departure_time
                FROM stop_times st
                JOIN trips t ON t.trip_id = st.trip_id
                JOIN routes r ON r.route_id = t.route_id
                WHERE st.stop_id = ?
                ORDER BY st.departure_time
                LIMIT ?
                """,
                (stop_id, limit),
            ).fetchall()

        return [
            DepartureItem(
                feed_id=network,
                trip_id=r["trip_id"],
                route_id=r["route_id"],
                route_short_name=r["route_short_name"] or r["route_id"],
                route_long_name=r["route_long_name"] or "",
                trip_headsign=r["trip_headsign"],
                departure_time=r["departure_time"] or "",
            )
            for r in rows
        ]
    finally:
        conn.close()


def _load_shape(conn: sqlite3.Connection, shape_id: str, fallback_pts: List[List[float]]) -> List[List[float]]:
    if shape_id:
        pts = conn.execute(
            "SELECT shape_pt_lon, shape_pt_lat FROM shapes WHERE shape_id = ? ORDER BY shape_pt_sequence",
            (shape_id,),
        ).fetchall()
        if pts:
            return [[p["shape_pt_lon"], p["shape_pt_lat"]] for p in pts]
    return fallback_pts


def _query_same_feed_journeys(conn: sqlite3.Connection, feed_id: str, meta: dict, from_stop_id: str, to_stop_id: str, limit: int = 5) -> List[JourneyOption]:
    f_row = conn.execute("SELECT stop_lat, stop_lon FROM stops WHERE stop_id = ?", (from_stop_id,)).fetchone()
    t_row = conn.execute("SELECT stop_lat, stop_lon FROM stops WHERE stop_id = ?", (to_stop_id,)).fetchone()
    if not f_row or not t_row:
        return []

    from_cluster = [
        r["stop_id"]
        for r in conn.execute(
            "SELECT stop_id FROM stops WHERE ABS(stop_lat - ?) < 0.004 AND ABS(stop_lon - ?) < 0.004",
            (f_row["stop_lat"], f_row["stop_lon"]),
        ).fetchall()
    ] or [from_stop_id]
    to_cluster = [
        r["stop_id"]
        for r in conn.execute(
            "SELECT stop_id FROM stops WHERE ABS(stop_lat - ?) < 0.004 AND ABS(stop_lon - ?) < 0.004",
            (t_row["stop_lat"], t_row["stop_lon"]),
        ).fetchall()
    ] or [to_stop_id]

    f_ph = ",".join("?" for _ in from_cluster)
    t_ph = ",".join("?" for _ in to_cluster)

    direct_rows = conn.execute(
        f"""
        SELECT t.route_id, r.route_short_name, r.route_long_name,
               s1.stop_id AS f_id, s1.stop_name AS f_name, s1.stop_lon AS f_lon, s1.stop_lat AS f_lat,
               s2.stop_id AS t_id, s2.stop_name AS t_name, s2.stop_lon AS t_lon, s2.stop_lat AS t_lat,
               st1.departure_time, st2.arrival_time,
               (st2.stop_sequence - st1.stop_sequence) AS stops_count,
               t.shape_id
        FROM stop_times st1
        JOIN stop_times st2 ON st1.trip_id = st2.trip_id
        JOIN trips t ON t.trip_id = st1.trip_id
        JOIN routes r ON r.route_id = t.route_id
        JOIN stops s1 ON s1.stop_id = st1.stop_id
        JOIN stops s2 ON s2.stop_id = st2.stop_id
        WHERE st1.stop_id IN ({f_ph})
          AND st2.stop_id IN ({t_ph})
          AND st2.stop_sequence > st1.stop_sequence
        GROUP BY t.route_id
        ORDER BY stops_count, st1.departure_time
        LIMIT ?
        """,
        (*from_cluster, *to_cluster, limit),
    ).fetchall()

    options: List[JourneyOption] = []
    for row in direct_rows:
        shape = _load_shape(
            conn,
            row["shape_id"],
            [[row["f_lon"], row["f_lat"]], [row["t_lon"], row["t_lat"]]],
        )
        leg = JourneyLeg(
            feed_id=feed_id,
            network_name=meta.get("name"),
            state=meta.get("state"),
            route_id=row["route_id"],
            route_short_name=row["route_short_name"] or row["route_id"],
            route_long_name=row["route_long_name"] or "",
            from_stop_id=row["f_id"],
            from_stop_name=row["f_name"],
            to_stop_id=row["t_id"],
            to_stop_name=row["t_name"],
            departure_time=row["departure_time"] or "",
            arrival_time=row["arrival_time"] or "",
            stops_count=int(row["stops_count"]),
            shape=shape,
        )
        options.append(JourneyOption(type="direct", total_stops=leg.stops_count, legs=[leg]))

    if len(options) < 2:
        t_rows = conn.execute(
            f"""
            WITH leg1 AS (
                SELECT t.route_id AS r1_id, r.route_short_name AS r1_short, r.route_long_name AS r1_long,
                       st1.stop_id AS f_id, s1.stop_name AS f_name, s1.stop_lon AS f_lon, s1.stop_lat AS f_lat,
                       st2.stop_id AS x_id, sx.stop_name AS x_name, sx.stop_lon AS x_lon, sx.stop_lat AS x_lat,
                       st1.departure_time AS dep1, st2.arrival_time AS arr1,
                       (st2.stop_sequence - st1.stop_sequence) AS cnt1, t.shape_id AS shape1
                FROM stop_times st1
                JOIN stop_times st2 ON st1.trip_id = st2.trip_id
                JOIN trips t ON t.trip_id = st1.trip_id
                JOIN routes r ON r.route_id = t.route_id
                JOIN stops s1 ON s1.stop_id = st1.stop_id
                JOIN stops sx ON sx.stop_id = st2.stop_id
                WHERE st1.stop_id IN ({f_ph}) AND st2.stop_sequence > st1.stop_sequence
                LIMIT 160
            ),
            leg2 AS (
                SELECT t.route_id AS r2_id, r.route_short_name AS r2_short, r.route_long_name AS r2_long,
                       st1.stop_id AS x_id,
                       st2.stop_id AS t_id, s2.stop_name AS t_name, s2.stop_lon AS t_lon, s2.stop_lat AS t_lat,
                       st1.departure_time AS dep2, st2.arrival_time AS arr2,
                       (st2.stop_sequence - st1.stop_sequence) AS cnt2, t.shape_id AS shape2
                FROM stop_times st1
                JOIN stop_times st2 ON st1.trip_id = st2.trip_id
                JOIN trips t ON t.trip_id = st1.trip_id
                JOIN routes r ON r.route_id = t.route_id
                JOIN stops s2 ON s2.stop_id = st2.stop_id
                WHERE st2.stop_id IN ({t_ph}) AND st2.stop_sequence > st1.stop_sequence
                LIMIT 160
            )
            SELECT l1.*, l2.r2_id, l2.r2_short, l2.r2_long, l2.t_id, l2.t_name, l2.t_lon, l2.t_lat, l2.dep2, l2.arr2, l2.cnt2, l2.shape2
            FROM leg1 l1
            JOIN leg2 l2 ON l1.x_id = l2.x_id AND l1.r1_id <> l2.r2_id
            GROUP BY l1.r1_id, l2.r2_id
            ORDER BY (l1.cnt1 + l2.cnt2)
            LIMIT 3
            """,
            (*from_cluster, *to_cluster),
        ).fetchall()
        for row in t_rows:
            s1 = _load_shape(conn, row["shape1"], [[row["f_lon"], row["f_lat"]], [row["x_lon"], row["x_lat"]]])
            s2 = _load_shape(conn, row["shape2"], [[row["x_lon"], row["x_lat"]], [row["t_lon"], row["t_lat"]]])
            l1 = JourneyLeg(
                feed_id=feed_id,
                network_name=meta.get("name"),
                state=meta.get("state"),
                route_id=row["r1_id"],
                route_short_name=row["r1_short"] or row["r1_id"],
                route_long_name=row["r1_long"] or "",
                from_stop_id=row["f_id"],
                from_stop_name=row["f_name"],
                to_stop_id=row["x_id"],
                to_stop_name=row["x_name"],
                departure_time=row["dep1"] or "",
                arrival_time=row["arr1"] or "",
                stops_count=int(row["cnt1"]),
                shape=s1,
            )
            l2 = JourneyLeg(
                feed_id=feed_id,
                network_name=meta.get("name"),
                state=meta.get("state"),
                route_id=row["r2_id"],
                route_short_name=row["r2_short"] or row["r2_id"],
                route_long_name=row["r2_long"] or "",
                from_stop_id=row["x_id"],
                from_stop_name=row["x_name"],
                to_stop_id=row["t_id"],
                to_stop_name=row["t_name"],
                departure_time=row["dep2"] or "",
                arrival_time=row["arr2"] or "",
                stops_count=int(row["cnt2"]),
                shape=s2,
            )
            options.append(JourneyOption(type="transfer", total_stops=l1.stops_count + l2.stops_count, legs=[l1, l2]))
    return options


@app.get("/api/v1/journeys", response_model=List[JourneyOption])
def plan_journey(
    from_stop_id: str = Query(...),
    to_stop_id: str = Query(...),
    from_feed: str = Query("mtc"),
    to_feed: str = Query("mtc"),
    limit: int = Query(6, ge=1, le=15),
):
    feeds_map = {f["feed_id"]: f for f in get_india_bus_feeds()}

    # 1. If both stops are in the same feed, search directly inside it
    if from_feed == to_feed:
        if from_stop_id == to_stop_id:
            raise HTTPException(status_code=400, detail="Origin and destination stops must be different")
        conn = get_sqlite_conn(from_feed)
        try:
            opts = _query_same_feed_journeys(conn, from_feed, feeds_map.get(from_feed, {}), from_stop_id, to_stop_id, limit)
            if opts:
                return opts
        finally:
            conn.close()

    # 2. Cross-feed / Intercity / State-to-State routing!
    # Get coordinates of origin and destination stops
    c_from = get_sqlite_conn(from_feed)
    c_to = get_sqlite_conn(to_feed)
    try:
        f_stop = c_from.execute("SELECT stop_name, stop_lat, stop_lon FROM stops WHERE stop_id = ?", (from_stop_id,)).fetchone()
        t_stop = c_to.execute("SELECT stop_name, stop_lat, stop_lon FROM stops WHERE stop_id = ?", (to_stop_id,)).fetchone()
    finally:
        c_from.close()
        c_to.close()

    if not f_stop or not t_stop:
        raise HTTPException(status_code=404, detail="Origin or destination stop not found")

    # Try intercity state feeds that contain stops near BOTH origin and destination (e.g. tnstc, ksrtc, apsrtc, msrtc, gsrtc, rjrtc, hr)
    state_intercity_feeds = ["tnstc", "ksrtc", "apsrtc", "msrtc", "gsrtc", "hr", "rjrtc"]
    cached_set = set(list_cached_feed_ids())
    results: List[JourneyOption] = []

    for ic_fid in state_intercity_feeds:
        if ic_fid not in cached_set:
            continue
        ic_conn = get_sqlite_conn(ic_fid)
        try:
            # Find nearest stop in this state/intercity feed to origin & destination (within ~45 km)
            near_f = ic_conn.execute(
                "SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops WHERE ABS(stop_lat - ?) < 0.45 AND ABS(stop_lon - ?) < 0.45",
                (f_stop["stop_lat"], f_stop["stop_lon"]),
            ).fetchall()
            near_t = ic_conn.execute(
                "SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops WHERE ABS(stop_lat - ?) < 0.45 AND ABS(stop_lon - ?) < 0.45",
                (t_stop["stop_lat"], t_stop["stop_lon"]),
            ).fetchall()
            if not near_f or not near_t:
                continue

            best_f = min(near_f, key=lambda r: _haversine_km(f_stop["stop_lat"], f_stop["stop_lon"], r["stop_lat"], r["stop_lon"]))
            best_t = min(near_t, key=lambda r: _haversine_km(t_stop["stop_lat"], t_stop["stop_lon"], r["stop_lat"], r["stop_lon"]))
            if best_f["stop_id"] == best_t["stop_id"]:
                continue

            ic_opts = _query_same_feed_journeys(ic_conn, ic_fid, feeds_map.get(ic_fid, {}), best_f["stop_id"], best_t["stop_id"], limit=3)
            for opt in ic_opts:
                opt.type = "interstate" if from_feed != to_feed else "intercity"
                opt.summary = f"Via {feeds_map.get(ic_fid, {}).get('name', ic_fid.upper())}"
                results.append(opt)
        finally:
            ic_conn.close()

    if results:
        return results[:limit]

    # 3. Multi-State 2-Feed Bridge (e.g. Tamil Nadu (tnstc) -> Karnataka (ksrtc) via Bengaluru/Hosur/Chennai hub!)
    hub_feeds = [fid for fid in state_intercity_feeds if fid in cached_set]
    for f1 in hub_feeds:
        c1 = get_sqlite_conn(f1)
        try:
            near_f1 = c1.execute(
                "SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops WHERE ABS(stop_lat - ?) < 0.5 AND ABS(stop_lon - ?) < 0.5",
                (f_stop["stop_lat"], f_stop["stop_lon"]),
            ).fetchall()
            if not near_f1:
                continue
            start_s1 = min(near_f1, key=lambda r: _haversine_km(f_stop["stop_lat"], f_stop["stop_lon"], r["stop_lat"], r["stop_lon"]))
            # All stops reachable from start_s1 in feed f1
            reachable1 = c1.execute(
                """
                SELECT DISTINCT s2.stop_id, s2.stop_name, s2.stop_lat, s2.stop_lon, t.route_id, r.route_short_name, r.route_long_name,
                       st1.departure_time, st2.arrival_time, (st2.stop_sequence - st1.stop_sequence) AS cnt, t.shape_id
                FROM stop_times st1
                JOIN stop_times st2 ON st1.trip_id = st2.trip_id
                JOIN trips t ON t.trip_id = st1.trip_id
                JOIN routes r ON r.route_id = t.route_id
                JOIN stops s2 ON s2.stop_id = st2.stop_id
                WHERE st1.stop_id = ? AND st2.stop_sequence > st1.stop_sequence
                GROUP BY s2.stop_id
                LIMIT 60
                """,
                (start_s1["stop_id"],),
            ).fetchall()
        finally:
            c1.close()

        if not reachable1:
            continue

        for f2 in hub_feeds:
            if f2 == f1:
                continue
            c2 = get_sqlite_conn(f2)
            try:
                near_t2 = c2.execute(
                    "SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops WHERE ABS(stop_lat - ?) < 0.5 AND ABS(stop_lon - ?) < 0.5",
                    (t_stop["stop_lat"], t_stop["stop_lon"]),
                ).fetchall()
                if not near_t2:
                    continue
                end_s2 = min(near_t2, key=lambda r: _haversine_km(t_stop["stop_lat"], t_stop["stop_lon"], r["stop_lat"], r["stop_lon"]))

                # Find overlapping hub city within ~12 km between reachable1 and stops in f2 that reach end_s2
                f2_stops = c2.execute(
                    """
                    SELECT DISTINCT s1.stop_id, s1.stop_name, s1.stop_lat, s1.stop_lon, t.route_id, r.route_short_name, r.route_long_name,
                           st1.departure_time, st2.arrival_time, (st2.stop_sequence - st1.stop_sequence) AS cnt, t.shape_id
                    FROM stop_times st1
                    JOIN stop_times st2 ON st1.trip_id = st2.trip_id
                    JOIN trips t ON t.trip_id = st1.trip_id
                    JOIN routes r ON r.route_id = t.route_id
                    JOIN stops s1 ON s1.stop_id = st1.stop_id
                    WHERE st2.stop_id = ? AND st2.stop_sequence > st1.stop_sequence
                    GROUP BY s1.stop_id
                    LIMIT 60
                    """,
                    (end_s2["stop_id"],),
                ).fetchall()

                for r1 in reachable1:
                    for r2 in f2_stops:
                        if _haversine_km(r1["stop_lat"], r1["stop_lon"], r2["stop_lat"], r2["stop_lon"]) < 15.0:
                            c1_re = get_sqlite_conn(f1)
                            s1_shape = _load_shape(c1_re, r1["shape_id"], [[start_s1["stop_lon"], start_s1["stop_lat"]], [r1["stop_lon"], r1["stop_lat"]]])
                            c1_re.close()
                            s2_shape = _load_shape(c2, r2["shape_id"], [[r2["stop_lon"], r2["stop_lat"]], [end_s2["stop_lon"], end_s2["stop_lat"]]])

                            leg1 = JourneyLeg(
                                feed_id=f1,
                                network_name=feeds_map.get(f1, {}).get("name"),
                                state=feeds_map.get(f1, {}).get("state"),
                                route_id=r1["route_id"],
                                route_short_name=r1["route_short_name"] or r1["route_id"],
                                route_long_name=r1["route_long_name"] or "",
                                from_stop_id=start_s1["stop_id"],
                                from_stop_name=start_s1["stop_name"],
                                to_stop_id=r1["stop_id"],
                                to_stop_name=r1["stop_name"],
                                departure_time=r1["departure_time"] or "",
                                arrival_time=r1["arrival_time"] or "",
                                stops_count=int(r1["cnt"]),
                                shape=s1_shape,
                            )
                            leg2 = JourneyLeg(
                                feed_id=f2,
                                network_name=feeds_map.get(f2, {}).get("name"),
                                state=feeds_map.get(f2, {}).get("state"),
                                route_id=r2["route_id"],
                                route_short_name=r2["route_short_name"] or r2["route_id"],
                                route_long_name=r2["route_long_name"] or "",
                                from_stop_id=r2["stop_id"],
                                from_stop_name=r2["stop_name"],
                                to_stop_id=end_s2["stop_id"],
                                to_stop_name=end_s2["stop_name"],
                                departure_time=r2["departure_time"] or "",
                                arrival_time=r2["arrival_time"] or "",
                                stops_count=int(r2["cnt"]),
                                shape=s2_shape,
                            )
                            return [
                                JourneyOption(
                                    type="interstate",
                                    total_stops=leg1.stops_count + leg2.stops_count,
                                    summary=f"Inter-State via {r1['stop_name']} ({feeds_map.get(f1, {}).get('state')} → {feeds_map.get(f2, {}).get('state')})",
                                    legs=[leg1, leg2],
                                )
                            ]
            finally:
                c2.close()

    return []


@app.get("/api/v1/vehicles/live", response_model=LiveVehiclesResponse)
async def get_live_vehicles(
    network: str = Query("all"),
    state: Optional[str] = Query(None),
):
    return await fetch_all_india_live_vehicles(
        state_filter=state,
        feed_filter=None if network in ("all", "") else network,
    )


@app.get("/api/v1/networks/{network_id}/status", response_model=NetworkStatus)
def get_network_status(network_id: str):
    return fetch_network_status(network_id=network_id)
