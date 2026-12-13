"""Multi-round Pareto-optimal RAPTOR router (up to 5 transfers / 6 legs) for GTFS SQLite feeds."""

import math
import sqlite3
import threading
from collections import OrderedDict
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

from app.fare_engine import calculate_fare
from app.gtfs_store import get_db_path
from app.models import JourneyLeg, JourneyOption, OrderedStop

MAX_GRAPHS = 5
_graph_lock = threading.Lock()
_feed_graphs: "OrderedDict[str, FeedGraph]" = OrderedDict()

ROUTE_TYPE_LABELS: Dict[int, str] = {
    0: "Tram / Light Rail",
    1: "Metro Rail",
    2: "Suburban Rail",
    3: "Bus",
    4: "Ferry",
    5: "Cable Tram",
    7: "Funicular",
}


def route_type_to_mode(route_type: Optional[int]) -> str:
    return ROUTE_TYPE_LABELS.get(route_type if route_type is not None else 3, "Bus")


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def _parse_time_min(t: Optional[str]) -> Optional[int]:
    if not t:
        return None
    parts = t.strip().split(":")
    if len(parts) < 2:
        return None
    try:
        return int(parts[0]) * 60 + int(parts[1])
    except ValueError:
        return None


def _duration_min(dep: Optional[str], arr: Optional[str], dist_km: float) -> int:
    dm = _parse_time_min(dep)
    am = _parse_time_min(arr)
    if dm is not None and am is not None:
        diff = am - dm
        if 1 <= diff <= 2880:
            return diff
    avg_kmh = 46.0 if dist_km >= 40 else 22.0
    return max(5, int(round((dist_km / avg_kmh) * 60))) if dist_km > 0 else 15


def lookup_official_fare(
    conn: Optional[sqlite3.Connection],
    route_id: str,
    feed_id: str = "mtc",
    route_short: str = "",
    route_long: str = "",
    route_type: int = 3,
    distance_km: Optional[float] = None,
    corridor_text: str = "",
) -> Tuple[Optional[float], Optional[str], str]:
    """Query GTFS fare_attributes or official Govt./RTC tariff calculation."""
    res = calculate_fare(
        conn=conn,
        feed_id=feed_id,
        route_id=route_id,
        route_short=route_short,
        route_long=route_long,
        route_type=route_type,
        distance_km=distance_km,
        corridor_text=corridor_text,
    )
    return res.amount, res.currency, res.label


@dataclass
class Pattern:
    route_id: str
    route_short: str
    route_long: str
    route_type: int
    direction_id: int
    trip_id: str
    shape_id: str
    stops: List[str]
    stop_pos: Dict[str, int]


class FeedGraph:
    def __init__(self, feed_id: str, db_path: str):
        self.feed_id = feed_id
        self.stops: Dict[str, Tuple[str, float, float]] = {}
        self.patterns: List[Pattern] = []
        self.stop_to_patterns: Dict[str, List[Tuple[int, int]]] = {}
        self.spatial_cells: Dict[Tuple[int, int], List[str]] = {}
        self._build(db_path)

    def _build(self, db_path: str) -> None:
        conn = sqlite3.connect(db_path)
        try:
            for sid, sname, slat, slon in conn.execute(
                "SELECT stop_id, stop_name, stop_lat, stop_lon FROM stops"
            ):
                self.stops[sid] = (sname, float(slat), float(slon))
                cell = (int(round(float(slat) * 50)), int(round(float(slon) * 50)))
                self.spatial_cells.setdefault(cell, []).append(sid)

            route_meta: Dict[str, Tuple[str, str, int]] = {}
            for rid, rshort, rlong, rtype in conn.execute(
                "SELECT route_id, route_short_name, route_long_name, COALESCE(route_type, 3) FROM routes"
            ):
                route_meta[rid] = (rshort or rid, rlong or "", int(rtype))

            rep_rows = conn.execute(
                """
                SELECT t.route_id, COALESCE(t.direction_id, 0) AS dir_id, t.trip_id, COALESCE(t.shape_id, ''), MAX(sc.cnt)
                FROM trips t
                JOIN (
                    SELECT trip_id, COUNT(*) AS cnt FROM stop_times GROUP BY trip_id
                ) sc ON sc.trip_id = t.trip_id
                GROUP BY t.route_id, COALESCE(t.direction_id, 0)
                """
            ).fetchall()

            trip_map: Dict[str, int] = {}
            for rid, did, tid, shid, _ in rep_rows:
                rm = route_meta.get(rid, (rid, "", 3))
                pat_idx = len(self.patterns)
                self.patterns.append(
                    Pattern(
                        route_id=rid,
                        route_short=rm[0],
                        route_long=rm[1],
                        route_type=rm[2],
                        direction_id=int(did),
                        trip_id=tid,
                        shape_id=shid,
                        stops=[],
                        stop_pos={},
                    )
                )
                trip_map[tid] = pat_idx

            if trip_map:
                # Query ordered stop_times only for representative pattern trips
                chunk = 500
                tids = list(trip_map.keys())
                for i in range(0, len(tids), chunk):
                    sub = tids[i : i + chunk]
                    ph = ",".join("?" for _ in sub)
                    for tid, sid in conn.execute(
                        f"""
                        SELECT trip_id, stop_id
                        FROM stop_times
                        WHERE trip_id IN ({ph})
                        ORDER BY trip_id, stop_sequence
                        """,
                        sub,
                    ):
                        pat_idx = trip_map[tid]
                        pat = self.patterns[pat_idx]
                        if sid not in pat.stop_pos and sid in self.stops:
                            pos = len(pat.stops)
                            pat.stops.append(sid)
                            pat.stop_pos[sid] = pos
                            self.stop_to_patterns.setdefault(sid, []).append((pat_idx, pos))
        finally:
            conn.close()

    def nearby_walk_stops(self, stop_id: str, max_km: float = 0.45, limit: int = 5) -> List[Tuple[str, float]]:
        info = self.stops.get(stop_id)
        if not info:
            return []
        _, lat, lon = info
        cx, cy = int(round(lat * 50)), int(round(lon * 50))
        cands: List[Tuple[float, str]] = []
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for nb in self.spatial_cells.get((cx + dx, cy + dy), ()):
                    if nb == stop_id:
                        continue
                    nb_info = self.stops[nb]
                    d = _haversine_km(lat, lon, nb_info[1], nb_info[2])
                    if d <= max_km:
                        cands.append((d, nb))
        cands.sort(key=lambda x: x[0])
        return [(nb, d) for d, nb in cands[:limit]]


def get_feed_graph(feed_id: str) -> FeedGraph:
    with _graph_lock:
        if feed_id in _feed_graphs:
            _feed_graphs.move_to_end(feed_id)
            return _feed_graphs[feed_id]

    db_path = str(get_db_path(feed_id))
    graph = FeedGraph(feed_id, db_path)
    with _graph_lock:
        _feed_graphs[feed_id] = graph
        _feed_graphs.move_to_end(feed_id)
        while len(_feed_graphs) > MAX_GRAPHS:
            _feed_graphs.popitem(last=False)
    return graph


def _reconstruct_legs(
    backptr: Dict[Tuple[int, str], Tuple[Optional[int], str, str]],
    target_round: int,
    target_stop: str,
) -> Optional[List[Tuple[int, str, str]]]:
    """Return list of (pat_idx, board_stop, alight_stop) ordered source->dest."""
    raw: List[Tuple[int, str, str]] = []
    cur_r, cur_s = target_round, target_stop
    seen_stops = {cur_s}
    while cur_r > 0:
        step = backptr.get((cur_r, cur_s))
        if not step:
            return None
        pat_idx, board_stop, walk_from = step
        if pat_idx is not None:
            raw.append((pat_idx, board_stop, cur_s))
            if board_stop in seen_stops and board_stop != cur_s:
                return None
            seen_stops.add(board_stop)
            cur_s = board_stop
            cur_r -= 1
        else:
            # Footpath transfer within same round
            if walk_from in seen_stops:
                return None
            seen_stops.add(walk_from)
            cur_s = walk_from
    raw.reverse()
    return raw if raw else None


def _build_leg_payload(
    conn: sqlite3.Connection,
    graph: FeedGraph,
    feed_id: str,
    meta: dict,
    pat: Pattern,
    board_id: str,
    alight_id: str,
    min_dep_min: Optional[int],
) -> Optional[Tuple[JourneyLeg, Optional[int]]]:
    b_pos = pat.stop_pos.get(board_id)
    a_pos = pat.stop_pos.get(alight_id)
    if b_pos is None or a_pos is None or a_pos <= b_pos:
        return None

    # Slice canonical pattern stop IDs for ordered upcoming stops display
    leg_stop_ids = pat.stops[b_pos : a_pos + 1]

    # Query actual schedule times along this route between board_id and alight_id
    after_str = ""
    if min_dep_min is not None:
        h, m = divmod(min_dep_min, 60)
        after_str = f"{h:02d}:{m:02d}:00"

    trip_row = None
    if after_str:
        trip_row = conn.execute(
            """
            SELECT t.trip_id, t.shape_id, st1.departure_time, st2.arrival_time,
                   (st2.stop_sequence - st1.stop_sequence) AS hop_cnt
            FROM stop_times st1
            JOIN stop_times st2 ON st1.trip_id = st2.trip_id
            JOIN trips t ON t.trip_id = st1.trip_id
            WHERE t.route_id = ? AND st1.stop_id = ? AND st2.stop_id = ?
              AND st2.stop_sequence > st1.stop_sequence
              AND st1.departure_time >= ?
            ORDER BY st1.departure_time
            LIMIT 1
            """,
            (pat.route_id, board_id, alight_id, after_str),
        ).fetchone()
    if trip_row is None:
        trip_row = conn.execute(
            """
            SELECT t.trip_id, t.shape_id, st1.departure_time, st2.arrival_time,
                   (st2.stop_sequence - st1.stop_sequence) AS hop_cnt
            FROM stop_times st1
            JOIN stop_times st2 ON st1.trip_id = st2.trip_id
            JOIN trips t ON t.trip_id = st1.trip_id
            WHERE t.route_id = ? AND st1.stop_id = ? AND st2.stop_id = ?
              AND st2.stop_sequence > st1.stop_sequence
            ORDER BY st1.departure_time
            LIMIT 1
            """,
            (pat.route_id, board_id, alight_id),
        ).fetchone()

    used_tid = trip_row[0] if trip_row else pat.trip_id
    used_shape_id = (trip_row[1] if trip_row and trip_row[1] else pat.shape_id) or ""
    dep_time = trip_row[2] if trip_row and trip_row[2] else ""
    arr_time = trip_row[3] if trip_row and trip_row[3] else ""

    # Fetch ordered stops with timestamps for this leg (upcoming stops support)
    st_rows = conn.execute(
        """
        SELECT st.stop_sequence, s.stop_id, s.stop_name, s.stop_lat, s.stop_lon, st.arrival_time, st.departure_time
        FROM stop_times st
        JOIN stops s ON s.stop_id = st.stop_id
        WHERE st.trip_id = ?
        ORDER BY st.stop_sequence
        """,
        (used_tid,),
    ).fetchall()

    leg_stops: List[OrderedStop] = []
    capturing = False
    for seq, sid, sname, slat, slon, at, dt in st_rows:
        if sid == board_id:
            capturing = True
        if capturing:
            leg_stops.append(
                OrderedStop(
                    stop_sequence=len(leg_stops) + 1,
                    stop_id=sid,
                    stop_name=sname,
                    stop_lat=slat,
                    stop_lon=slon,
                    arrival_time=at,
                    departure_time=dt,
                )
            )
            if sid == alight_id:
                break

    if len(leg_stops) < 2:
        leg_stops = [
            OrderedStop(
                stop_sequence=i + 1,
                stop_id=sid,
                stop_name=graph.stops[sid][0],
                stop_lat=graph.stops[sid][1],
                stop_lon=graph.stops[sid][2],
            )
            for i, sid in enumerate(leg_stop_ids)
        ]

    shape_pts: List[List[float]] = []
    if used_shape_id:
        s_rows = conn.execute(
            "SELECT shape_pt_lon, shape_pt_lat FROM shapes WHERE shape_id = ? ORDER BY shape_pt_sequence",
            (used_shape_id,),
        ).fetchall()
        if s_rows:
            shape_pts = [[sr[0], sr[1]] for sr in s_rows]
    if len(shape_pts) < 2:
        shape_pts = [[s.stop_lon, s.stop_lat] for s in leg_stops]

    # Measure road/stop distance across leg stops accurately
    dist_km = 0.0
    for i in range(len(leg_stops) - 1):
        dist_km += _haversine_km(
            leg_stops[i].stop_lat, leg_stops[i].stop_lon, leg_stops[i + 1].stop_lat, leg_stops[i + 1].stop_lon
        )
    if len(leg_stops) <= 2:
        dist_km *= 1.22
    dist_km = round(dist_km, 1)

    dur = _duration_min(dep_time, arr_time, dist_km)
    fare_res = calculate_fare(
        conn=conn,
        feed_id=feed_id,
        route_id=pat.route_id,
        route_short=pat.route_short,
        route_long=pat.route_long,
        route_type=pat.route_type,
        distance_km=dist_km,
        corridor_text=f"{leg_stops[0].stop_name} {leg_stops[-1].stop_name}",
    )
    mode_lbl = route_type_to_mode(pat.route_type)

    arr_min = _parse_time_min(arr_time)
    leg = JourneyLeg(
        feed_id=feed_id,
        network_name=meta.get("name"),
        state=meta.get("state"),
        route_id=pat.route_id,
        route_short_name=pat.route_short,
        route_long_name=pat.route_long or f"{leg_stops[0].stop_name} → {leg_stops[-1].stop_name}",
        route_type=pat.route_type,
        mode_label=mode_lbl,
        from_stop_id=board_id,
        from_stop_name=leg_stops[0].stop_name,
        to_stop_id=alight_id,
        to_stop_name=leg_stops[-1].stop_name,
        departure_time=dep_time,
        arrival_time=arr_time,
        stops_count=max(1, len(leg_stops) - 1),
        distance_km=dist_km,
        estimated_duration_min=dur,
        fare_amount=fare_res.amount,
        fare_currency=fare_res.currency,
        fare_label=fare_res.label,
        fare_source=fare_res.source,
        fare_tiers=fare_res.tiers,
        women_free_eligible=fare_res.women_free_eligible,
        has_realtime=bool(meta.get("has_realtime")),
        stops=leg_stops,
        shape=shape_pts,
    )
    return leg, arr_min


def find_raptor_options(
    conn: sqlite3.Connection,
    feed_id: str,
    meta: dict,
    from_stop_ids: List[str],
    to_stop_ids: List[str],
    direct_km: float,
    max_transfers: int = 5,
    limit: int = 12,
    origin_coords: Optional[Tuple[float, float]] = None,
    target_coords: Optional[Tuple[float, float]] = None,
) -> List[JourneyOption]:
    """Run multi-round RAPTOR up to max_transfers (max 5 bus changes = 6 legs)."""
    graph = get_feed_graph(feed_id)
    valid_from = [sid for sid in from_stop_ids if sid in graph.stops]
    valid_to = set(sid for sid in to_stop_ids if sid in graph.stops)
    if not valid_from or not valid_to:
        return []

    max_rounds = max(1, min(6, max_transfers + 1))
    od_direct = (
        _haversine_km(origin_coords[0], origin_coords[1], target_coords[0], target_coords[1])
        if (origin_coords and target_coords)
        else direct_km
    )
    max_allowed_km = max(od_direct * 1.26 + 15.0, 32.0) if od_direct > 25.0 else max(od_direct * 1.48 + 6.0, 14.0)

    def _within_corridor(lat: float, lon: float) -> bool:
        if origin_coords is None or target_coords is None or od_direct <= 25.0:
            return True
        d_oc = _haversine_km(origin_coords[0], origin_coords[1], lat, lon)
        d_cd = _haversine_km(lat, lon, target_coords[0], target_coords[1])
        # Reject intermediate hubs going >10km backwards from origin or >24% off the direct corridor
        if d_cd > od_direct + 10.0:
            return False
        return (d_oc + d_cd) <= (od_direct * 1.24 + 14.0)

    def _endpoint_penalty(b_sid: str, a_sid: str) -> float:
        pen = 0.0
        if target_coords is not None and a_sid in graph.stops:
            _, al, ao = graph.stops[a_sid]
            td = _haversine_km(target_coords[0], target_coords[1], al, ao)
            pen += 0.0 if td < 5.0 else td * 3.5
            if origin_coords is not None and od_direct > 25.0:
                od_a = _haversine_km(origin_coords[0], origin_coords[1], al, ao)
                if od_a > od_direct + 6.0:
                    pen += (od_a - od_direct) * 14.0
        if origin_coords is not None and b_sid in graph.stops:
            _, bl, bo = graph.stops[b_sid]
            od = _haversine_km(origin_coords[0], origin_coords[1], bl, bo)
            pen += 0.0 if od < 5.0 else od * 1.8
            if target_coords is not None and od_direct > 25.0:
                bd_d = _haversine_km(bl, bo, target_coords[0], target_coords[1])
                if bd_d > od_direct + 6.0:
                    pen += (bd_d - od_direct) * 18.0
        return pen

    # Distance/stop label per stop across rounds: best[round][stop_id] = (cum_km, cum_stops)
    best_at_round: List[Dict[str, Tuple[float, int]]] = [{} for _ in range(max_rounds + 1)]
    best_overall: Dict[str, Tuple[int, float]] = {}
    backptr: Dict[Tuple[int, str], Tuple[Optional[int], str, str]] = {}

    marked: set[str] = set()
    for sid in valid_from:
        if sid in valid_to:
            continue
        best_at_round[0][sid] = (0.0, 0)
        best_overall[sid] = (0, 0.0)
        marked.add(sid)

    # Collect target hits at each round: [(round_idx, score, target_stop_id)]
    round_hits: Dict[int, List[Tuple[float, str]]] = {}

    # Also capture top multiple direct options in round 1 separately so all distinct direct buses appear
    direct_candidates: List[Tuple[float, int, str, str]] = []

    for r_idx in range(1, max_rounds + 1):
        # Gather unique routes/patterns reachable from marked stops, tracking earliest boarding stop
        queued_patterns: Dict[int, int] = {}
        for m_sid in marked:
            for pat_idx, pos in graph.stop_to_patterns.get(m_sid, ()):
                if pat_idx not in queued_patterns or pos < queued_patterns[pat_idx]:
                    queued_patterns[pat_idx] = pos

        next_marked: set[str] = set()
        for pat_idx, start_pos in queued_patterns.items():
            pat = graph.patterns[pat_idx]
            board_stop: Optional[str] = None
            board_km = float("inf")
            board_stops = 0

            for pos in range(start_pos, len(pat.stops)):
                cur_sid = pat.stops[pos]

                # Update arrival if currently aboard this pattern
                if board_stop is not None:
                    b_info = graph.stops[board_stop]
                    c_info = graph.stops[cur_sid]
                    leg_km = _haversine_km(b_info[1], b_info[2], c_info[1], c_info[2])
                    new_km = board_km + leg_km
                    new_stops = board_stops + (pos - pat.stop_pos[board_stop])

                    if new_km <= max_allowed_km:
                        if r_idx == 1 and cur_sid in valid_to:
                            direct_candidates.append((new_km, pat_idx, board_stop, cur_sid))

                        if cur_sid in valid_to:
                            # Record candidate transfers arriving at destination across rounds 2..max_rounds even if a direct route reached it in round 1
                            if r_idx >= 2:
                                prev_r = best_at_round[r_idx].get(cur_sid)
                                if prev_r is None or new_km + 0.25 < prev_r[0]:
                                    best_at_round[r_idx][cur_sid] = (new_km, new_stops)
                                    backptr[(r_idx, cur_sid)] = (pat_idx, board_stop, "")
                                    round_hits.setdefault(r_idx, []).append((new_km, cur_sid))
                            else:
                                prev_best = best_overall.get(cur_sid)
                                if prev_best is None or r_idx < prev_best[0] or (r_idx == prev_best[0] and new_km + 0.25 < prev_best[1]):
                                    best_at_round[r_idx][cur_sid] = (new_km, new_stops)
                                    best_overall[cur_sid] = (r_idx, new_km)
                                    backptr[(r_idx, cur_sid)] = (pat_idx, board_stop, "")
                        else:
                            if not _within_corridor(c_info[1], c_info[2]):
                                pass
                            else:
                                prev_best = best_overall.get(cur_sid)
                                if prev_best is None or r_idx < prev_best[0] or (r_idx == prev_best[0] and new_km + 0.25 < prev_best[1]):
                                    best_at_round[r_idx][cur_sid] = (new_km, new_stops)
                                    best_overall[cur_sid] = (r_idx, new_km)
                                    backptr[(r_idx, cur_sid)] = (pat_idx, board_stop, "")
                                    next_marked.add(cur_sid)

                # Can we board/re-board at an earlier-reached label from round r_idx - 1?
                prev_lbl = best_at_round[r_idx - 1].get(cur_sid)
                if prev_lbl is not None:
                    cand_km, cand_stops = prev_lbl
                    if board_stop is None or cand_km < board_km:
                        board_stop = cur_sid
                        board_km = cand_km
                        board_stops = cand_stops

        # Footpath walking transfers within round r_idx
        if r_idx < max_rounds:
            walk_adds: List[Tuple[str, float, int, str]] = []
            for m_sid in list(next_marked):
                m_km, m_stops = best_at_round[r_idx][m_sid]
                for nb_sid, walk_km in graph.nearby_walk_stops(m_sid, max_km=0.45, limit=4):
                    if nb_sid in valid_to:
                        continue
                    tot_km = m_km + walk_km
                    prev_nb = best_overall.get(nb_sid)
                    if prev_nb is None or tot_km + 0.15 < prev_nb[1]:
                        walk_adds.append((nb_sid, tot_km, m_stops + 1, m_sid))
            for nb_sid, tot_km, tot_stops, src_sid in walk_adds:
                best_at_round[r_idx][nb_sid] = (tot_km, tot_stops)
                best_overall[nb_sid] = (r_idx, tot_km)
                backptr[(r_idx, nb_sid)] = (None, "", src_sid)
                next_marked.add(nb_sid)

        if not next_marked:
            break
        marked = next_marked

    options: List[JourneyOption] = []
    seen_route_sigs: set[tuple] = set()

    # 1. Materialize top direct (0 bus changes) routes cleanly, preferring exact origin/destination terminals
    direct_candidates.sort(key=lambda x: (_endpoint_penalty(x[2], x[3]), x[0]))
    for _, pat_idx, b_sid, a_sid in direct_candidates:
        pat = graph.patterns[pat_idx]
        sig = (pat.route_short, b_sid, a_sid)
        if sig in seen_route_sigs:
            continue
        built = _build_leg_payload(conn, graph, feed_id, meta, pat, b_sid, a_sid, None)
        if not built:
            continue
        seen_route_sigs.add(sig)
        leg, _ = built
        options.append(
            JourneyOption(
                type="direct",
                transfers_count=0,
                transport_modes=[leg.mode_label],
                fare_amount=leg.fare_amount,
                fare_currency=leg.fare_currency,
                fare_label=leg.fare_label or "Fare calculated per Govt. tariff",
                fare_source=leg.fare_source,
                fare_tiers=leg.fare_tiers,
                women_free_eligible=leg.women_free_eligible,
                has_live_tracking=leg.has_realtime,
                total_stops=leg.stops_count,
                total_distance_km=leg.distance_km,
                estimated_duration_min=leg.estimated_duration_min,
                summary=f"Direct {leg.mode_label} • No bus change",
                legs=[leg],
            )
        )
        if len(options) >= max(4, limit // 2):
            break

    # 2. Materialize multi-transfer paths from rounds 2..max_rounds (1 to 5 bus changes!)
    for r_idx in sorted(round_hits.keys()):
        if r_idx == 1:
            continue
        hits = sorted(round_hits[r_idx], key=lambda x: x[0])
        added_this_round = 0
        for _, t_sid in hits:
            path_legs = _reconstruct_legs(backptr, r_idx, t_sid)
            if not path_legs or len(path_legs) - 1 > max_transfers:
                continue
            sig = tuple((graph.patterns[p].route_short, b, a) for p, b, a in path_legs)
            if sig in seen_route_sigs:
                continue

            legs: List[JourneyLeg] = []
            prev_arr_min: Optional[int] = None
            valid = True
            for p_idx, b_sid, a_sid in path_legs:
                min_dep = (prev_arr_min + 3) if prev_arr_min is not None else None
                built = _build_leg_payload(conn, graph, feed_id, meta, graph.patterns[p_idx], b_sid, a_sid, min_dep)
                if not built:
                    valid = False
                    break
                leg, arr_m = built
                legs.append(leg)
                prev_arr_min = arr_m

            if not valid or not legs:
                continue

            seen_route_sigs.add(sig)
            transfers = len(legs) - 1
            total_km = round(sum(l.distance_km for l in legs), 1)
            if direct_km > 25 and total_km > max_allowed_km:
                continue

            total_dur = sum(l.estimated_duration_min for l in legs) + transfers * 8
            total_stops = sum(l.stops_count for l in legs)
            modes = list(dict.fromkeys(l.mode_label for l in legs))
            fares = [l.fare_amount for l in legs if l.fare_amount is not None]
            agg_tiers: Dict[str, int] = {}
            for leg in legs:
                if leg.fare_tiers:
                    for tk, tv in leg.fare_tiers.items():
                        agg_tiers[tk] = agg_tiers.get(tk, 0) + tv
            if fares:
                fare_amt = round(sum(fares), 2)
                curr = legs[0].fare_currency or "INR"
                sym = "₹" if curr == "INR" else f"{curr} "
                f_str = f"{int(fare_amt)}" if fare_amt == int(fare_amt) else f"{fare_amt:.2f}"
                src_note = legs[0].fare_source or "Govt. Tariff"
                fare_label = f"{sym}{f_str} total ({len(legs)} buses)"
            else:
                fare_amt = None
                src_note = None
                fare_label = "Fare calculated per Govt. tariff"

            hubs = " → ".join(l.to_stop_name for l in legs[:-1])
            options.append(
                JourneyOption(
                    type="transfer",
                    transfers_count=transfers,
                    transport_modes=modes,
                    fare_amount=fare_amt,
                    fare_currency=legs[0].fare_currency or "INR",
                    fare_label=fare_label,
                    fare_source=src_note,
                    fare_tiers=agg_tiers or None,
                    women_free_eligible=all(l.women_free_eligible for l in legs),
                    has_live_tracking=any(l.has_realtime for l in legs),
                    total_stops=total_stops,
                    total_distance_km=total_km,
                    estimated_duration_min=total_dur,
                    summary=f"{transfers} Bus Change{'s' if transfers > 1 else ''} via {hubs}",
                    legs=legs,
                )
            )
            added_this_round += 1
            if added_this_round >= 2 or len(options) >= limit:
                break
        if len(options) >= limit:
            break

    if not options:
        return []

    # Eliminate unwanted off-corridor/bloated alternatives even when only transfer options exist
    min_opt_km = min(o.total_distance_km for o in options)
    if od_direct > 25.0 or min_opt_km > 25.0:
        cutoff_km = min_opt_km * 1.24 + 14.0
        filtered = [o for o in options if o.total_distance_km <= cutoff_km]
        if filtered:
            options = filtered

    # Rank strictly by less distance, fare amount, and travel time (+ endpoint alignment) & mark #1 Best Option
    min_km_val = max(min(o.total_distance_km for o in options), 1.0)
    min_dur_val = max(min(o.estimated_duration_min for o in options), 1.0)
    fares_list = [o.fare_amount for o in options if o.fare_amount is not None and o.fare_amount > 0]
    min_fare_val = max(min(fares_list), 1.0) if fares_list else 1.0
    avg_fare_val = (sum(fares_list) / len(fares_list)) if fares_list else 100.0

    def _option_rank_key(o: JourneyOption) -> tuple:
        ep = _endpoint_penalty(o.legs[0].from_stop_id, o.legs[-1].to_stop_id) if o.legs else 0.0
        fare_num = o.fare_amount if (o.fare_amount is not None and o.fare_amount > 0) else avg_fare_val
        score = (
            (o.total_distance_km / min_km_val) * 0.36
            + (fare_num / min_fare_val) * 0.34
            + (o.estimated_duration_min / min_dur_val) * 0.30
            + o.transfers_count * 0.04
            + (ep / max(od_direct, 25.0)) * 0.35
        )
        return (round(score, 4), o.total_distance_km, fare_num, o.estimated_duration_min, o.transfers_count)

    options.sort(key=_option_rank_key)
    options[0].is_best = True
    return options[:limit]
