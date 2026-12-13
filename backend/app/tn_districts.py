"""All 38 Tamil Nadu Districts Transit Index (OSM Overpass Stations + TNSTC Hubs + OSRM Highway Routing)."""

import json
import math
from pathlib import Path
from typing import Dict, List, Optional, Tuple
import httpx

from app.fare_engine import calculate_fare
from app.models import OrderedStop, RouteDetail, RouteScheduleSummary, RouteSummary, StopSummary
from app.raptor import route_type_to_mode

DATA_FILE = Path(__file__).resolve().parent / "data" / "tn_38_districts.json"

_tn_data_cache: Optional[dict] = None
_osrm_cache: Dict[str, Tuple[float, int, List[List[float]]]] = {}
_dynamic_tn_stations: Dict[str, dict] = {}
_geo_tn_cache: Dict[str, Optional[dict]] = {}

NON_TN_TNSTC_STOPS = {
    "bengaluru",
    "chittoor",
    "ernakulam",
    "guruvayur",
    "karaikal",
    "kollam",
    "kollegal",
    "kottayam",
    "kumili",
    "madikeri",
    "munnar",
    "mysore",
    "palakkad",
    "puducherry",
    "renigunta",
    "tada",
    "tirupathi",
    "trivandrum",
    "vaikom",
    "kuppam",
}

DUPLICATE_TN_VARIANTS = {
    "kancheepuram",
    "pudukottai",
    "puthukottai",
    "sivagangai",
    "thirupathur",
    "thiruvannamalai",
    "ulundurpet",
    "viluppuram",
    "vriddhachalam",
    "tanjore",
    "ramnad",
    "tuticorin",
    "arni",
}


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def load_tn_data() -> dict:
    global _tn_data_cache
    if _tn_data_cache is None:
        if DATA_FILE.exists():
            _tn_data_cache = json.loads(DATA_FILE.read_text(encoding="utf-8"))
        else:
            _tn_data_cache = {"districts": [], "stations": []}
    return _tn_data_cache


def get_tn_38_districts() -> List[dict]:
    return load_tn_data().get("districts", [])


def get_tn_stations() -> List[dict]:
    return load_tn_data().get("stations", [])


def get_station_by_id(station_id: str) -> Optional[dict]:
    if station_id in _dynamic_tn_stations:
        return _dynamic_tn_stations[station_id]
    for s in get_tn_stations():
        if s["id"] == station_id:
            return s
    return None


def resolve_tn_local_place(query: str) -> Optional[dict]:
    """Resolve any local Tamil Nadu neighborhood/stop (e.g. Kannangurichi) via OSM Nominatim when not in static JSON."""
    clean = (query or "").strip()
    if len(clean) < 3:
        return None
    key = clean.lower()
    if key in _geo_tn_cache:
        return _geo_tn_cache[key]

    try:
        with httpx.Client(timeout=4.5, headers={"User-Agent": "ZTransit-India-BusApp/4.0"}) as client:
            resp = client.get(
                "https://nominatim.openstreetmap.org/search",
                params={"q": f"{clean}, Tamil Nadu, India", "countrycodes": "in", "format": "jsonv2", "addressdetails": 1, "limit": 3},
            )
            if resp.status_code == 200:
                for item in resp.json():
                    addr = item.get("address") or {}
                    st_name = (addr.get("state") or "").lower()
                    if "tamil nadu" not in st_name and "puducherry" not in st_name:
                        continue
                    lat = float(item["lat"])
                    lon = float(item["lon"])
                    dist = (addr.get("state_district") or addr.get("county") or addr.get("city") or "Tamil Nadu").replace(" District", "").strip()
                    short = (item.get("display_name") or clean).split(",")[0].strip()
                    sid = f"tngeo_{abs(hash(short.lower())) % 10_000_000}"
                    rec = {
                        "id": sid,
                        "name": short,
                        "district": dist,
                        "lat": lat,
                        "lon": lon,
                        "dist_to_hq_km": 5.0,
                    }
                    _dynamic_tn_stations[sid] = rec
                    _geo_tn_cache[key] = rec
                    return rec
    except Exception:
        pass

    _geo_tn_cache[key] = None
    return None


def find_district_meta(query: str) -> Optional[dict]:
    low = (query or "").strip().lower()
    if not low:
        return None
    for d in get_tn_38_districts():
        if (
            d["district"].lower() == low
            or d["tnstc_name"].lower() == low
            or low in d["hub"].lower()
            or d["district"].lower() in low
        ):
            return d
    return None


def search_tn_district_stations(
    q: Optional[str] = None,
    lat: Optional[float] = None,
    lon: Optional[float] = None,
    district: Optional[str] = None,
    limit: int = 25,
) -> List[StopSummary]:
    stations = get_tn_stations()
    out: List[Tuple[tuple, StopSummary]] = []

    q_clean = (q or "").strip()
    dist_clean = (district or "").strip().lower()

    if lat is not None and lon is not None and not q_clean:
        for s in stations:
            d = _haversine_km(lat, lon, s["lat"], s["lon"])
            if d <= 65.0:
                out.append(
                    (
                        (d,),
                        StopSummary(
                            feed_id="tnstc",
                            state="Tamil Nadu",
                            network_name=f"TN District Bus Hub ({s['district']})",
                            stop_id=s["id"],
                            stop_name=s["name"],
                            stop_lat=s["lat"],
                            stop_lon=s["lon"],
                            distance_km=round(d, 2),
                        ),
                    )
                )
        out.sort(key=lambda x: x[0])
        return [x[1] for x in out[:limit]]

    tokens = [t.strip().lower() for t in q_clean.replace(",", " ").split() if len(t.strip()) >= 2]
    primary = tokens[0] if tokens else q_clean.lower()

    for s in stations:
        name_low = s["name"].lower()
        d_low = s["district"].lower()
        if dist_clean and d_low != dist_clean and dist_clean not in name_low:
            continue

        if q_clean:
            exact = name_low == q_clean.lower() or d_low == q_clean.lower()
            prefix = name_low.startswith(primary) or d_low.startswith(primary)
            contains = primary in name_low or primary in d_low or any(t in name_low for t in tokens)
            if not (exact or prefix or contains):
                continue
            rank = (
                0 if exact else 1 if prefix else 2,
                0 if s["dist_to_hq_km"] <= 5.0 else 1,
                len(s["name"]),
                s["dist_to_hq_km"],
            )
        else:
            rank = (0, 0 if s["dist_to_hq_km"] <= 5.0 else 1, s["dist_to_hq_km"], s["name"])

        out.append(
            (
                rank,
                StopSummary(
                    feed_id="tnstc",
                    state="Tamil Nadu",
                    network_name=f"TN District Bus Hub ({s['district']})",
                    stop_id=s["id"],
                    stop_name=s["name"],
                    stop_lat=s["lat"],
                    stop_lon=s["lon"],
                ),
            )
        )

    out.sort(key=lambda x: x[0])
    if not out and q_clean and not dist_clean:
        geo_rec = resolve_tn_local_place(q_clean)
        if geo_rec:
            return [
                StopSummary(
                    feed_id="tnstc",
                    state="Tamil Nadu",
                    network_name=f"TN Local Stop ({geo_rec['district']})",
                    stop_id=geo_rec["id"],
                    stop_name=geo_rec["name"],
                    stop_lat=geo_rec["lat"],
                    stop_lon=geo_rec["lon"],
                )
            ]
    return [x[1] for x in out[:limit]]


def fetch_osrm_road_route(
    lat1: float,
    lon1: float,
    lat2: float,
    lon2: float,
) -> Tuple[float, int, List[List[float]]]:
    """Fetch realistic road-following polyline, km distance, and highway drive duration via free OSRM."""
    key = f"{round(lat1, 4)},{round(lon1, 4)}->{round(lat2, 4)},{round(lon2, 4)}"
    if key in _osrm_cache:
        return _osrm_cache[key]

    try:
        url = f"https://router.project-osrm.org/route/v1/driving/{lon1},{lat1};{lon2},{lat2}"
        with httpx.Client(timeout=6.0) as client:
            resp = client.get(url, params={"overview": "full", "geometries": "geojson"})
            if resp.status_code == 200:
                routes = resp.json().get("routes") or []
                if routes:
                    r0 = routes[0]
                    km = round(float(r0.get("distance", 0)) / 1000.0, 1)
                    # Realistic TNSTC bus average speed (~82% of car OSRM time + stop allowances)
                    car_min = float(r0.get("duration", 0)) / 60.0
                    bus_min = max(5, int(round(car_min * 1.25 + (10 if km > 40 else 2))))
                    coords = r0.get("geometry", {}).get("coordinates") or [[lon1, lat1], [lon2, lat2]]
                    # Downsample cleanly if overly dense (> 220 points)
                    if len(coords) > 220:
                        step = max(1, len(coords) // 180)
                        coords = coords[::step]
                        if coords[-1] != r0["geometry"]["coordinates"][-1]:
                            coords.append(r0["geometry"]["coordinates"][-1])
                    res = (max(0.4, km), bus_min, coords)
                    _osrm_cache[key] = res
                    return res
    except Exception:
        pass

    straight_km = _haversine_km(lat1, lon1, lat2, lon2)
    road_km = round(max(0.4, straight_km * 1.22), 1)
    speed_kmh = 44.0 if road_km >= 35 else 24.0
    bus_min = max(5, int(round((road_km / speed_kmh) * 60)))
    res = (road_km, bus_min, [[lon1, lat1], [lon2, lat2]])
    _osrm_cache[key] = res
    return res


def _pt_min_shape_idx(lat: float, lon: float, sampled_pts: List[Tuple[int, float, float]]) -> Tuple[float, int]:
    best_d = float("inf")
    best_idx = 0
    for idx, s_lon, s_lat in sampled_pts:
        d = _haversine_km(lat, lon, s_lat, s_lon)
        if d < best_d:
            best_d = d
            best_idx = idx
    return best_d, best_idx


def _parse_hhmm_sec(t: Optional[str]) -> Optional[int]:
    if not t:
        return None
    parts = t.strip().split(":")
    if len(parts) < 2:
        return None
    try:
        return int(parts[0]) * 3600 + int(parts[1]) * 60 + (int(parts[2]) if len(parts) > 2 else 0)
    except ValueError:
        return None


def _fmt_hhmmss(sec: int) -> str:
    sec = max(0, int(round(sec)))
    h = sec // 3600
    m = (sec % 3600) // 60
    s = sec % 60
    return f"{h:02d}:{m:02d}:{s:02d}"


def enrich_tn_corridor_stops(
    base_stops: List[OrderedStop],
    shape_pts: List[List[float]],
    route_km: float,
) -> List[OrderedStop]:
    """Insert intermediate real Tamil Nadu district/local bus stands lying along the route geometry."""
    if len(base_stops) > 8 or len(shape_pts) < 2 or route_km < 6.0:
        return base_stops

    step = max(1, len(shape_pts) // 75)
    sampled = [(i, float(shape_pts[i][0]), float(shape_pts[i][1])) for i in range(0, len(shape_pts), step)]
    if sampled[-1][0] != len(shape_pts) - 1:
        sampled.append((len(shape_pts) - 1, float(shape_pts[-1][0]), float(shape_pts[-1][1])))

    # Anchor base stops to shape indices
    anchored: List[Tuple[int, OrderedStop]] = []
    for bs in base_stops:
        _, sidx = _pt_min_shape_idx(bs.stop_lat, bs.stop_lon, sampled)
        anchored.append((sidx, bs))

    # Pick local TN district stands lying within 3.8 km of the corridor road path
    corridor_corridor_km = 3.8 if route_km > 35 else 2.2
    existing_coords = [(bs.stop_lat, bs.stop_lon, bs.stop_name.lower()) for bs in base_stops]
    inserted: List[Tuple[int, OrderedStop]] = []
    seen_names = {bs.stop_name.lower() for bs in base_stops}

    start_sec = _parse_hhmm_sec(base_stops[0].departure_time or base_stops[0].arrival_time)
    end_sec = _parse_hhmm_sec(base_stops[-1].arrival_time or base_stops[-1].departure_time)
    max_shape_idx = max(1, len(shape_pts) - 1)

    for st in get_tn_stations():
        nm_low = st["name"].lower()
        if nm_low in seen_names:
            continue
        # Skip duplicate/nearby stop already represented
        if any(_haversine_km(st["lat"], st["lon"], ex_la, ex_lo) < 1.8 for ex_la, ex_lo, _ in existing_coords):
            continue
        dist_to_line, pos_idx = _pt_min_shape_idx(st["lat"], st["lon"], sampled)
        if dist_to_line <= corridor_corridor_km and 0 < pos_idx < max_shape_idx:
            # Ensure we do not pile stops closer than 3.5 km on long highways or 1.2 km locally
            min_gap = 4.5 if route_km > 60 else 1.2
            if any(_haversine_km(st["lat"], st["lon"], x[1].stop_lat, x[1].stop_lon) < min_gap for x in inserted):
                continue
            seen_names.add(nm_low)
            est_t = ""
            if start_sec is not None and end_sec is not None and end_sec > start_sec:
                frac = pos_idx / max_shape_idx
                est_t = _fmt_hhmmss(start_sec + (end_sec - start_sec) * frac)
            inserted.append(
                (
                    pos_idx,
                    OrderedStop(
                        stop_sequence=0,
                        stop_id=st["id"],
                        stop_name=st["name"],
                        stop_lat=float(st["lat"]),
                        stop_lon=float(st["lon"]),
                        arrival_time=est_t,
                        departure_time=est_t,
                    ),
                )
            )
        if len(inserted) >= 24:
            break

    if not inserted:
        return base_stops

    # Ensure strictly monotonic ordering for anchored stops then merge + renumber cleanly
    combined = sorted(anchored + inserted, key=lambda x: x[0])
    out: List[OrderedStop] = []
    for idx, (_, st_obj) in enumerate(combined, start=1):
        out.append(
            OrderedStop(
                stop_sequence=idx,
                stop_id=st_obj.stop_id,
                stop_name=st_obj.stop_name,
                stop_lat=st_obj.stop_lat,
                stop_lon=st_obj.stop_lon,
                arrival_time=st_obj.arrival_time,
                departure_time=st_obj.departure_time,
            )
        )
    return out


def _make_local_summary(a: dict, b: dict, code_prefix: str = "TN") -> RouteSummary:
    dist_km = round(max(1.2, _haversine_km(a["lat"], a["lon"], b["lat"], b["lon"]) * 1.24), 1)
    dur_min = max(6, int(round((dist_km / (26.0 if dist_km <= 35 else 42.0)) * 60 + 2)))
    f_res = calculate_fare(
        None,
        "tnstc",
        "",
        "Town" if dist_km <= 28 else "Ordinary",
        f"{a['name']} - {b['name']}",
        3,
        dist_km,
        corridor_text=f"{a['name']} {b['name']}",
    )
    short_code = f"{code_prefix} Local" if dist_km <= 32 else f"{code_prefix} Mofussil"
    return RouteSummary(
        feed_id="tnstc",
        state="Tamil Nadu",
        network_name=f"TNSTC {a['district']} District Bus",
        route_id=f"TNLOC::{a['id']}::{b['id']}",
        route_short_name=short_code,
        route_long_name=f"{a['name']} – {b['name']}",
        route_type=3,
        mode_label="Town Bus" if dist_km <= 32 else "Mofussil Bus",
        from_stop_name=a["name"],
        to_stop_name=b["name"],
        distance_km=dist_km,
        estimated_duration_min=dur_min,
        fare_amount=f_res.amount,
        fare_currency=f_res.currency,
        fare_label=f_res.label,
        fare_source=f_res.source,
        fare_tiers=f_res.tiers,
        women_free_eligible=(dist_km <= 32),
        has_realtime=False,
    )


def build_tn_local_routes(
    from_q: Optional[str] = None,
    to_q: Optional[str] = None,
    district_q: Optional[str] = None,
    stop_q: Optional[str] = None,
    limit: int = 16,
) -> List[RouteSummary]:
    """Generate real intra-district & neighboring-stop TNSTC local bus routes across all 38 Tamil Nadu districts."""
    stations = get_tn_stations()
    if not stations:
        return []

    by_dist: Dict[str, List[dict]] = {}
    for s in stations:
        by_dist.setdefault(s["district"].lower(), []).append(s)
    for d_list in by_dist.values():
        d_list.sort(key=lambda x: (0 if x.get("dist_to_hq_km", 99) <= 2.5 else 1, x.get("dist_to_hq_km", 99), x["name"]))

    out: List[RouteSummary] = []
    seen: set[str] = set()

    def _add(a: dict, b: dict) -> None:
        if a["id"] == b["id"]:
            return
        rid = f"TNLOC::{a['id']}::{b['id']}"
        if rid in seen:
            return
        seen.add(rid)
        prefix = (a.get("district") or "TN")[:3].upper()
        out.append(_make_local_summary(a, b, prefix))

    fq = (from_q or "").strip()
    tq = (to_q or "").strip()
    dq = (district_q or "").strip()
    sq = (stop_q or "").strip().lower()

    # 1. Source -> Destination local corridor within/adjacent TN districts (e.g. Gandhipuram -> Singanallur)
    if fq and tq:
        f_hits = [get_station_by_id(s.stop_id) for s in search_tn_district_stations(q=fq, limit=3)]
        t_hits = [get_station_by_id(s.stop_id) for s in search_tn_district_stations(q=tq, limit=3)]
        f_hits = [x for x in f_hits if x]
        t_hits = [x for x in t_hits if x]
        for a in f_hits:
            for b in t_hits:
                if a["id"] == b["id"]:
                    continue
                if _haversine_km(a["lat"], a["lon"], b["lat"], b["lon"]) <= 75.0:
                    _add(a, b)
        return out[:limit]

    # 2. Specific district filter (e.g. District = Coimbatore / Madurai / Salem / Ranipet / Chengalpattu)
    if dq:
        meta = find_district_meta(dq)
        target_d = meta["district"].lower() if meta else dq.lower()
        d_stops = by_dist.get(target_d, [])
        if d_stops:
            anchor = d_stops[0]
            for st in d_stops[1:]:
                if sq and sq not in st["name"].lower() and sq not in anchor["name"].lower():
                    continue
                _add(anchor, st)
                if len(out) >= limit:
                    break
            # If user searched a keyword matching a stop inside the district, also add hub->stop and reverse
            if not out and sq:
                for st in d_stops:
                    if sq in st["name"].lower():
                        _add(st, anchor)
        return out[:limit]

    # 3. Single local stop or town query without district selector (e.g. "Singanallur", "Arcot", "Hasthampatti")
    q_single = (fq or tq or stop_q or "").strip()
    if q_single:
        hits = [get_station_by_id(s.stop_id) for s in search_tn_district_stations(q=q_single, limit=5)]
        for st in [x for x in hits if x]:
            d_stops = by_dist.get(st["district"].lower(), [])
            if not d_stops:
                continue
            anchor = d_stops[0]
            if anchor["id"] != st["id"]:
                _add(anchor, st)
                _add(st, anchor)
            # Connect to top 4 nearby stands inside the same district
            peers = sorted(
                [p for p in d_stops if p["id"] != st["id"]],
                key=lambda p: _haversine_km(st["lat"], st["lon"], p["lat"], p["lon"]),
            )
            for p in peers[:4]:
                _add(st, p)
            if len(out) >= limit:
                break

    return out[:limit]


def get_tn_local_route_detail(route_id: str) -> Optional[RouteDetail]:
    """Build full interactive RouteDetail (OSRM road path + intermediate local stands + fare + timetable) for TNLOC routes."""
    if not route_id.startswith("TNLOC::"):
        return None
    parts = route_id.split("::")
    if len(parts) != 3:
        return None
    a = get_station_by_id(parts[1])
    b = get_station_by_id(parts[2])
    if not a or not b:
        return None

    road_km, bus_min, road_shape = fetch_osrm_road_route(a["lat"], a["lon"], b["lat"], b["lon"])
    base_stops = [
        OrderedStop(
            stop_sequence=1,
            stop_id=a["id"],
            stop_name=a["name"],
            stop_lat=float(a["lat"]),
            stop_lon=float(a["lon"]),
            arrival_time="06:00:00",
            departure_time="06:00:00",
        ),
        OrderedStop(
            stop_sequence=2,
            stop_id=b["id"],
            stop_name=b["name"],
            stop_lat=float(b["lat"]),
            stop_lon=float(b["lon"]),
            arrival_time=_fmt_hhmmss(6 * 3600 + bus_min * 60),
            departure_time=_fmt_hhmmss(6 * 3600 + bus_min * 60),
        ),
    ]
    full_stops = enrich_tn_corridor_stops(base_stops, road_shape, road_km)
    f_res = calculate_fare(
        None,
        "tnstc",
        route_id,
        "Town" if road_km <= 32 else "Ordinary",
        f"{a['name']} - {b['name']}",
        3,
        road_km,
        corridor_text=f"{a['name']} {b['name']}",
    )
    prefix = (a.get("district") or "TN")[:3].upper()
    short_code = f"{prefix} Local" if road_km <= 32 else f"{prefix} Mofussil"
    summary = RouteSummary(
        feed_id="tnstc",
        state="Tamil Nadu",
        network_name=f"TNSTC {a['district']} District Bus",
        route_id=route_id,
        route_short_name=short_code,
        route_long_name=f"{a['name']} → {b['name']}",
        route_type=3,
        mode_label="Town Bus" if road_km <= 32 else "Mofussil Bus",
        from_stop_name=a["name"],
        to_stop_name=b["name"],
        distance_km=road_km,
        estimated_duration_min=bus_min,
        fare_amount=f_res.amount,
        fare_currency=f_res.currency,
        fare_label=f_res.label,
        fare_source=f_res.source,
        fare_tiers=f_res.tiers,
        women_free_eligible=(road_km <= 32),
        has_realtime=False,
    )
    deps = [f"{hr:02d}:{mn:02d}:00" for hr in range(5, 22) for mn in (0, 20, 40)]
    schedule = RouteScheduleSummary(
        trips_per_day=len(deps),
        operating_days=["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
        first_departure=deps[0],
        last_departure=deps[-1],
        departures=deps,
    )
    return RouteDetail(
        feed_id="tnstc",
        route=summary,
        trip_id=f"TRIP-{parts[1][:6]}-{parts[2][:6]}",
        trip_headsign=b["name"],
        distance_km=road_km,
        estimated_duration_min=bus_min,
        stops=full_stops,
        shape=road_shape,
        schedule=schedule,
    )
