import math
import sqlite3
from typing import Dict, List, Optional, Tuple
import httpx
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from app.gps_validator import fetch_all_india_live_vehicles, fetch_network_status
from app.gtfs_store import (
    STATE_CENTERS,
    STATE_COLORS,
    STATEWIDE_FEEDS,
    ensure_feed_cached,
    get_districts_by_state,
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
    version="3.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/")
def root_health():
    return {
        "service": "ZTransit All-India Transit API",
        "status": "ok",
        "docs": "/docs",
        "feeds": "/api/v1/india/feeds",
    }

_geocode_cache: Dict[str, List[GeocodeSuggestion]] = {}


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def _calc_polyline_km(pts: List[List[float]]) -> float:
    if len(pts) < 2:
        return 0.0
    total = 0.0
    for i in range(len(pts) - 1):
        lon1, lat1 = pts[i]
        lon2, lat2 = pts[i + 1]
        total += _haversine_km(lat1, lon1, lat2, lon2)
    # Apply realistic road curvature multiplier if only 2 straight endpoint coords exist
    if len(pts) <= 3:
        total *= 1.22
    return round(total, 1)


def _parse_gtfs_time_min(t: Optional[str]) -> Optional[int]:
    if not t:
        return None
    parts = t.strip().split(":")
    if len(parts) < 2:
        return None
    try:
        h = int(parts[0])
        m = int(parts[1])
        return h * 60 + m
    except ValueError:
        return None


def _calc_duration_min(dep: Optional[str], arr: Optional[str], dist_km: float) -> int:
    d_m = _parse_gtfs_time_min(dep)
    a_m = _parse_gtfs_time_min(arr)
    if d_m is not None and a_m is not None:
        diff = a_m - d_m
        if 1 <= diff <= 2880:
            return diff
    avg_kmh = 46.0 if dist_km >= 40 else 22.0
    return max(5, int(round((dist_km / avg_kmh) * 60))) if dist_km > 0 else 15


KNOWN_CITY_FEEDS: Dict[str, List[str]] = {
    "chennai": ["tnstc", "mtc"],
    "salem": ["tnstc"],
    "madurai": ["tnstc"],
    "coimbatore": ["tnstc"],
    "trichy": ["tnstc"],
    "tirunelveli": ["tnstc"],
    "broadway": ["mtc"],
    "guindy": ["mtc"],
    "tambaram": ["mtc"],
    "adyar": ["mtc"],
    "koyambedu": ["tnstc", "mtc"],
    "bengaluru": ["ksrtc", "bengaluru"],
    "bangalore": ["ksrtc", "bengaluru"],
    "mysuru": ["ksrtc"],
    "mysore": ["ksrtc"],
    "tirupati": ["apsrtc"],
    "vijayawada": ["vijayawada", "apsrtc"],
    "hyderabad": ["tgsrtc", "hyderabad"],
    "pune": ["pune", "msrtc"],
    "mumbai": ["msrtc", "mumbai"],
    "delhi": ["delhi"],
    "ahmedabad": ["gsrtc", "ahmedabad"],
    "jaipur": ["jaipur", "rjrtc"],
    "kochi": ["kochi", "kerala-ksrtc"],
}


def _guess_state_from_coords(lat: float, lon: float) -> str:
    best_state = "Tamil Nadu"
    best_d = float("inf")
    for st, center in STATE_CENTERS.items():
        if st == "All India" or len(center) < 2:
            continue
        d = _haversine_km(lat, lon, center[1], center[0])
        if d < best_d:
            best_d = d
            best_state = st
    return best_state


def _pick_lightest_feed(candidates: List[dict]) -> Optional[str]:
    if not candidates:
        return None
    ordered = sorted(
        candidates,
        key=lambda f: (
            0 if f["feed_id"] in STATEWIDE_FEEDS else 1,
            f.get("trips_count") or 999999,
            f["feed_id"],
        ),
    )
    return ordered[0]["feed_id"]


def _infer_feeds_for_query(q_text: Optional[str], state: Optional[str] = None) -> List[str]:
    raw = (q_text or "").strip().lower()
    if not raw:
        return []
    feeds = get_india_bus_feeds()
    scoped = [f for f in feeds if not state or state == "All India" or f["state"].lower() == state.lower()]
    tokens = [t.strip() for t in raw.replace(",", " ").split() if len(t.strip()) >= 3]
    inferred: List[str] = []
    for tok in tokens:
        if tok in KNOWN_CITY_FEEDS:
            for fid in KNOWN_CITY_FEEDS[tok]:
                if any(f["feed_id"] == fid for f in scoped) and fid not in inferred:
                    inferred.append(fid)
    for f in scoped:
        hay = f"{f['feed_id']} {f.get('city','')} {f.get('name','')} {f['state']}".lower()
        if any(tok in hay for tok in tokens) and f["feed_id"] not in inferred:
            inferred.append(f["feed_id"])
    return inferred[:2]


def _resolve_target_feeds(
    state: Optional[str],
    network: Optional[str],
    q_hint: Optional[str] = None,
    lat: Optional[float] = None,
    lon: Optional[float] = None,
) -> List[str]:
    cached = set(list_cached_feed_ids())
    if network and network not in ("all", ""):
        if network not in cached:
            ensure_feed_cached(network)
        return [network]

    feeds = get_india_bus_feeds()
    if state and state not in ("All India", ""):
        matched = [f for f in feeds if f["state"].lower() == state.lower()]
        cached_in_state = [f["feed_id"] for f in matched if f["feed_id"] in cached]
        if cached_in_state:
            return cached_in_state
        best = _pick_lightest_feed(matched)
        if best:
            ensure_feed_cached(best)
            return [best]
        return []

    if lat is not None and lon is not None and not (q_hint or "").strip():
        state_guess = _guess_state_from_coords(lat, lon)
        state_feeds = [f for f in feeds if f["state"].lower() == state_guess.lower()]
        if not any(f["feed_id"] in cached for f in state_feeds):
            best = _pick_lightest_feed(state_feeds)
            if best:
                ensure_feed_cached(best)
                cached.add(best)

    inferred = _infer_feeds_for_query(q_hint, state)
    if inferred and not any(fid in cached for fid in inferred):
        best_inferred = next(
            (fid for fid in inferred if fid in STATEWIDE_FEEDS),
            inferred[0],
        )
        ensure_feed_cached(best_inferred)
        cached.add(best_inferred)

    if not cached:
        ensure_feed_cached("tnstc")
        cached.add("tnstc")

    return sorted(cached)


def _nearest_stop_across_cached(lat: float, lon: float, state_hint: Optional[str] = None) -> Optional[StopSummary]:
    feeds = get_india_bus_feeds()
    feeds_map = {f["feed_id"]: f for f in feeds}
    cached_ids = list_cached_feed_ids()

    target_state = state_hint or _guess_state_from_coords(lat, lon)
    if target_state:
        state_matches = [f for f in feeds if f["state"].lower() == target_state.lower()]
        if state_matches and not any(f["feed_id"] in cached_ids for f in state_matches):
            best_fid = _pick_lightest_feed(state_matches)
            if best_fid:
                try:
                    ensure_feed_cached(best_fid)
                    cached_ids = list_cached_feed_ids()
                except Exception:
                    pass

    # Prioritize feeds in hinted state first
    if state_hint:
        hint_low = state_hint.lower()
        cached_ids.sort(key=lambda fid: (0 if feeds_map.get(fid, {}).get("state", "").lower() == hint_low else 1, fid))

    best: Optional[StopSummary] = None
    best_dist = float("inf")
    checked_hint_state = False

    for fid in cached_ids:
        meta = feeds_map.get(fid, {})
        in_hint = bool(state_hint and meta.get("state", "").lower() == state_hint.lower())
        if in_hint:
            checked_hint_state = True
        elif checked_hint_state and best is not None and best_dist < 45.0:
            # Already found a nearby hub inside the matching state
            break

        conn = get_sqlite_conn(fid)
        try:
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


def _find_matching_stops_in_conn(
    conn: sqlite3.Connection,
    q_text: Optional[str] = None,
    lat: Optional[float] = None,
    lon: Optional[float] = None,
    max_stops: int = 25,
) -> List[sqlite3.Row]:
    if lat is not None and lon is not None and not (q_text or "").strip():
        rows = conn.execute(
            """
            SELECT stop_id, stop_name, stop_lat, stop_lon
            FROM stops
            WHERE ABS(stop_lat - ?) < 0.08 AND ABS(stop_lon - ?) < 0.08
            """,
            (lat, lon),
        ).fetchall()
        if len(rows) < 6:
            rows = conn.execute(
                """
                SELECT stop_id, stop_name, stop_lat, stop_lon
                FROM stops
                WHERE ABS(stop_lat - ?) < 0.30 AND ABS(stop_lon - ?) < 0.30
                """,
                (lat, lon),
            ).fetchall()
        rows.sort(key=lambda r: _haversine_km(lat, lon, r["stop_lat"], r["stop_lon"]))
        return rows[:max_stops]

    raw = (q_text or "").strip()
    if not raw:
        return []
    tokens = [t.strip() for t in raw.split(",") if t.strip()]
    primary = tokens[0] if tokens else raw
    rows = conn.execute(
        """
        SELECT stop_id, stop_name, stop_lat, stop_lon
        FROM stops
        WHERE stop_name LIKE ? OR stop_id LIKE ?
        ORDER BY
          CASE WHEN LOWER(stop_name) = LOWER(?) THEN 0
               WHEN stop_name LIKE ? THEN 1
               ELSE 2 END,
          LENGTH(stop_name),
          stop_name
        LIMIT ?
        """,
        (f"%{primary}%", f"%{primary}%", raw, f"{primary}%", max_stops),
    ).fetchall()
    if not rows and len(tokens) > 1:
        sec = tokens[1]
        rows = conn.execute(
            """
            SELECT stop_id, stop_name, stop_lat, stop_lon
            FROM stops
            WHERE stop_name LIKE ?
            ORDER BY LENGTH(stop_name), stop_name
            LIMIT ?
            """,
            (f"%{sec}%", max_stops),
        ).fetchall()
    return rows


@app.get("/api/v1/india/feeds")
def list_india_feeds():
    feeds = get_india_bus_feeds()
    states = sorted({f["state"] for f in feeds if f["state"]})
    districts = get_districts_by_state()
    return {
        "count": len(feeds),
        "states": ["All India"] + states,
        "state_colors": STATE_COLORS,
        "state_centers": STATE_CENTERS,
        "districts_by_state": districts,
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
        with httpx.Client(timeout=8.0, headers={"User-Agent": "ZTransit-India-BusApp/3.0"}) as client:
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
    district: Optional[str] = Query(None),
    from_q: Optional[str] = Query(None),
    to_q: Optional[str] = Query(None),
    from_lat: Optional[float] = Query(None),
    from_lon: Optional[float] = Query(None),
    q: str = Query("", description="Search by bus/route number or keyword"),
    limit: int = Query(50, ge=1, le=120),
):
    hint = " ".join(x for x in (from_q, to_q, district, q) if x)
    feed_ids = _resolve_target_feeds(state, network, q_hint=hint, lat=from_lat, lon=from_lon)
    if not feed_ids:
        return []

    feeds_map = {f["feed_id"]: f for f in get_india_bus_feeds()}
    q_clean = q.strip()
    dist_clean = (district or "").strip()
    from_clean = (from_q or "").strip()
    to_clean = (to_q or "").strip()
    has_live_from = from_lat is not None and from_lon is not None
    has_od_pair = bool((from_clean or has_live_from) and to_clean)

    # Prioritize statewide feeds & city feeds when doing All India corridor search
    statewide_set = set(STATEWIDE_FEEDS.keys())
    feed_ids.sort(key=lambda fid: (0 if fid in statewide_set or fid == "mtc" else 1, fid))

    results: List[RouteSummary] = []

    if has_od_pair:
        like_q = f"%{q_clean}%" if q_clean else None
        for fid in feed_ids:
            meta = feeds_map.get(fid, {})
            conn = get_sqlite_conn(fid)
            try:
                f_stops = _find_matching_stops_in_conn(
                    conn,
                    q_text=None if has_live_from else from_clean,
                    lat=from_lat if has_live_from else None,
                    lon=from_lon if has_live_from else None,
                    max_stops=20,
                )
                t_stops = _find_matching_stops_in_conn(conn, q_text=to_clean, max_stops=20)
                if not f_stops or not t_stops:
                    continue

                f_ids = [r["stop_id"] for r in f_stops]
                t_ids = [r["stop_id"] for r in t_stops]
                f_ph = ",".join("?" for _ in f_ids)
                t_ph = ",".join("?" for _ in t_ids)

                q_filter = "AND (r.route_short_name LIKE ? OR r.route_long_name LIKE ?)" if like_q else ""
                params: list = [*f_ids, *t_ids]
                if like_q:
                    params.extend([like_q, like_q])
                params.append(20)

                rows = conn.execute(
                    f"""
                    SELECT t.route_id, r.route_short_name, r.route_long_name, r.route_type, r.agency_id,
                           s1.stop_name AS f_name, s1.stop_lat AS f_lat, s1.stop_lon AS f_lon,
                           s2.stop_name AS t_name, s2.stop_lat AS t_lat, s2.stop_lon AS t_lon,
                           st1.departure_time, st2.arrival_time,
                           (st2.stop_sequence - st1.stop_sequence) AS stop_diff
                    FROM stop_times st1
                    JOIN stop_times st2 ON st1.trip_id = st2.trip_id
                    JOIN trips t ON t.trip_id = st1.trip_id
                    JOIN routes r ON r.route_id = t.route_id
                    JOIN stops s1 ON s1.stop_id = st1.stop_id
                    JOIN stops s2 ON s2.stop_id = st2.stop_id
                    WHERE st1.stop_id IN ({f_ph})
                      AND st2.stop_id IN ({t_ph})
                      AND st2.stop_sequence > st1.stop_sequence
                      {q_filter}
                    GROUP BY t.route_id
                    ORDER BY stop_diff
                    LIMIT ?
                    """,
                    params,
                ).fetchall()

                for r in rows:
                    km = _calc_polyline_km([[r["f_lon"], r["f_lat"]], [r["t_lon"], r["t_lat"]]])
                    dur = _calc_duration_min(r["departure_time"], r["arrival_time"], km)
                    results.append(
                        RouteSummary(
                            feed_id=fid,
                            state=meta.get("state"),
                            network_name=meta.get("name"),
                            route_id=r["route_id"],
                            route_short_name=r["route_short_name"] or r["route_id"],
                            route_long_name=r["route_long_name"] or f"{r['f_name']} → {r['t_name']}",
                            route_type=r["route_type"] or 3,
                            agency_id=r["agency_id"],
                            from_stop_name=r["f_name"],
                            to_stop_name=r["t_name"],
                            distance_km=km,
                            estimated_duration_min=dur,
                        )
                    )
            finally:
                conn.close()

        # Remove extreme detours if direct/short routes found
        if results:
            results.sort(key=lambda x: (x.distance_km or 9999, x.route_short_name))
            return results[:limit]
        return []

    # Single stop/district filter OR bus number search
    stop_filter_q = dist_clean or from_clean or to_clean
    has_single_stop_filter = bool(stop_filter_q or has_live_from)
    like_q = f"%{q_clean}%"
    prefix_q = f"{q_clean}%"
    per_feed_limit = max(12, limit // max(1, len(feed_ids)) + 5)

    for fid in feed_ids:
        meta = feeds_map.get(fid, {})
        conn = get_sqlite_conn(fid)
        try:
            if has_single_stop_filter:
                matched_stops = _find_matching_stops_in_conn(
                    conn,
                    q_text=stop_filter_q if not (has_live_from and not stop_filter_q) else None,
                    lat=from_lat if (has_live_from and not stop_filter_q) else None,
                    lon=from_lon if (has_live_from and not stop_filter_q) else None,
                    max_stops=15,
                )
                if not matched_stops:
                    continue
                s_ids = [s["stop_id"] for s in matched_stops]
                s_ph = ",".join("?" for _ in s_ids)
                q_sql = "AND (r.route_short_name LIKE ? OR r.route_long_name LIKE ? OR r.route_id LIKE ?)" if q_clean else ""
                params = [*s_ids]
                if q_clean:
                    params.extend([like_q, like_q, like_q])
                params.append(per_feed_limit)
                rows = conn.execute(
                    f"""
                    SELECT DISTINCT r.route_id, r.route_short_name, r.route_long_name, r.route_type, r.agency_id
                    FROM stop_times st
                    JOIN trips t ON t.trip_id = st.trip_id
                    JOIN routes r ON r.route_id = t.route_id
                    WHERE st.stop_id IN ({s_ph})
                      {q_sql}
                    ORDER BY r.route_short_name, r.route_long_name
                    LIMIT ?
                    """,
                    params,
                ).fetchall()
            else:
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

    deduped_routes: List[RouteSummary] = []
    seen_r_keys = set()
    for item in results:
        k = (item.feed_id, item.route_short_name, item.route_long_name)
        if k in seen_r_keys:
            continue
        seen_r_keys.add(k)
        deduped_routes.append(item)

    deduped_routes.sort(
        key=lambda x: (
            0 if q_clean and x.route_short_name.lower() == q_clean.lower() else 1 if q_clean and x.route_short_name.lower().startswith(q_clean.lower()) else 2,
            x.route_short_name,
        )
    )
    return deduped_routes[:limit]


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

        trip_count_row = conn.execute("SELECT COUNT(*) AS cnt FROM trips WHERE route_id = ?", (route_id,)).fetchone()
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

        if not trip_row:
            return RouteDetail(feed_id=network, route=route)

        trip_id = trip_row["trip_id"]
        headsign = trip_row["trip_headsign"]
        shape_id = trip_row["shape_id"]
        service_id = trip_row["service_id"]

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
            shape_pts = [[sr["shape_pt_lon"], sr["shape_pt_lat"]] for sr in s_rows]

        if not shape_pts and len(stops) > 1:
            shape_pts = [[s.stop_lon, s.stop_lat] for s in stops]

        dist_km = _calc_polyline_km(shape_pts)
        dur_min = None
        if len(stops) >= 2:
            dur_min = _calc_duration_min(
                stops[0].departure_time or stops[0].arrival_time,
                stops[-1].arrival_time or stops[-1].departure_time,
                dist_km,
            )
            route.from_stop_name = stops[0].stop_name
            route.to_stop_name = stops[-1].stop_name
        route.distance_km = dist_km
        route.estimated_duration_min = dur_min

        return RouteDetail(
            feed_id=network,
            route=route,
            trip_id=trip_id,
            trip_headsign=headsign,
            distance_km=dist_km,
            estimated_duration_min=dur_min,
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
    feed_ids = _resolve_target_feeds(state, network, q_hint=q, lat=lat, lon=lon)
    if not feed_ids:
        return []

    feeds_map = {f["feed_id"]: f for f in get_india_bus_feeds()}
    q_clean = q.strip()
    results: List[StopSummary] = []

    def _scan_feeds(target_fids: List[str]) -> None:
        for fid in target_fids:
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
                          LENGTH(stop_name),
                          stop_name
                        LIMIT ?
                        """,
                        (like_main, like_main, q_clean, f"{tokens[0] if tokens else q_clean}%", 20),
                    ).fetchall()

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

    _scan_feeds(feed_ids)

    # If city stop (e.g. Broadway/Guindy) wasn't in already-cached feeds, try inferred matching feed
    if not results and q_clean and network in ("all", ""):
        inferred = [fid for fid in _infer_feeds_for_query(q_clean, state) if fid not in feed_ids]
        for extra_fid in inferred[:1]:
            ensure_feed_cached(extra_fid)
            _scan_feeds([extra_fid])

    if lat is not None and lon is not None and not q_clean:
        results.sort(key=lambda s: s.distance_km if s.distance_km is not None else 9999)
    else:
        results.sort(
            key=lambda s: (
                0 if s.stop_name.lower() == q_clean.lower() else 1 if s.stop_name.lower().startswith(q_clean.lower()) else 2,
                len(s.stop_name),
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


def _query_cluster_journeys(
    conn: sqlite3.Connection,
    feed_id: str,
    meta: dict,
    from_cluster: List[str],
    to_cluster: List[str],
    direct_km: float,
    limit: int = 8,
    allow_transfer: bool = True,
    target_coords: Optional[Tuple[float, float]] = None,
    origin_coords: Optional[Tuple[float, float]] = None,
) -> List[JourneyOption]:
    if not from_cluster or not to_cluster:
        return []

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
        GROUP BY t.route_id, s1.stop_id, s2.stop_id
        ORDER BY stops_count, st1.departure_time
        LIMIT ?
        """,
        (*from_cluster, *to_cluster, limit * 8),
    ).fetchall()

    # Prioritize routes departing/arriving right inside the requested origin & destination terminals (< 25km)
    if target_coords is not None:
        t_lat_req, t_lon_req = target_coords
        o_lat_req, o_lon_req = origin_coords if origin_coords is not None else (0.0, 0.0)
        direct_rows = sorted(
            direct_rows,
            key=lambda row: (
                0 if _haversine_km(t_lat_req, t_lon_req, row["t_lat"], row["t_lon"]) < 10.0 else 1,
                0 if (origin_coords is None or _haversine_km(o_lat_req, o_lon_req, row["f_lat"], row["f_lon"]) < 30.0) else 1,
                round(_haversine_km(t_lat_req, t_lon_req, row["t_lat"], row["t_lon"]), 1),
                row["stops_count"],
                row["departure_time"] or "",
            ),
        )

    options: List[JourneyOption] = []
    seen_route_keys = set()
    max_allowed_km = max(direct_km * 1.75 + 40.0, 75.0)

    for row in direct_rows:
        rkey = (row["route_short_name"] or row["route_id"], row["f_name"], row["t_name"])
        if rkey in seen_route_keys:
            continue
        shape = _load_shape(
            conn,
            row["shape_id"],
            [[row["f_lon"], row["f_lat"]], [row["t_lon"], row["t_lat"]]],
        )
        leg_km = _calc_polyline_km([[row["f_lon"], row["f_lat"]], [row["t_lon"], row["t_lat"]]])
        if direct_km > 25 and leg_km > max_allowed_km:
            continue
        seen_route_keys.add(rkey)
        dur = _calc_duration_min(row["departure_time"], row["arrival_time"], leg_km)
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
            distance_km=leg_km,
            estimated_duration_min=dur,
            shape=shape,
        )
        options.append(
            JourneyOption(
                type="direct",
                total_stops=leg.stops_count,
                total_distance_km=leg_km,
                estimated_duration_min=dur,
                legs=[leg],
            )
        )
        if len(options) >= limit:
            break

    if allow_transfer and len(options) < 3:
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
                LIMIT 220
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
                LIMIT 220
            )
            SELECT l1.*, l2.r2_id, l2.r2_short, l2.r2_long, l2.t_id, l2.t_name, l2.t_lon, l2.t_lat, l2.dep2, l2.arr2, l2.cnt2, l2.shape2
            FROM leg1 l1
            JOIN leg2 l2 ON l1.x_id = l2.x_id AND l1.r1_id <> l2.r2_id
            GROUP BY l1.r1_id, l2.r2_id
            ORDER BY (l1.cnt1 + l2.cnt2)
            LIMIT 10
            """,
            (*from_cluster, *to_cluster),
        ).fetchall()

        transfer_cands: List[JourneyOption] = []
        for row in t_rows:
            km1 = _calc_polyline_km([[row["f_lon"], row["f_lat"]], [row["x_lon"], row["x_lat"]]])
            km2 = _calc_polyline_km([[row["x_lon"], row["x_lat"]], [row["t_lon"], row["t_lat"]]])
            total_km = round(km1 + km2, 1)
            # Detour ratio guard!
            if direct_km > 25 and total_km > max_allowed_km:
                continue
            d1 = _calc_duration_min(row["dep1"], row["arr1"], km1)
            d2 = _calc_duration_min(row["dep2"], row["arr2"], km2)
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
                distance_km=km1,
                estimated_duration_min=d1,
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
                distance_km=km2,
                estimated_duration_min=d2,
                shape=s2,
            )
            transfer_cands.append(
                JourneyOption(
                    type="transfer",
                    total_stops=l1.stops_count + l2.stops_count,
                    total_distance_km=total_km,
                    estimated_duration_min=d1 + d2 + 15,
                    summary=f"Via {row['x_name']}",
                    legs=[l1, l2],
                )
            )
        transfer_cands.sort(key=lambda o: (o.total_distance_km, o.estimated_duration_min))
        options.extend(transfer_cands[: max(1, limit - len(options))])

    return options[:limit]


@app.get("/api/v1/journeys", response_model=List[JourneyOption])
def plan_journey(
    from_stop_id: str = Query(...),
    to_stop_id: str = Query(...),
    from_feed: str = Query("mtc"),
    to_feed: str = Query("mtc"),
    limit: int = Query(8, ge=1, le=20),
):
    feeds_map = {f["feed_id"]: f for f in get_india_bus_feeds()}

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

    direct_km = _haversine_km(f_stop["stop_lat"], f_stop["stop_lon"], t_stop["stop_lat"], t_stop["stop_lon"])
    results: List[JourneyOption] = []

    # 1. Intra-feed search if both stops are in the exact same feed
    if from_feed == to_feed:
        if from_stop_id == to_stop_id:
            raise HTTPException(status_code=400, detail="Origin and destination stops must be different")
        conn = get_sqlite_conn(from_feed)
        try:
            f_cl = [
                r["stop_id"]
                for r in conn.execute(
                    "SELECT stop_id FROM stops WHERE ABS(stop_lat - ?) < 0.025 AND ABS(stop_lon - ?) < 0.025 LIMIT 15",
                    (f_stop["stop_lat"], f_stop["stop_lon"]),
                ).fetchall()
            ] or [from_stop_id]
            t_cl = [
                r["stop_id"]
                for r in conn.execute(
                    "SELECT stop_id FROM stops WHERE ABS(stop_lat - ?) < 0.025 AND ABS(stop_lon - ?) < 0.025 LIMIT 15",
                    (t_stop["stop_lat"], t_stop["stop_lon"]),
                ).fetchall()
            ] or [to_stop_id]
            opts = _query_cluster_journeys(conn, from_feed, feeds_map.get(from_feed, {}), f_cl, t_cl, direct_km, limit=limit)
            results.extend(opts)
        finally:
            conn.close()

    # 2. Direct / 1-transfer search across ALL Statewide Intercity Feeds (e.g. tnstc, ksrtc, apsrtc, msrtc, tgsrtc, kerala-ksrtc, upsrtc...)
    cached_set = set(list_cached_feed_ids())
    statewide_list = [fid for fid in STATEWIDE_FEEDS.keys() if fid in cached_set]
    # Also check origin/dest city feeds if close (< 65km) and not already checked
    if from_feed == to_feed and results:
        return results[:limit]

    f_token = f_stop["stop_name"].split(",")[0].split("(")[0].strip().split()[0]
    t_token = t_stop["stop_name"].split(",")[0].split("(")[0].strip().split()[0]

    for ic_fid in statewide_list:
        ic_conn = get_sqlite_conn(ic_fid)
        try:
            near_f_rows = ic_conn.execute(
                """
                SELECT stop_id, stop_name, stop_lat, stop_lon
                FROM stops
                WHERE ABS(stop_lat - ?) < 0.55 AND ABS(stop_lon - ?) < 0.55
                """,
                (f_stop["stop_lat"], f_stop["stop_lon"]),
            ).fetchall()
            if len(f_token) >= 4:
                tok_f_rows = ic_conn.execute(
                    "SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops WHERE stop_name LIKE ? AND ABS(stop_lat - ?) < 1.0 AND ABS(stop_lon - ?) < 1.0 LIMIT 10",
                    (f"{f_token}%", f_stop["stop_lat"], f_stop["stop_lon"]),
                ).fetchall()
                near_f_rows = list({r["stop_id"]: r for r in (near_f_rows + tok_f_rows)}.values())

            near_t_rows = ic_conn.execute(
                """
                SELECT stop_id, stop_name, stop_lat, stop_lon
                FROM stops
                WHERE ABS(stop_lat - ?) < 0.55 AND ABS(stop_lon - ?) < 0.55
                """,
                (t_stop["stop_lat"], t_stop["stop_lon"]),
            ).fetchall()
            if len(t_token) >= 4:
                tok_t_rows = ic_conn.execute(
                    "SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops WHERE stop_name LIKE ? AND ABS(stop_lat - ?) < 1.0 AND ABS(stop_lon - ?) < 1.0 LIMIT 10",
                    (f"{t_token}%", t_stop["stop_lat"], t_stop["stop_lon"]),
                ).fetchall()
                near_t_rows = list({r["stop_id"]: r for r in (near_t_rows + tok_t_rows)}.values())

            if not near_f_rows or not near_t_rows:
                continue

            # CRITICAL FIX: Pass ENTIRE nearby cluster (up to 16 stops, not just 1 closest stop!) so Chennai Kilambakkam/Madhavaram/Koyambedu all match Salem!
            near_f_rows.sort(key=lambda r: _haversine_km(f_stop["stop_lat"], f_stop["stop_lon"], r["stop_lat"], r["stop_lon"]))
            near_t_rows.sort(key=lambda r: _haversine_km(t_stop["stop_lat"], t_stop["stop_lon"], r["stop_lat"], r["stop_lon"]))
            f_cluster = [r["stop_id"] for r in near_f_rows[:16]]
            t_cluster = [r["stop_id"] for r in near_t_rows[:16] if r["stop_id"] not in set(f_cluster)]
            if not t_cluster:
                t_cluster = [r["stop_id"] for r in near_t_rows[:16]]

            ic_opts = _query_cluster_journeys(
                ic_conn,
                ic_fid,
                feeds_map.get(ic_fid, {}),
                f_cluster,
                t_cluster,
                direct_km=direct_km,
                limit=limit,
                allow_transfer=True,
                target_coords=(t_stop["stop_lat"], t_stop["stop_lon"]),
                origin_coords=(f_stop["stop_lat"], f_stop["stop_lon"]),
            )
            for opt in ic_opts:
                is_interstate = feeds_map.get(from_feed, {}).get("state") != feeds_map.get(to_feed, {}).get("state")
                if opt.type == "direct":
                    opt.type = "interstate" if is_interstate else "direct"
                opt.summary = opt.summary or f"Via {feeds_map.get(ic_fid, {}).get('name', ic_fid.upper())}"
                results.append(opt)
        finally:
            ic_conn.close()

    if results:
        results.sort(
            key=lambda o: (
                0 if (o.legs and len(f_token) >= 3 and f_token.lower() in o.legs[0].from_stop_name.lower()) else 1,
                0 if (o.legs and len(t_token) >= 3 and t_token.lower() in o.legs[-1].to_stop_name.lower()) else 1,
                0 if "direct" in o.type or "interstate" in o.type else 1,
                o.total_distance_km,
                o.estimated_duration_min,
            )
        )
        return results[:limit]

    # 3. Multi-State 2-Feed Bridge (strictly guarded against extreme detours like Chennai -> Bengaluru -> Salem)
    hub_feeds = [fid for fid in statewide_list]
    bridge_candidates: List[JourneyOption] = []
    max_bridge_km = max(direct_km * 1.55 + 45.0, 90.0)

    for f1 in hub_feeds:
        c1 = get_sqlite_conn(f1)
        try:
            near_f1 = c1.execute(
                "SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops WHERE ABS(stop_lat - ?) < 0.5 AND ABS(stop_lon - ?) < 0.5",
                (f_stop["stop_lat"], f_stop["stop_lon"]),
            ).fetchall()
            if not near_f1:
                continue
            near_f1.sort(key=lambda r: _haversine_km(f_stop["stop_lat"], f_stop["stop_lon"], r["stop_lat"], r["stop_lon"]))
            f1_ids = [r["stop_id"] for r in near_f1[:6]]
            f1_ph = ",".join("?" for _ in f1_ids)
            reachable1 = c1.execute(
                f"""
                SELECT s1.stop_id AS o_id, s1.stop_name AS o_name, s1.stop_lat AS o_lat, s1.stop_lon AS o_lon,
                       s2.stop_id, s2.stop_name, s2.stop_lat, s2.stop_lon, t.route_id, r.route_short_name, r.route_long_name,
                       st1.departure_time, st2.arrival_time, (st2.stop_sequence - st1.stop_sequence) AS cnt, t.shape_id
                FROM stop_times st1
                JOIN stop_times st2 ON st1.trip_id = st2.trip_id
                JOIN trips t ON t.trip_id = st1.trip_id
                JOIN routes r ON r.route_id = t.route_id
                JOIN stops s1 ON s1.stop_id = st1.stop_id
                JOIN stops s2 ON s2.stop_id = st2.stop_id
                WHERE st1.stop_id IN ({f1_ph}) AND st2.stop_sequence > st1.stop_sequence
                GROUP BY s2.stop_id
                LIMIT 100
                """,
                f1_ids,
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
                near_t2.sort(key=lambda r: _haversine_km(t_stop["stop_lat"], t_stop["stop_lon"], r["stop_lat"], r["stop_lon"]))
                t2_ids = [r["stop_id"] for r in near_t2[:6]]
                t2_ph = ",".join("?" for _ in t2_ids)
                f2_stops = c2.execute(
                    f"""
                    SELECT s2.stop_id AS d_id, s2.stop_name AS d_name, s2.stop_lat AS d_lat, s2.stop_lon AS d_lon,
                           s1.stop_id, s1.stop_name, s1.stop_lat, s1.stop_lon, t.route_id, r.route_short_name, r.route_long_name,
                           st1.departure_time, st2.arrival_time, (st2.stop_sequence - st1.stop_sequence) AS cnt, t.shape_id
                    FROM stop_times st1
                    JOIN stop_times st2 ON st1.trip_id = st2.trip_id
                    JOIN trips t ON t.trip_id = st1.trip_id
                    JOIN routes r ON r.route_id = t.route_id
                    JOIN stops s1 ON s1.stop_id = st1.stop_id
                    JOIN stops s2 ON s2.stop_id = st2.stop_id
                    WHERE st2.stop_id IN ({t2_ph}) AND st2.stop_sequence > st1.stop_sequence
                    GROUP BY s1.stop_id
                    LIMIT 100
                    """,
                    t2_ids,
                ).fetchall()

                # Collect ALL valid bridges rather than returning the first hit, then rank shortest-first!
                matched_pairs = []
                for r1 in reachable1:
                    for r2 in f2_stops:
                        if _haversine_km(r1["stop_lat"], r1["stop_lon"], r2["stop_lat"], r2["stop_lon"]) < 12.0:
                            km1 = _calc_polyline_km([[r1["o_lon"], r1["o_lat"]], [r1["stop_lon"], r1["stop_lat"]]])
                            km2 = _calc_polyline_km([[r2["stop_lon"], r2["stop_lat"]], [r2["d_lon"], r2["d_lat"]]])
                            tot_km = km1 + km2
                            if direct_km > 60 and (km1 < 12 or km2 < 12):
                                continue
                            if tot_km <= max_bridge_km:
                                matched_pairs.append((tot_km, km1, km2, r1, r2))

                matched_pairs.sort(key=lambda x: x[0])
                for tot_km, km1, km2, r1, r2 in matched_pairs[:2]:
                    c1_re = get_sqlite_conn(f1)
                    s1_shape = _load_shape(c1_re, r1["shape_id"], [[r1["o_lon"], r1["o_lat"]], [r1["stop_lon"], r1["stop_lat"]]])
                    c1_re.close()
                    s2_shape = _load_shape(c2, r2["shape_id"], [[r2["stop_lon"], r2["stop_lat"]], [r2["d_lon"], r2["d_lat"]]])
                    d1 = _calc_duration_min(r1["departure_time"], r1["arrival_time"], km1)
                    d2 = _calc_duration_min(r2["departure_time"], r2["arrival_time"], km2)

                    leg1 = JourneyLeg(
                        feed_id=f1,
                        network_name=feeds_map.get(f1, {}).get("name"),
                        state=feeds_map.get(f1, {}).get("state"),
                        route_id=r1["route_id"],
                        route_short_name=r1["route_short_name"] or r1["route_id"],
                        route_long_name=r1["route_long_name"] or "",
                        from_stop_id=r1["o_id"],
                        from_stop_name=r1["o_name"],
                        to_stop_id=r1["stop_id"],
                        to_stop_name=r1["stop_name"],
                        departure_time=r1["departure_time"] or "",
                        arrival_time=r1["arrival_time"] or "",
                        stops_count=int(r1["cnt"]),
                        distance_km=km1,
                        estimated_duration_min=d1,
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
                        to_stop_id=r2["d_id"],
                        to_stop_name=r2["d_name"],
                        departure_time=r2["departure_time"] or "",
                        arrival_time=r2["arrival_time"] or "",
                        stops_count=int(r2["cnt"]),
                        distance_km=km2,
                        estimated_duration_min=d2,
                        shape=s2_shape,
                    )
                    bridge_candidates.append(
                        JourneyOption(
                            type="interstate",
                            total_stops=leg1.stops_count + leg2.stops_count,
                            total_distance_km=round(tot_km, 1),
                            estimated_duration_min=d1 + d2 + 20,
                            summary=f"Inter-State via {r1['stop_name']} ({feeds_map.get(f1, {}).get('state')} → {feeds_map.get(f2, {}).get('state')})",
                            legs=[leg1, leg2],
                        )
                    )
            finally:
                c2.close()

    bridge_candidates.sort(key=lambda o: (o.total_distance_km, o.estimated_duration_min))
    return bridge_candidates[:limit]


@app.get("/api/v1/vehicles/live", response_model=LiveVehiclesResponse)
async def get_live_vehicles(
    network: str = Query("all"),
    state: Optional[str] = Query(None),
    lat: Optional[float] = Query(None),
    lon: Optional[float] = Query(None),
    radius_km: float = Query(50.0, ge=1.0, le=500.0),
    q: Optional[str] = Query(None),
):
    return await fetch_all_india_live_vehicles(
        state_filter=state,
        feed_filter=None if network in ("all", "") else network,
        lat=lat,
        lon=lon,
        radius_km=radius_km,
        q=q,
    )


@app.get("/api/v1/networks/{network_id}/status", response_model=NetworkStatus)
def get_network_status(network_id: str):
    return fetch_network_status(network_id=network_id)
