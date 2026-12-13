from datetime import datetime
import math
import sqlite3
from typing import Dict, List, Optional, Tuple
import httpx
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from app.fare_engine import calculate_fare
from app.gps_validator import fetch_all_india_live_vehicles, fetch_network_status
from app.raptor import find_raptor_options, route_type_to_mode
from app.suggest_engine import autocorrect_place_query, get_suggestions
from app.tn_districts import (
    build_tn_local_routes,
    enrich_tn_corridor_stops,
    fetch_osrm_road_route,
    find_district_meta,
    get_station_by_id,
    get_tn_local_route_detail,
    search_tn_district_stations,
)
from app.gtfs_store import (
    STATE_CENTERS,
    STATE_COLORS,
    STATEWIDE_FEEDS,
    ensure_feed_cached,
    get_districts_by_state,
    get_feed_meta,
    get_india_bus_feeds,
    get_sqlite_conn,
    is_feed_cached,
    list_cached_feed_ids,
)
from app.models import (
    AccessTransportOption,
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
    StopAccessPlan,
    StopSummary,
    SuggestResponse,
    VehicleInsightResponse,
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
    "chengalpattu": ["tnstc", "mtc"],
    "tambaram": ["mtc", "tnstc"],
    "kilambakkam": ["tnstc", "mtc"],
    "koyambedu": ["tnstc", "mtc"],
    "cmbt": ["tnstc", "mtc"],
    "broadway": ["mtc"],
    "guindy": ["mtc"],
    "adyar": ["mtc"],
    "salem": ["tnstc"],
    "madurai": ["tnstc"],
    "mattuthavani": ["tnstc"],
    "arapalayam": ["tnstc"],
    "coimbatore": ["tnstc"],
    "gandhipuram": ["tnstc"],
    "ukkadam": ["tnstc"],
    "trichy": ["tnstc"],
    "tiruchirappalli": ["tnstc"],
    "tirunelveli": ["tnstc"],
    "kanyakumari": ["tnstc"],
    "nagercoil": ["tnstc"],
    "vadasery": ["tnstc"],
    "erode": ["tnstc"],
    "vellore": ["tnstc"],
    "ranipet": ["tnstc"],
    "tirupattur": ["tnstc"],
    "tiruppur": ["tnstc"],
    "thanjavur": ["tnstc"],
    "thoothukudi": ["tnstc"],
    "tuticorin": ["tnstc"],
    "dindigul": ["tnstc"],
    "karur": ["tnstc"],
    "krishnagiri": ["tnstc"],
    "hosur": ["tnstc"],
    "dharmapuri": ["tnstc"],
    "namakkal": ["tnstc"],
    "ooty": ["tnstc"],
    "udhagamandalam": ["tnstc"],
    "nilgiris": ["tnstc"],
    "perambalur": ["tnstc"],
    "ariyalur": ["tnstc"],
    "pudukkottai": ["tnstc"],
    "sivaganga": ["tnstc"],
    "karaikudi": ["tnstc"],
    "ramanathapuram": ["tnstc"],
    "rameswaram": ["tnstc"],
    "virudhunagar": ["tnstc"],
    "theni": ["tnstc"],
    "tenkasi": ["tnstc"],
    "cuddalore": ["tnstc"],
    "villupuram": ["tnstc"],
    "kallakurichi": ["tnstc"],
    "kanchipuram": ["tnstc"],
    "tiruvallur": ["tnstc"],
    "tiruvannamalai": ["tnstc"],
    "tiruvarur": ["tnstc"],
    "nagapattinam": ["tnstc"],
    "mayiladuthurai": ["tnstc"],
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
    corrected_raw, _ = autocorrect_place_query(raw)
    for attempt_q in (raw, corrected_raw) if corrected_raw.lower() != raw.lower() else (raw,):
        tokens = [t.strip() for t in attempt_q.split(",") if t.strip()]
        primary = tokens[0] if tokens else attempt_q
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
            (f"%{primary}%", f"%{primary}%", attempt_q, f"{primary}%", max_stops),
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
        if rows:
            return rows

    # Fallback: resolve any of the 38 TN districts or local OSM stands cleanly to nearest SQLite bus stand
    d_meta = find_district_meta(raw)
    if d_meta and d_meta.get("tnstc_name"):
        rows = conn.execute(
            "SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops WHERE stop_name LIKE ? ORDER BY LENGTH(stop_name) LIMIT ?",
            (f"%{d_meta['tnstc_name']}%", max_stops),
        ).fetchall()
        if rows:
            return rows

    local_hits = search_tn_district_stations(q=raw, limit=1)
    if local_hits:
        loc_st = local_hits[0]
        rows = conn.execute(
            """
            SELECT stop_id, stop_name, stop_lat, stop_lon
            FROM stops
            WHERE ABS(stop_lat - ?) < 0.35 AND ABS(stop_lon - ?) < 0.35
            """,
            (loc_st.stop_lat, loc_st.stop_lon),
        ).fetchall()
        rows.sort(key=lambda r: _haversine_km(loc_st.stop_lat, loc_st.stop_lon, r["stop_lat"], r["stop_lon"]))
        if rows:
            return rows[:max_stops]

    return []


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


@app.get("/api/v1/suggest", response_model=SuggestResponse)
def suggest_places_and_stops(
    q: str = Query(..., min_length=2),
    state: Optional[str] = Query(None),
    network: str = Query("all"),
    mode: str = Query("routes"),
    limit: int = Query(8, ge=1, le=20),
):
    return get_suggestions(q=q, state=state, network=network, mode=mode, limit=limit)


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
                    rtype = r["route_type"] if r["route_type"] is not None else 3
                    f_res = calculate_fare(
                        conn=conn,
                        feed_id=fid,
                        route_id=r["route_id"],
                        route_short=r["route_short_name"] or "",
                        route_long=r["route_long_name"] or "",
                        route_type=rtype,
                        distance_km=km,
                        corridor_text=f"{r['f_name']} {r['t_name']}",
                    )
                    results.append(
                        RouteSummary(
                            feed_id=fid,
                            state=meta.get("state"),
                            network_name=meta.get("name"),
                            route_id=r["route_id"],
                            route_short_name=r["route_short_name"] or r["route_id"],
                            route_long_name=r["route_long_name"] or f"{r['f_name']} → {r['t_name']}",
                            route_type=rtype,
                            mode_label=route_type_to_mode(rtype),
                            agency_id=r["agency_id"],
                            from_stop_name=r["f_name"],
                            to_stop_name=r["t_name"],
                            distance_km=km,
                            estimated_duration_min=dur,
                            fare_amount=f_res.amount,
                            fare_currency=f_res.currency,
                            fare_label=f_res.label,
                            fare_source=f_res.source,
                            fare_tiers=f_res.tiers,
                            women_free_eligible=f_res.women_free_eligible,
                            has_realtime=bool(meta.get("has_realtime")),
                        )
                    )
            finally:
                conn.close()

        # Include local intra-district Tamil Nadu town bus routes for local stops across all 38 districts
        if (not state or state in ("All India", "", "Tamil Nadu")) and network in ("all", "tnstc", ""):
            local_od = build_tn_local_routes(from_q=from_clean, to_q=to_clean, limit=10)
            results.extend(local_od)

        # Prefer same-state TN routes when OD points refer to Tamil Nadu cities/local stops; drop huge detours
        if results:
            tn_od = (not state or state in ("All India", "", "Tamil Nadu")) and (
                _is_tn_place_query(from_clean) or _is_tn_place_query(to_clean)
            )
            if tn_od:
                tn_only = [x for x in results if x.feed_id in ("tnstc", "mtc")]
                if tn_only:
                    results = tn_only
            dists = [x.distance_km for x in results if x.distance_km is not None and x.distance_km > 0]
            if dists:
                min_km = min(dists)
                results = [x for x in results if (x.distance_km or min_km) <= min_km * 1.38 + 18.0]
            results.sort(
                key=lambda x: (
                    0 if (tn_od and x.feed_id in ("tnstc", "mtc")) else 1,
                    x.distance_km or 9999,
                    x.fare_amount or 9999,
                    x.estimated_duration_min or 9999,
                    x.route_short_name,
                )
            )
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
                rtype = r["route_type"] if r["route_type"] is not None else 3
                f_res = calculate_fare(
                    conn=conn,
                    feed_id=fid,
                    route_id=r["route_id"],
                    route_short=r["route_short_name"] or "",
                    route_long=r["route_long_name"] or "",
                    route_type=rtype,
                    distance_km=None,
                )
                results.append(
                    RouteSummary(
                        feed_id=fid,
                        state=meta.get("state"),
                        network_name=meta.get("name"),
                        route_id=r["route_id"],
                        route_short_name=r["route_short_name"] or r["route_id"],
                        route_long_name=r["route_long_name"] or "",
                        route_type=rtype,
                        mode_label=route_type_to_mode(rtype),
                        agency_id=r["agency_id"],
                        fare_amount=f_res.amount,
                        fare_currency=f_res.currency,
                        fare_label=f_res.label,
                        fare_source=f_res.source,
                        fare_tiers=f_res.tiers,
                        women_free_eligible=f_res.women_free_eligible,
                        has_realtime=bool(meta.get("has_realtime")),
                    )
                )
        finally:
            conn.close()

    # Merge intra-district Tamil Nadu local bus routes connecting all 38 districts' local stands
    if (not state or state in ("All India", "", "Tamil Nadu")) and network in ("all", "tnstc", ""):
        local_list = build_tn_local_routes(
            from_q=from_clean or None,
            to_q=to_clean or None,
            district_q=dist_clean or None,
            stop_q=q_clean or None,
            limit=14,
        )
        results.extend(local_list)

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
            0 if (not q_clean and x.route_id.startswith("TNLOC::")) else 1,
            x.distance_km or 9999,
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
    if route_id.startswith("TNLOC::"):
        loc_detail = get_tn_local_route_detail(route_id)
        if loc_detail:
            return loc_detail
        raise HTTPException(status_code=404, detail="Local TN district route not found")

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
        if network == "tnstc" and len(stops) <= 8:
            stops = enrich_tn_corridor_stops(stops, shape_pts, dist_km)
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
        f_detail = calculate_fare(
            conn=conn,
            feed_id=network,
            route_id=route.route_id,
            route_short=route.route_short_name,
            route_long=route.route_long_name,
            route_type=route.route_type,
            distance_km=dist_km,
            corridor_text=f"{route.from_stop_name or ''} {route.to_stop_name or ''}",
        )
        route.fare_amount = f_detail.amount
        route.fare_currency = f_detail.currency
        route.fare_label = f_detail.label
        route.fare_source = f_detail.source
        route.fare_tiers = f_detail.tiers
        route.women_free_eligible = f_detail.women_free_eligible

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

    # Merge All-38 Tamil Nadu District OSM Bus Stands (Coimbatore, Madurai, Chengalpattu, Ranipet, etc.)
    if (not state or state in ("All India", "", "Tamil Nadu")) and network in ("all", "tnstc", ""):
        existing_keys = {(s.stop_name.lower(), s.feed_id) for s in results}
        tn_osm = search_tn_district_stations(
            q=q_clean if q_clean else None,
            lat=lat if (lat is not None and lon is not None and not q_clean) else None,
            lon=lon if (lat is not None and lon is not None and not q_clean) else None,
            limit=25,
        )
        for st_item in tn_osm:
            if (st_item.stop_name.lower(), "tnstc") not in existing_keys:
                existing_keys.add((st_item.stop_name.lower(), "tnstc"))
                results.append(st_item)

    # If city stop (e.g. Broadway/Guindy) wasn't in already-cached feeds, try inferred matching feed
    if not results and q_clean and network in ("all", ""):
        inferred = [fid for fid in _infer_feeds_for_query(q_clean, state) if fid not in feed_ids]
        for extra_fid in inferred[:1]:
            ensure_feed_cached(extra_fid)
            _scan_feeds([extra_fid])

    if lat is not None and lon is not None and not q_clean:
        results.sort(key=lambda s: s.distance_km if s.distance_km is not None else 9999)
    else:
        q_low = q_clean.lower()
        tn_preferred = bool(q_low) and (not state or state in ("All India", "", "Tamil Nadu")) and _is_tn_place_query(q_clean)
        results.sort(
            key=lambda s: (
                0 if (tn_preferred and s.state == "Tamil Nadu" and (s.stop_name.lower() == q_low or s.stop_name.lower().startswith(q_low))) else 1,
                0 if s.stop_name.lower() == q_low else 1 if s.stop_name.lower().startswith(q_low) else 2,
                0 if s.feed_id in STATEWIDE_FEEDS else 1,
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
    eff_stop_id = stop_id
    eff_feed = network
    rec = _fetch_stop_record(network, stop_id)
    if rec and rec.get("is_osm"):
        trunk = _nearest_tnstc_stop(rec["stop_lat"], rec["stop_lon"])
        if trunk:
            eff_stop_id = trunk["stop_id"]
            eff_feed = "tnstc"

    conn = get_sqlite_conn(eff_feed)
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
                (eff_stop_id, after_time, limit),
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
                (eff_stop_id, limit),
            ).fetchall()

        return [
            DepartureItem(
                feed_id=eff_feed,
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


@app.get("/api/v1/stops/{stop_id}/access-plan", response_model=StopAccessPlan)
def get_stop_access_plan(
    stop_id: str,
    feed_id: str = Query("mtc"),
    user_lat: float = Query(...),
    user_lon: float = Query(...),
):
    """Multi-modal doorstep access guide from user's current location to any selected bus stop/stand."""
    target = _fetch_stop_record(feed_id, stop_id)
    if not target:
        raise HTTPException(status_code=404, detail="Stop not found")

    t_lat = float(target["stop_lat"])
    t_lon = float(target["stop_lon"])
    road_km, drive_min, road_shape = fetch_osrm_road_route(user_lat, user_lon, t_lat, t_lon)
    road_km = round(max(0.05, road_km), 2)
    walk_min = max(1, int(round((road_km / 4.8) * 60)))
    bike_min = max(2, int(round((road_km / 28.0) * 60 + 1)))
    auto_min = max(3, int(round((road_km / 23.0) * 60 + 2)))
    bus_min = max(3, int(round((road_km / 20.0) * 60 + 4)))

    transports: List[AccessTransportOption] = []
    if road_km <= 4.5:
        transports.append(
            AccessTransportOption(
                mode="Walking",
                distance_km=road_km,
                duration_min=walk_min,
                fare_display="₹0 (Free)",
                note="Direct street walk via road path",
            )
        )

    now_hhmmss = datetime.now().strftime("%H:%M:%S")
    candidate_feeds = [feed_id]
    if feed_id == "tnstc" and is_feed_cached("mtc") and _haversine_km(user_lat, user_lon, 13.0827, 80.2707) < 42:
        candidate_feeds.append("mtc")

    bus_hits: Dict[str, AccessTransportOption] = {}
    for c_fid in candidate_feeds:
        conn = get_sqlite_conn(c_fid)
        try:
            u_rows = conn.execute(
                "SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops WHERE ABS(stop_lat - ?) < 0.025 AND ABS(stop_lon - ?) < 0.025 LIMIT 15",
                (user_lat, user_lon),
            ).fetchall()
            dest_rows = conn.execute(
                "SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops WHERE ABS(stop_lat - ?) < 0.022 AND ABS(stop_lon - ?) < 0.022 LIMIT 15",
                (t_lat, t_lon),
            ).fetchall()
            if u_rows and dest_rows:
                u_ids = [r["stop_id"] for r in u_rows]
                d_ids = [r["stop_id"] for r in dest_rows]
                u_ph = ",".join("?" for _ in u_ids)
                d_ph = ",".join("?" for _ in d_ids)
                q_rows = conn.execute(
                    f"""
                    SELECT r.route_id, r.route_short_name, r.route_long_name, r.route_type,
                           s1.stop_name AS board_name, st1.departure_time
                    FROM stop_times st1
                    JOIN stop_times st2 ON st1.trip_id = st2.trip_id
                    JOIN trips t ON t.trip_id = st1.trip_id
                    JOIN routes r ON r.route_id = t.route_id
                    JOIN stops s1 ON s1.stop_id = st1.stop_id
                    WHERE st1.stop_id IN ({u_ph})
                      AND st2.stop_id IN ({d_ph})
                      AND st2.stop_sequence > st1.stop_sequence
                    ORDER BY CASE WHEN st1.departure_time >= ? THEN 0 ELSE 1 END, st1.departure_time
                    LIMIT 40
                    """,
                    [*u_ids, *d_ids, now_hhmmss],
                ).fetchall()
                for r in q_rows:
                    rkey = f"{c_fid}:{r['route_id']}"
                    if rkey not in bus_hits:
                        rtype = r["route_type"] if r["route_type"] is not None else 3
                        f_res = calculate_fare(
                            conn, c_fid, r["route_id"], r["route_short_name"] or "", r["route_long_name"] or "", rtype, road_km
                        )
                        bus_hits[rkey] = AccessTransportOption(
                            mode=f"{route_type_to_mode(rtype)} {r['route_short_name'] or r['route_id']}",
                            distance_km=road_km,
                            duration_min=bus_min,
                            fare_display=f"₹{int(f_res.amount)} ({f_res.label.split('•')[0].strip()})" if f_res.amount else f_res.label,
                            route_short_name=r["route_short_name"] or r["route_id"],
                            board_stop_name=r["board_name"],
                            next_departures=[],
                            note=r["route_long_name"] or f"Board at {r['board_name']}",
                        )
                    dep_t = (r["departure_time"] or "")[:5]
                    if dep_t and dep_t not in bus_hits[rkey].next_departures and len(bus_hits[rkey].next_departures) < 4:
                        bus_hits[rkey].next_departures.append(dep_t)
                    if len(bus_hits) >= 4:
                        break
        finally:
            conn.close()

    transports.extend(bus_hits.values())
    if not bus_hits and road_km >= 0.8:
        town_fare = calculate_fare(None, feed_id if feed_id in ("mtc", "tnstc") else "tnstc", "", "Local", f"Feeder -> {target['stop_name']}", 3, road_km)
        transports.append(
            AccessTransportOption(
                mode="Town / Share Feeder Bus",
                distance_km=road_km,
                duration_min=bus_min,
                fare_display=town_fare.label,
                route_short_name="Local Feeder",
                board_stop_name="Nearest main road bus stop",
                next_departures=["Every 10–15m"],
                note=f"Any town bus heading toward {target['stop_name']}",
            )
        )

    transports.append(
        AccessTransportOption(
            mode="Bike / Two-Wheeler",
            distance_km=road_km,
            duration_min=bike_min,
            fare_display=f"~₹{max(10, int(round(road_km * 3.5)))} fuel",
            note="Fastest personal road route",
        )
    )
    transports.append(
        AccessTransportOption(
            mode="Auto / Cab",
            distance_km=road_km,
            duration_min=auto_min,
            fare_display=f"~₹{max(35, int(round(30 + max(0.0, road_km - 1.5) * 16)))}",
            note=f"Direct drop at {target['stop_name']} entrance",
        )
    )

    upcoming_deps = get_stop_departures(stop_id=stop_id, network=feed_id, after_time=now_hhmmss, limit=8)
    if not upcoming_deps:
        upcoming_deps = get_stop_departures(stop_id=stop_id, network=feed_id, after_time=None, limit=8)

    return StopAccessPlan(
        stop_id=stop_id,
        stop_name=target["stop_name"],
        feed_id=feed_id,
        stop_lat=t_lat,
        stop_lon=t_lon,
        user_lat=user_lat,
        user_lon=user_lon,
        distance_km=road_km,
        walk_duration_min=walk_min,
        auto_duration_min=auto_min,
        shape=road_shape,
        transports=transports,
        next_stop_departures=upcoming_deps,
    )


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
    limit: int = 10,
    allow_transfer: bool = True,
    max_transfers: int = 5,
    target_coords: Optional[Tuple[float, float]] = None,
    origin_coords: Optional[Tuple[float, float]] = None,
) -> List[JourneyOption]:
    if not from_cluster or not to_cluster:
        return []
    eff_transfers = max_transfers if allow_transfer else 0
    return find_raptor_options(
        conn=conn,
        feed_id=feed_id,
        meta=meta,
        from_stop_ids=from_cluster,
        to_stop_ids=to_cluster,
        direct_km=direct_km,
        max_transfers=eff_transfers,
        limit=limit,
        origin_coords=origin_coords,
        target_coords=target_coords,
    )


def _fetch_stop_record(feed_id: str, stop_id: str) -> Optional[dict]:
    osm_st = get_station_by_id(stop_id)
    if osm_st:
        return {
            "stop_id": osm_st["id"],
            "stop_name": osm_st["name"],
            "stop_lat": float(osm_st["lat"]),
            "stop_lon": float(osm_st["lon"]),
            "district": osm_st.get("district"),
            "is_osm": True,
        }
    conn = get_sqlite_conn(feed_id)
    try:
        r = conn.execute("SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops WHERE stop_id = ?", (stop_id,)).fetchone()
        if not r:
            return None
        return {
            "stop_id": r["stop_id"],
            "stop_name": r["stop_name"],
            "stop_lat": float(r["stop_lat"]),
            "stop_lon": float(r["stop_lon"]),
            "is_osm": False,
        }
    finally:
        conn.close()


def _nearest_tnstc_stop(lat: float, lon: float) -> Optional[dict]:
    conn = get_sqlite_conn("tnstc")
    try:
        rows = conn.execute("SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops").fetchall()
        best = None
        best_d = float("inf")
        for r in rows:
            d = _haversine_km(lat, lon, r["stop_lat"], r["stop_lon"])
            if d < best_d:
                best_d = d
                best = {
                    "stop_id": r["stop_id"],
                    "stop_name": r["stop_name"],
                    "stop_lat": float(r["stop_lat"]),
                    "stop_lon": float(r["stop_lon"]),
                    "dist_km": d,
                }
        return best
    finally:
        conn.close()


def _is_tn_place_query(q: str) -> bool:
    """Return True when a stop/journey query refers to a Tamil Nadu district, town, or regional hub."""
    ql = q.strip().lower()
    if len(ql) < 3:
        return False
    if find_district_meta(ql):
        return True
    known = KNOWN_CITY_FEEDS.get(ql)
    if known is not None:
        return any(f in ("tnstc", "mtc") for f in known)
    tn_hits = search_tn_district_stations(q=ql, limit=5)
    return any(
        ql in (h.stop_name or "").lower()
        and ((h.stop_name or "").lower().startswith(ql) or f" {ql}" in (h.stop_name or "").lower())
        for h in tn_hits
    )


def _pick_coherent_stop_pair(
    f_cands: List[StopSummary],
    t_cands: List[StopSummary],
    f_clean: str,
    t_clean: str,
) -> Tuple[StopSummary, StopSummary]:
    """Select the Origin/Destination pair with strongest same-state / same-feed coherence so
    places like 'Kanyakumari -> Madurai' stay in Tamil Nadu (tnstc) instead of matching a minor stop in Bengaluru."""
    f_is_tn = _is_tn_place_query(f_clean) if f_clean else False
    t_is_tn = _is_tn_place_query(t_clean) if t_clean else False
    best_pair = (f_cands[0], t_cands[0])
    best_score = -10_000.0
    for fi, fc in enumerate(f_cands[:12]):
        for ti, tc in enumerate(t_cands[:12]):
            if fc.feed_id == tc.feed_id and fc.stop_id == tc.stop_id:
                continue
            score = 0.0
            if fc.feed_id == tc.feed_id:
                score += 120.0
            if fc.state and tc.state and fc.state.lower() == tc.state.lower():
                score += 85.0
            if f_is_tn and fc.feed_id in ("tnstc", "mtc"):
                score += 75.0
            if t_is_tn and tc.feed_id in ("tnstc", "mtc"):
                score += 75.0
            if f_is_tn and t_is_tn and fc.feed_id in ("tnstc", "mtc") and tc.feed_id in ("tnstc", "mtc"):
                score += 90.0
            if fc.feed_id in STATEWIDE_FEEDS:
                score += 25.0
            if tc.feed_id in STATEWIDE_FEEDS:
                score += 25.0
            if f_clean and fc.stop_name.lower() == f_clean.lower():
                score += 30.0
            if t_clean and tc.stop_name.lower() == t_clean.lower():
                score += 30.0
            if fc.stop_id.startswith(("osm_", "tn_hq_")):
                score -= 6.0  # Prefer canonical GTFS hub if identical name/state exists, use OSM cleanly when district hub isn't in GTFS
            if tc.stop_id.startswith(("osm_", "tn_hq_")):
                score -= 6.0
            score -= (fi * 2.0 + ti * 2.0)
            if score > best_score:
                best_score = score
                best_pair = (fc, tc)
    return best_pair


@app.get("/api/v1/journeys/by-query", response_model=List[JourneyOption])
def plan_journey_by_query(
    from_q: Optional[str] = Query(None),
    to_q: str = Query(..., min_length=1),
    from_lat: Optional[float] = Query(None),
    from_lon: Optional[float] = Query(None),
    state: Optional[str] = Query(None),
    network: str = Query("all"),
    max_transfers: int = Query(5, ge=0, le=5),
    limit: int = Query(10, ge=1, le=20),
):
    f_clean_in = autocorrect_place_query(from_q)[0] if (from_q or "").strip() else ""
    t_clean_in = autocorrect_place_query(to_q)[0]
    hint = " ".join(x for x in (f_clean_in, t_clean_in) if x)
    feed_ids = _resolve_target_feeds(state, network, q_hint=hint, lat=from_lat, lon=from_lon)
    if not feed_ids:
        return []

    has_live_from = from_lat is not None and from_lon is not None
    f_stops_all = search_stops(
        network=network,
        state=state,
        q="" if (has_live_from and not f_clean_in) else f_clean_in,
        lat=from_lat if has_live_from else None,
        lon=from_lon if has_live_from else None,
        limit=15,
    )
    t_stops_all = search_stops(network=network, state=state, q=t_clean_in, limit=15)

    if not f_stops_all and f_clean_in:
        geos = geocode_india_place(q=f_clean_in, state=state)
        if geos and geos[0].nearest_stop:
            f_stops_all = [geos[0].nearest_stop]
    if not t_stops_all:
        geos = geocode_india_place(q=t_clean_in, state=state)
        if geos and geos[0].nearest_stop:
            t_stops_all = [geos[0].nearest_stop]

    if not f_stops_all or not t_stops_all:
        return []

    chosen_f, chosen_t = _pick_coherent_stop_pair(f_stops_all, t_stops_all, f_clean_in, t_clean_in)
    return plan_journey(
        from_stop_id=chosen_f.stop_id,
        to_stop_id=chosen_t.stop_id,
        from_feed=chosen_f.feed_id,
        to_feed=chosen_t.feed_id,
        max_transfers=max_transfers,
        limit=limit,
    )


@app.get("/api/v1/journeys", response_model=List[JourneyOption])
def plan_journey(
    from_stop_id: str = Query(...),
    to_stop_id: str = Query(...),
    from_feed: str = Query("mtc"),
    to_feed: str = Query("mtc"),
    max_transfers: int = Query(5, ge=0, le=5),
    limit: int = Query(10, ge=1, le=20),
):
    feeds_map = {f["feed_id"]: f for f in get_india_bus_feeds()}

    f_stop = _fetch_stop_record(from_feed, from_stop_id)
    t_stop = _fetch_stop_record(to_feed, to_stop_id)

    if not f_stop or not t_stop:
        raise HTTPException(status_code=404, detail="Origin or destination stop not found")

    # Resolve OSM District Stand endpoints smoothly to nearest TNSTC trunk hubs (with aligned town feeder legs)
    eff_from_id = from_stop_id
    eff_to_id = to_stop_id
    if f_stop.get("is_osm") and from_feed == "tnstc":
        trunk_f = _nearest_tnstc_stop(f_stop["stop_lat"], f_stop["stop_lon"])
        if trunk_f:
            eff_from_id = trunk_f["stop_id"]
    if t_stop.get("is_osm") and to_feed == "tnstc":
        trunk_t = _nearest_tnstc_stop(t_stop["stop_lat"], t_stop["stop_lon"])
        if trunk_t:
            eff_to_id = trunk_t["stop_id"]

    direct_km = _haversine_km(f_stop["stop_lat"], f_stop["stop_lon"], t_stop["stop_lat"], t_stop["stop_lon"])
    results: List[JourneyOption] = []
    feeder_cache: Dict[Tuple[str, str], JourneyLeg] = {}

    def _get_or_build_feeder(
        a_id: str, a_name: str, a_lat: float, a_lon: float,
        b_id: str, b_name: str, b_lat: float, b_lon: float,
        feed_hint: str,
    ) -> JourneyLeg:
        key = (a_id, b_id)
        if key not in feeder_cache:
            f_km, f_min, f_shape = fetch_osrm_road_route(a_lat, a_lon, b_lat, b_lon)
            f_feed = "tnstc" if (feed_hint in ("tnstc", "mtc") or feeds_map.get(feed_hint, {}).get("state") == "Tamil Nadu") else feed_hint
            f_fare = calculate_fare(
                None,
                f_feed,
                "",
                "Local",
                f"{a_name} -> {b_name}",
                3,
                f_km,
                corridor_text=f"{a_name} {b_name}",
            )
            feeder_cache[key] = JourneyLeg(
                feed_id=f_feed,
                network_name="TN District Town / Feeder Bus" if f_feed == "tnstc" else "Local Town Feeder Bus",
                state=feeds_map.get(f_feed, {}).get("state") or "Tamil Nadu",
                route_id=f"FEED-{a_id[:8]}-{b_id[:8]}",
                route_short_name="TN Town Bus" if f_feed == "tnstc" else "Town Bus",
                route_long_name=f"{a_name} → {b_name}",
                route_type=3,
                mode_label="Town Bus",
                from_stop_id=a_id,
                from_stop_name=a_name,
                to_stop_id=b_id,
                to_stop_name=b_name,
                departure_time="",
                arrival_time="",
                stops_count=2,
                distance_km=f_km,
                estimated_duration_min=f_min,
                fare_amount=f_fare.amount,
                fare_currency=f_fare.currency,
                fare_label=f_fare.label,
                fare_source=f_fare.source,
                fare_tiers=f_fare.tiers,
                women_free_eligible=f_fare.women_free_eligible,
                stops=[
                    OrderedStop(stop_sequence=1, stop_id=a_id, stop_name=a_name, stop_lat=a_lat, stop_lon=a_lon),
                    OrderedStop(stop_sequence=2, stop_id=b_id, stop_name=b_name, stop_lat=b_lat, stop_lon=b_lon),
                ],
                shape=f_shape,
            )
        return feeder_cache[key]

    def _attach_endpoint_feeders(opts: List[JourneyOption]) -> List[JourneyOption]:
        """Prepend/append local town feeder legs whenever a trunk boarding hub sits >=2km from an OSM/selected town stand."""
        wrapped: List[JourneyOption] = []
        for opt in opts:
            if not opt.legs:
                continue
            new_legs = list(opt.legs)
            first_leg = new_legs[0]
            if first_leg.stops and first_leg.from_stop_name.lower() != f_stop["stop_name"].lower():
                fs0 = first_leg.stops[0]
                gap_s = _haversine_km(f_stop["stop_lat"], f_stop["stop_lon"], fs0.stop_lat, fs0.stop_lon)
                if gap_s >= 2.0 and (f_stop.get("is_osm") or gap_s >= 3.0):
                    new_legs.insert(
                        0,
                        _get_or_build_feeder(
                            from_stop_id, f_stop["stop_name"], f_stop["stop_lat"], f_stop["stop_lon"],
                            first_leg.from_stop_id, first_leg.from_stop_name, fs0.stop_lat, fs0.stop_lon,
                            from_feed,
                        ),
                    )
            last_leg = new_legs[-1]
            if last_leg.stops and last_leg.to_stop_name.lower() != t_stop["stop_name"].lower():
                ls1 = last_leg.stops[-1]
                gap_e = _haversine_km(ls1.stop_lat, ls1.stop_lon, t_stop["stop_lat"], t_stop["stop_lon"])
                if gap_e >= 2.0 and (t_stop.get("is_osm") or gap_e >= 3.0):
                    new_legs.append(
                        _get_or_build_feeder(
                            last_leg.to_stop_id, last_leg.to_stop_name, ls1.stop_lat, ls1.stop_lon,
                            to_stop_id, t_stop["stop_name"], t_stop["stop_lat"], t_stop["stop_lon"],
                            to_feed,
                        ),
                    )
            if len(new_legs) == len(opt.legs):
                wrapped.append(opt)
                continue
            if len(new_legs) - 1 > max_transfers:
                continue
            tot_km = round(sum(l.distance_km for l in new_legs), 1)
            tot_dur = sum(l.estimated_duration_min for l in new_legs) + (len(new_legs) - 1) * 8
            tot_stops = sum(l.stops_count for l in new_legs)
            fares = [l.fare_amount for l in new_legs if l.fare_amount is not None]
            tot_fare = round(sum(fares), 2) if fares else None
            hubs = " → ".join(l.to_stop_name for l in new_legs[:-1])
            wrapped.append(
                JourneyOption(
                    type="transfer" if len(new_legs) > 1 else opt.type,
                    transfers_count=len(new_legs) - 1,
                    is_best=opt.is_best,
                    transport_modes=list(dict.fromkeys(l.mode_label for l in new_legs)),
                    fare_amount=tot_fare,
                    fare_currency="INR",
                    fare_label=f"₹{int(tot_fare)} total ({len(new_legs)} buses)" if tot_fare is not None else opt.fare_label,
                    fare_source=opt.fare_source or "TNSTC / District Official Tariff (tnstc.in)",
                    fare_tiers=opt.fare_tiers,
                    women_free_eligible=all(l.women_free_eligible for l in new_legs),
                    has_live_tracking=opt.has_live_tracking,
                    total_stops=tot_stops,
                    total_distance_km=tot_km,
                    estimated_duration_min=tot_dur,
                    summary=f"{len(new_legs) - 1} Bus Change{'s' if len(new_legs) > 2 else ''} via {hubs}",
                    legs=new_legs,
                )
            )
        return wrapped or opts

    # 1. Intra-feed search if both resolved trunk stops share the same feed
    if from_feed == to_feed and eff_from_id != eff_to_id:
        conn = get_sqlite_conn(from_feed)
        try:
            f_row = conn.execute("SELECT stop_lat, stop_lon FROM stops WHERE stop_id = ?", (eff_from_id,)).fetchone()
            t_row = conn.execute("SELECT stop_lat, stop_lon FROM stops WHERE stop_id = ?", (eff_to_id,)).fetchone()
            if f_row and t_row:
                f_cl = [
                    r["stop_id"]
                    for r in conn.execute(
                        "SELECT stop_id FROM stops WHERE ABS(stop_lat - ?) < 0.025 AND ABS(stop_lon - ?) < 0.025 LIMIT 15",
                        (f_row["stop_lat"], f_row["stop_lon"]),
                    ).fetchall()
                ] or [eff_from_id]
                t_cl = [
                    r["stop_id"]
                    for r in conn.execute(
                        "SELECT stop_id FROM stops WHERE ABS(stop_lat - ?) < 0.025 AND ABS(stop_lon - ?) < 0.025 LIMIT 15",
                        (t_row["stop_lat"], t_row["stop_lon"]),
                    ).fetchall()
                ] or [eff_to_id]
                opts = _query_cluster_journeys(
                    conn,
                    from_feed,
                    feeds_map.get(from_feed, {}),
                    f_cl,
                    t_cl,
                    direct_km,
                    limit=limit,
                    max_transfers=max_transfers,
                    origin_coords=(f_stop["stop_lat"], f_stop["stop_lon"]),
                    target_coords=(t_stop["stop_lat"], t_stop["stop_lon"]),
                )
                results.extend(_attach_endpoint_feeders(opts))
        finally:
            conn.close()

    # 2. Direct / 1-5 transfer search across Statewide Intercity Feeds along the forward corridor
    cached_set = set(list_cached_feed_ids())
    statewide_list = [fid for fid in STATEWIDE_FEEDS.keys() if fid in cached_set]
    has_non_backtrack_direct = (
        from_feed == to_feed
        and any(
            o.transfers_count == 0
            and (
                not o.legs
                or not o.legs[0].stops
                or direct_km <= 25.0
                or _haversine_km(o.legs[0].stops[0].stop_lat, o.legs[0].stops[0].stop_lon, t_stop["stop_lat"], t_stop["stop_lon"]) <= direct_km + 8.0
            )
            for o in results
        )
    )
    if has_non_backtrack_direct:
        return results[:limit]

    f_token = f_stop["stop_name"].split(",")[0].split("(")[0].strip().split()[0]
    t_token = t_stop["stop_name"].split(",")[0].split("(")[0].strip().split()[0]

    from_state = feeds_map.get(from_feed, {}).get("state")
    to_state = feeds_map.get(to_feed, {}).get("state")
    if from_state and from_state == to_state:
        statewide_list.sort(key=lambda fid: (0 if STATEWIDE_FEEDS.get(fid) == from_state else 1, fid))

    def _forward_hub_sort_key(row: sqlite3.Row, is_origin: bool) -> tuple:
        r_lat, r_lon = float(row["stop_lat"]), float(row["stop_lon"])
        d_o = _haversine_km(f_stop["stop_lat"], f_stop["stop_lon"], r_lat, r_lon)
        d_d = _haversine_km(r_lat, r_lon, t_stop["stop_lat"], t_stop["stop_lon"])
        anchor_dist = d_o if is_origin else d_d
        if direct_km <= 25.0:
            return (0, 0.0, anchor_dist)
        backtrack = max(0.0, (d_d - direct_km) if is_origin else (d_o - direct_km))
        detour = max(0.0, (d_o + d_d) - direct_km)
        is_back = 1 if backtrack > 6.0 else 0
        return (is_back, round(detour * 2.5 + backtrack * 4.5 + anchor_dist, 2), anchor_dist)

    for ic_fid in statewide_list:
        if from_state and from_state == to_state and STATEWIDE_FEEDS.get(ic_fid) != from_state and any(o.transfers_count == 0 for o in results):
            break
        ic_conn = get_sqlite_conn(ic_fid)
        try:
            near_f_rows = ic_conn.execute(
                """
                SELECT stop_id, stop_name, stop_lat, stop_lon
                FROM stops
                WHERE ABS(stop_lat - ?) < 0.25 AND ABS(stop_lon - ?) < 0.25
                """,
                (f_stop["stop_lat"], f_stop["stop_lon"]),
            ).fetchall()
            if direct_km > 45.0:
                fwd_f = ic_conn.execute(
                    "SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops WHERE ABS(stop_lat - ?) < 0.65 AND ABS(stop_lon - ?) < 0.65",
                    (f_stop["stop_lat"], f_stop["stop_lon"]),
                ).fetchall()
                near_f_rows = list(
                    {
                        r["stop_id"]: r
                        for r in (
                            list(near_f_rows)
                            + [
                                r
                                for r in fwd_f
                                if _haversine_km(f_stop["stop_lat"], f_stop["stop_lon"], r["stop_lat"], r["stop_lon"])
                                + _haversine_km(r["stop_lat"], r["stop_lon"], t_stop["stop_lat"], t_stop["stop_lon"])
                                <= direct_km + 12.0
                                and _haversine_km(r["stop_lat"], r["stop_lon"], t_stop["stop_lat"], t_stop["stop_lon"]) < direct_km - 4.0
                            ]
                        )
                    }.values()
                )
            if len(f_token) >= 4:
                tok_f_rows = ic_conn.execute(
                    "SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops WHERE stop_name LIKE ? AND ABS(stop_lat - ?) < 0.45 AND ABS(stop_lon - ?) < 0.45 LIMIT 10",
                    (f"{f_token}%", f_stop["stop_lat"], f_stop["stop_lon"]),
                ).fetchall()
                near_f_rows = list({r["stop_id"]: r for r in (near_f_rows + tok_f_rows)}.values())

            near_t_rows = ic_conn.execute(
                """
                SELECT stop_id, stop_name, stop_lat, stop_lon
                FROM stops
                WHERE ABS(stop_lat - ?) < 0.25 AND ABS(stop_lon - ?) < 0.25
                """,
                (t_stop["stop_lat"], t_stop["stop_lon"]),
            ).fetchall()
            if direct_km > 45.0:
                fwd_t = ic_conn.execute(
                    "SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops WHERE ABS(stop_lat - ?) < 0.65 AND ABS(stop_lon - ?) < 0.65",
                    (t_stop["stop_lat"], t_stop["stop_lon"]),
                ).fetchall()
                near_t_rows = list(
                    {
                        r["stop_id"]: r
                        for r in (
                            list(near_t_rows)
                            + [
                                r
                                for r in fwd_t
                                if _haversine_km(f_stop["stop_lat"], f_stop["stop_lon"], r["stop_lat"], r["stop_lon"])
                                + _haversine_km(r["stop_lat"], r["stop_lon"], t_stop["stop_lat"], t_stop["stop_lon"])
                                <= direct_km + 12.0
                                and _haversine_km(f_stop["stop_lat"], f_stop["stop_lon"], r["stop_lat"], r["stop_lon"]) < direct_km - 4.0
                            ]
                        )
                    }.values()
                )
            if len(t_token) >= 4:
                tok_t_rows = ic_conn.execute(
                    "SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops WHERE stop_name LIKE ? AND ABS(stop_lat - ?) < 1.0 AND ABS(stop_lon - ?) < 1.0 LIMIT 10",
                    (f"{t_token}%", t_stop["stop_lat"], t_stop["stop_lon"]),
                ).fetchall()
                near_t_rows = list({r["stop_id"]: r for r in (near_t_rows + tok_t_rows)}.values())

            if not near_f_rows or not near_t_rows:
                continue

            # Prioritize hubs lying strictly along the O -> D forward corridor before off-direction terminals
            near_f_rows.sort(key=lambda r: _forward_hub_sort_key(r, True))
            near_t_rows.sort(key=lambda r: _forward_hub_sort_key(r, False))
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
                max_transfers=max_transfers,
                target_coords=(t_stop["stop_lat"], t_stop["stop_lon"]),
                origin_coords=(f_stop["stop_lat"], f_stop["stop_lon"]),
            )
            for opt in _attach_endpoint_feeders(ic_opts):
                is_interstate = feeds_map.get(from_feed, {}).get("state") != feeds_map.get(to_feed, {}).get("state")
                if opt.type == "direct":
                    opt.type = "interstate" if is_interstate else "direct"
                opt.summary = opt.summary or f"Via {feeds_map.get(ic_fid, {}).get('name', ic_fid.upper())}"
                results.append(opt)
        finally:
            ic_conn.close()

    def _build_tn_highway_direct() -> Optional[JourneyOption]:
        if from_feed not in ("tnstc", "mtc") or to_feed not in ("tnstc", "mtc") or direct_km < 1.0:
            return None
        hw_km, hw_min, hw_shape = fetch_osrm_road_route(
            f_stop["stop_lat"], f_stop["stop_lon"], t_stop["stop_lat"], t_stop["stop_lon"]
        )
        hw_fare = calculate_fare(
            None,
            "tnstc",
            "",
            "Express" if hw_km > 25 else "Ordinary",
            f"{f_stop['stop_name']} - {t_stop['stop_name']}",
            3,
            hw_km,
            corridor_text=f"{f_stop['stop_name']} {t_stop['stop_name']}",
        )
        osrm_stops = enrich_tn_corridor_stops(
            [
                OrderedStop(stop_sequence=1, stop_id=from_stop_id, stop_name=f_stop["stop_name"], stop_lat=f_stop["stop_lat"], stop_lon=f_stop["stop_lon"]),
                OrderedStop(stop_sequence=2, stop_id=to_stop_id, stop_name=t_stop["stop_name"], stop_lat=t_stop["stop_lat"], stop_lon=t_stop["stop_lon"]),
            ],
            hw_shape,
            hw_km,
        )
        osrm_leg = JourneyLeg(
            feed_id="tnstc",
            network_name="TNSTC / NH Direct Express Corridor",
            state="Tamil Nadu",
            route_id=f"TN-{from_stop_id[:6]}-{to_stop_id[:6]}",
            route_short_name="TNSTC Express" if hw_km > 25 else "TN District Bus",
            route_long_name=f"{f_stop['stop_name']} → {t_stop['stop_name']}",
            route_type=3,
            mode_label="Express Bus" if hw_km > 25 else "Town Bus",
            from_stop_id=from_stop_id,
            from_stop_name=f_stop["stop_name"],
            to_stop_id=to_stop_id,
            to_stop_name=t_stop["stop_name"],
            departure_time="",
            arrival_time="",
            stops_count=len(osrm_stops),
            distance_km=hw_km,
            estimated_duration_min=hw_min,
            fare_amount=hw_fare.amount,
            fare_currency=hw_fare.currency,
            fare_label=hw_fare.label,
            fare_source=hw_fare.source,
            fare_tiers=hw_fare.tiers,
            women_free_eligible=hw_fare.women_free_eligible,
            stops=osrm_stops,
            shape=hw_shape,
        )
        return JourneyOption(
            type="direct",
            transfers_count=0,
            is_best=False,
            transport_modes=[osrm_leg.mode_label],
            fare_amount=hw_fare.amount,
            fare_currency=hw_fare.currency,
            fare_label=hw_fare.label,
            fare_source=hw_fare.source,
            fare_tiers=hw_fare.tiers,
            women_free_eligible=hw_fare.women_free_eligible,
            has_live_tracking=False,
            total_stops=osrm_leg.stops_count,
            total_distance_km=hw_km,
            estimated_duration_min=hw_min,
            summary=f"Direct Highway Corridor • {f_stop['stop_name']} → {t_stop['stop_name']}",
            legs=[osrm_leg],
        )

    def _opt_backtrack_km(o: JourneyOption) -> float:
        if direct_km <= 25.0 or not o.legs:
            return 0.0
        bt = 0.0
        first_stops = o.legs[0].stops or []
        last_stops = o.legs[-1].stops or []
        if first_stops:
            # If the boarding stop after feeder goes >8km farther from Destination than Origin
            for st_idx in range(min(2, len(o.legs))):
                leg_s = o.legs[st_idx].stops or []
                if leg_s:
                    d_to_dest = _haversine_km(leg_s[0].stop_lat, leg_s[0].stop_lon, t_stop["stop_lat"], t_stop["stop_lon"])
                    bt = max(bt, max(0.0, d_to_dest - direct_km))
        if last_stops:
            d_from_orig = _haversine_km(f_stop["stop_lat"], f_stop["stop_lon"], last_stops[-1].stop_lat, last_stops[-1].stop_lon)
            bt = max(bt, max(0.0, d_from_orig - direct_km))
        return bt

    def _max_hub_detour_km(o: JourneyOption) -> float:
        if direct_km <= 25.0 or len(o.legs) <= 1:
            return 0.0
        worst = 0.0
        for leg in o.legs[:-1]:
            if leg.stops:
                hs = leg.stops[-1]
                d_oh = _haversine_km(f_stop["stop_lat"], f_stop["stop_lon"], hs.stop_lat, hs.stop_lon)
                d_hd = _haversine_km(hs.stop_lat, hs.stop_lon, t_stop["stop_lat"], t_stop["stop_lon"])
                worst = max(worst, (d_oh + d_hd) - direct_km)
        return worst

    # If an OSM district town stand has no non-backtracking 0-1 change GTFS route (e.g. Chengalpattu on NH-32 -> Tirunelveli),
    # include the direct forward highway corridor so commuters never get forced backwards 20+ km.
    if (
        (f_stop.get("is_osm") or t_stop.get("is_osm"))
        and from_feed in ("tnstc", "mtc")
        and to_feed in ("tnstc", "mtc")
        and direct_km > 35.0
        and not any(o.transfers_count <= 1 and _opt_backtrack_km(o) <= 6.0 for o in results)
    ):
        hw_direct = _build_tn_highway_direct()
        if hw_direct:
            results.append(hw_direct)

    if results:
        deduped: List[JourneyOption] = []
        seen_sigs = set()
        for opt in results:
            sig = tuple((l.route_short_name, l.from_stop_name.lower(), l.to_stop_name.lower()) for l in opt.legs)
            if sig not in seen_sigs:
                seen_sigs.add(sig)
                opt.is_best = False
                deduped.append(opt)
        results = deduped

        # Filter out out-of-state detours for same-state trips & backtracking waste when clean alternatives exist
        if from_state and to_state and from_state == to_state:
            same_state_only = [
                o for o in results if all((l.state or from_state) == from_state for l in o.legs)
            ]
            if same_state_only:
                results = same_state_only

        non_backtrack = [o for o in results if _opt_backtrack_km(o) <= 8.0]
        if non_backtrack:
            results = non_backtrack

        # Keep alternatives strictly in-between along the same corridor (no oversized coverage detours)
        if direct_km > 25.0 and len(results) > 1:
            min_route_km = min(o.total_distance_km for o in results)
            detour_cap = max(direct_km * 0.24 + 14.0, (min_route_km - direct_km) + 18.0)
            corridor_clean = [
                o
                for o in results
                if o.total_distance_km <= min_route_km * 1.24 + 14.0
                and _max_hub_detour_km(o) <= detour_cap
            ]
            if corridor_clean:
                results = corridor_clean

        # Rank Best Option strictly by lowest Distance + Fare Amount + Time (with anti-backtrack penalty)
        min_km_val = max(min(o.total_distance_km for o in results), 1.0)
        min_dur_val = max(min(o.estimated_duration_min for o in results), 1.0)
        fares_list = [o.fare_amount for o in results if o.fare_amount is not None and o.fare_amount > 0]
        min_fare_val = max(min(fares_list), 1.0) if fares_list else 1.0
        avg_fare_val = (sum(fares_list) / len(fares_list)) if fares_list else 100.0

        def _best_score(o: JourneyOption) -> tuple:
            f_val = o.fare_amount if (o.fare_amount is not None and o.fare_amount > 0) else avg_fare_val
            bt_val = _opt_backtrack_km(o)
            dt_val = _max_hub_detour_km(o)
            is_synth = 0.04 if (o.legs and "Highway Corridor" in (o.legs[0].network_name or "")) else 0.0
            score = (
                (o.total_distance_km / min_km_val) * 0.42
                + (f_val / min_fare_val) * 0.38
                + (o.estimated_duration_min / min_dur_val) * 0.20
                + o.transfers_count * 0.025
                + is_synth
                + (bt_val / max(direct_km, 25.0)) * 1.8
                + (dt_val / max(direct_km, 25.0)) * 0.45
            )
            return (round(score, 4), o.total_distance_km, f_val, o.estimated_duration_min, o.transfers_count)

        results.sort(key=_best_score)
        results[0].is_best = True
        final_opts = results[:limit]
        for opt in final_opts:
            changed = False
            for leg in opt.legs:
                if leg.feed_id == "tnstc" and len(leg.stops) <= 8 and leg.distance_km >= 6.0 and len(leg.shape) >= 2:
                    enriched = enrich_tn_corridor_stops(leg.stops, leg.shape, leg.distance_km)
                    if len(enriched) > len(leg.stops):
                        leg.stops = enriched
                        leg.stops_count = len(enriched)
                        changed = True
            if changed:
                opt.total_stops = sum(l.stops_count for l in opt.legs)
        return final_opts

    # 3. Direct OSRM Highway / Inter-District Corridor fallback when BOTH points are in Tamil Nadu (covers all 38x38 districts cleanly!)
    hw_fallback = _build_tn_highway_direct()
    if hw_fallback:
        hw_fallback.is_best = True
        return [hw_fallback]

    # 4. Multi-State 2-Feed Bridge (strictly guarded against extreme detours like Chennai -> Bengaluru -> Salem)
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

                    f1_res = calculate_fare(None, f1, r1["route_id"], r1["route_short_name"] or "", r1["route_long_name"] or "", 3, km1)
                    f2_res = calculate_fare(None, f2, r2["route_id"], r2["route_short_name"] or "", r2["route_long_name"] or "", 3, km2)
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
                        fare_amount=f1_res.amount,
                        fare_currency=f1_res.currency,
                        fare_label=f1_res.label,
                        fare_source=f1_res.source,
                        fare_tiers=f1_res.tiers,
                        women_free_eligible=f1_res.women_free_eligible,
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
                        fare_amount=f2_res.amount,
                        fare_currency=f2_res.currency,
                        fare_label=f2_res.label,
                        fare_source=f2_res.source,
                        fare_tiers=f2_res.tiers,
                        women_free_eligible=f2_res.women_free_eligible,
                        shape=s2_shape,
                    )
                    tot_fare = round((f1_res.amount or 0) + (f2_res.amount or 0), 2)
                    bridge_candidates.append(
                        JourneyOption(
                            type="interstate",
                            transfers_count=1,
                            transport_modes=["Bus"],
                            fare_amount=tot_fare if tot_fare > 0 else None,
                            fare_currency="INR",
                            fare_label=f"₹{int(tot_fare)} total (2 legs)" if tot_fare > 0 else "Fare calculated per Govt. tariff",
                            fare_source="Inter-State State RTC Tariff",
                            has_live_tracking=bool(
                                feeds_map.get(f1, {}).get("has_realtime")
                                or feeds_map.get(f2, {}).get("has_realtime")
                            ),
                            total_stops=leg1.stops_count + leg2.stops_count,
                            total_distance_km=round(tot_km, 1),
                            estimated_duration_min=d1 + d2 + 20,
                            summary=f"1 Bus Change • Inter-State via {r1['stop_name']} ({feeds_map.get(f1, {}).get('state')} → {feeds_map.get(f2, {}).get('state')})",
                            legs=[leg1, leg2],
                        )
                    )
            finally:
                c2.close()

    bridge_candidates.sort(key=lambda o: (o.total_distance_km, o.estimated_duration_min))
    if bridge_candidates:
        bridge_candidates[0].is_best = True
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


def _bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(math.radians(lat2))
    x = math.cos(math.radians(lat1)) * math.sin(math.radians(lat2)) - math.sin(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360.0) % 360.0


def _compass_label(bearing: Optional[float]) -> Optional[str]:
    if bearing is None:
        return None
    dirs = ["North", "North-East", "East", "South-East", "South", "South-West", "West", "North-West"]
    idx = int(((bearing % 360.0) + 22.5) // 45.0) % 8
    return f"{dirs[idx]} ({round(bearing) % 360}°)"


@app.get("/api/v1/vehicles/inspect", response_model=VehicleInsightResponse)
def inspect_live_vehicle(
    feed_id: str = Query(...),
    vehicle_id: str = Query(...),
    lat: float = Query(...),
    lon: float = Query(...),
    route_id: Optional[str] = Query(None),
    trip_id: Optional[str] = Query(None),
    bearing: Optional[float] = Query(None),
):
    dir_label = _compass_label(bearing)
    if not is_feed_cached(feed_id):
        try:
            ensure_feed_cached(feed_id)
        except Exception:
            return VehicleInsightResponse(
                feed_id=feed_id,
                vehicle_id=vehicle_id,
                route_short_name=route_id,
                direction_label=dir_label,
                bearing=bearing,
            )

    conn = get_sqlite_conn(feed_id)
    try:
        near_rows = conn.execute(
            "SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops WHERE ABS(stop_lat - ?) < 0.15 AND ABS(stop_lon - ?) < 0.15",
            (lat, lon),
        ).fetchall()
        nearest_name = None
        nearest_lat = None
        nearest_lon = None
        nearest_km = None
        best_d = float("inf")
        for r in near_rows:
            d = _haversine_km(lat, lon, r["stop_lat"], r["stop_lon"])
            if d < best_d:
                best_d = d
                nearest_name = r["stop_name"]
                nearest_lat = r["stop_lat"]
                nearest_lon = r["stop_lon"]
                nearest_km = round(d, 2)

        t_row = None
        if trip_id:
            t_row = conn.execute(
                """
                SELECT t.trip_id, t.route_id, COALESCE(t.direction_id, 0) AS dir_id,
                       r.route_short_name, r.route_long_name
                FROM trips t JOIN routes r ON r.route_id = t.route_id
                WHERE t.trip_id = ? LIMIT 1
                """,
                (trip_id,),
            ).fetchone()
        if t_row is None and route_id:
            r_rows = conn.execute(
                """
                SELECT t.trip_id, t.route_id, COALESCE(t.direction_id, 0) AS dir_id,
                       r.route_short_name, r.route_long_name
                FROM trips t JOIN routes r ON r.route_id = t.route_id
                WHERE r.route_id = ? OR LOWER(r.route_short_name) = LOWER(?)
                GROUP BY COALESCE(t.direction_id, 0)
                LIMIT 2
                """,
                (route_id, route_id),
            ).fetchall()
            if r_rows:
                t_row = r_rows[0]
                # If bearing is given and both directions exist, match trip whose progression matches bearing
                if bearing is not None and len(r_rows) > 1:
                    best_score = 999.0
                    for cand in r_rows:
                        c_stops = conn.execute(
                            "SELECT s.stop_lat, s.stop_lon FROM stop_times st JOIN stops s ON s.stop_id = st.stop_id WHERE st.trip_id = ? ORDER BY st.stop_sequence",
                            (cand["trip_id"],),
                        ).fetchall()
                        if len(c_stops) >= 2:
                            ci = min(range(len(c_stops) - 1), key=lambda k: _haversine_km(lat, lon, c_stops[k]["stop_lat"], c_stops[k]["stop_lon"]))
                            seg_b = _bearing_deg(c_stops[ci]["stop_lat"], c_stops[ci]["stop_lon"], c_stops[ci + 1]["stop_lat"], c_stops[ci + 1]["stop_lon"])
                            diff = abs((seg_b - bearing + 180) % 360 - 180)
                            if diff < best_score:
                                best_score = diff
                                t_row = cand

        origin_stop = None
        dest_stop = None
        next_stop = None
        next_km = None
        r_short = route_id
        r_long = None

        if t_row is not None:
            r_short = t_row["route_short_name"] or t_row["route_id"]
            r_long = t_row["route_long_name"]
            st_rows = conn.execute(
                """
                SELECT s.stop_name, s.stop_lat, s.stop_lon
                FROM stop_times st
                JOIN stops s ON s.stop_id = st.stop_id
                WHERE st.trip_id = ?
                ORDER BY st.stop_sequence
                """,
                (t_row["trip_id"],),
            ).fetchall()
            if st_rows:
                origin_stop = st_rows[0]["stop_name"]
                dest_stop = st_rows[-1]["stop_name"]
                best_idx = min(range(len(st_rows)), key=lambda i: _haversine_km(lat, lon, st_rows[i]["stop_lat"], st_rows[i]["stop_lon"]))
                next_idx = best_idx + 1 if best_idx + 1 < len(st_rows) else best_idx
                next_stop = st_rows[next_idx]["stop_name"]
                next_km = round(_haversine_km(lat, lon, st_rows[next_idx]["stop_lat"], st_rows[next_idx]["stop_lon"]), 2)

        return VehicleInsightResponse(
            feed_id=feed_id,
            vehicle_id=vehicle_id,
            route_short_name=r_short,
            route_long_name=r_long,
            origin_stop=origin_stop,
            destination_stop=dest_stop,
            nearest_stop_name=nearest_name,
            nearest_stop_lat=nearest_lat,
            nearest_stop_lon=nearest_lon,
            nearest_stop_distance_km=nearest_km,
            next_stop_name=next_stop,
            next_stop_distance_km=next_km,
            direction_label=dir_label,
            bearing=bearing,
        )
    finally:
        conn.close()


@app.get("/api/v1/networks/{network_id}/status", response_model=NetworkStatus)
def get_network_status(network_id: str):
    return fetch_network_status(network_id=network_id)
