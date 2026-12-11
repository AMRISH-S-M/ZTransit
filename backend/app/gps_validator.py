import asyncio
import math
import time
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional
import httpx

from app.gtfs_store import STATE_COLORS, get_india_bus_feeds
from app.models import LiveVehicle, LiveVehiclesResponse, NetworkStatus, StateLiveCount

IST = timezone(timedelta(hours=5, minutes=30))
MAX_AGE_SECONDS = 300  # 5-minute strict freshness threshold
MAX_FUTURE_SKEW_SECONDS = 60
CACHE_TTL_SECONDS = 25

_cache: dict = {"all_ts": 0.0, "all_resp": None, "status_ts": 0.0, "status_resp": None}


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def _is_valid_coord(lat: float | None, lon: float | None) -> bool:
    if lat is None or lon is None:
        return False
    if lat == 0.0 and lon == 0.0:
        return False
    return -90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0


def fetch_network_status(network_id: str = "mtc") -> NetworkStatus:
    feeds = get_india_bus_feeds()
    meta = next((f for f in feeds if f["feed_id"] == network_id), None)
    if not meta:
        return NetworkStatus(network=network_id, static_available=False, realtime_available=False, feed_ok=False)
    if not meta["has_realtime"] or not meta["status_url"]:
        return NetworkStatus(network=network_id, static_available=True, realtime_available=False, feed_ok=False)

    now = time.time()
    if network_id == "mtc" and _cache["status_resp"] and (now - _cache["status_ts"] < CACHE_TTL_SECONDS):
        return _cache["status_resp"]

    try:
        with httpx.Client(timeout=8.0) as client:
            r = client.get(meta["status_url"])
            r.raise_for_status()
            data = r.json()
        status = NetworkStatus(
            network=network_id,
            static_available=True,
            realtime_available=True,
            feed_ok=bool(data.get("ok", False)),
            vehicles_reported=int(data.get("vehicles", 0)),
            newest_fix_age_s=data.get("newest_fix_age_s"),
            static_feed_version=data.get("static_feed_version"),
        )
        if network_id == "mtc":
            _cache["status_ts"] = now
            _cache["status_resp"] = status
        return status
    except Exception:
        return NetworkStatus(network=network_id, static_available=True, realtime_available=True, feed_ok=False)


async def _fetch_feed_vehicles(client: httpx.AsyncClient, feed: dict, server_now: int) -> tuple[StateLiveCount, List[LiveVehicle], int]:
    fid = feed["feed_id"]
    state = feed["state"]
    color = STATE_COLORS.get(state, "#2563eb")
    url = feed["vehicle_positions_url"]

    payload = None
    for attempt in range(2):
        try:
            resp = await client.get(url)
            resp.raise_for_status()
            payload = resp.json()
            break
        except Exception:
            if attempt == 0:
                await asyncio.sleep(0.4)
            continue

    if payload is None:
        return (
            StateLiveCount(
                state=state,
                feed_id=fid,
                network_name=feed["name"],
                color=color,
                verified_count=0,
                total_received=0,
                rejected_stale=0,
                feed_ok=False,
            ),
            [],
            0,
        )

    entities = payload.get("entity") or []
    total_received = len(entities)
    rejected_stale = 0
    rejected_invalid = 0
    deduped: Dict[str, LiveVehicle] = {}

    for ent in entities:
        veh = ent.get("vehicle") or {}
        pos = veh.get("position") or {}
        v_desc = veh.get("vehicle") or {}
        trip = veh.get("trip") or {}

        vid = str(v_desc.get("id") or v_desc.get("label") or ent.get("id") or "").strip()
        ts_raw = veh.get("timestamp")
        lat = pos.get("latitude")
        lon = pos.get("longitude")

        if not vid or ts_raw is None or not _is_valid_coord(lat, lon):
            rejected_invalid += 1
            continue

        try:
            gps_ts = int(ts_raw)
        except (TypeError, ValueError):
            rejected_invalid += 1
            continue

        age = server_now - gps_ts
        if age < -MAX_FUTURE_SKEW_SECONDS or age > MAX_AGE_SECONDS:
            rejected_stale += 1
            continue

        if vid in deduped and deduped[vid].gps_timestamp >= gps_ts:
            continue

        dt_ist = datetime.fromtimestamp(gps_ts, tz=IST)
        deduped[vid] = LiveVehicle(
            feed_id=fid,
            state=state,
            state_color=color,
            network_name=feed["name"],
            vehicle_id=vid,
            route_id=trip.get("route_id") or None,
            trip_id=trip.get("trip_id") or None,
            lat=float(lat),
            lon=float(lon),
            bearing=float(pos["bearing"]) if pos.get("bearing") is not None else None,
            speed=float(pos["speed"]) if pos.get("speed") is not None else None,
            gps_timestamp=gps_ts,
            updated_at_iso=dt_ist.strftime("%H:%M:%S"),
            status="LIVE_VERIFIED",
        )

    vehicles = list(deduped.values())
    summary = StateLiveCount(
        state=state,
        feed_id=fid,
        network_name=feed["name"],
        color=color,
        verified_count=len(vehicles),
        total_received=total_received,
        rejected_stale=rejected_stale,
        feed_ok=True,
    )
    return summary, vehicles, rejected_invalid


async def fetch_all_india_live_vehicles(
    state_filter: Optional[str] = None,
    feed_filter: Optional[str] = None,
    lat: Optional[float] = None,
    lon: Optional[float] = None,
    radius_km: float = 50.0,
    q: Optional[str] = None,
) -> LiveVehiclesResponse:
    now = time.time()
    # Reuse cached unfiltered snapshot when doing nearby / search / state queries within TTL
    base_resp: Optional[LiveVehiclesResponse] = None
    if not feed_filter and _cache["all_resp"] and (now - _cache["all_ts"] < CACHE_TTL_SECONDS):
        cached_full: LiveVehiclesResponse = _cache["all_resp"]
        if not state_filter or state_filter == "All India":
            base_resp = cached_full
        else:
            st_low = state_filter.lower()
            st_breakdown = [b for b in cached_full.state_breakdown if b.state.lower() == st_low]
            st_vehicles = [v for v in cached_full.vehicles if v.state.lower() == st_low]
            if st_breakdown:
                base_resp = LiveVehiclesResponse(
                    network=state_filter,
                    feed_status="LIVE_VERIFIED" if st_vehicles else "FEED_UNAVAILABLE",
                    message=(
                        f"Showing {len(st_vehicles):,} verified live buses in {state_filter} (<= 5m old)."
                        if st_vehicles
                        else f"Live tracking unavailable for {state_filter}: no fresh verified GPS fixes."
                    ),
                    total_received=sum(b.total_received for b in st_breakdown),
                    verified_count=len(st_vehicles),
                    rejected_stale=sum(b.rejected_stale for b in st_breakdown),
                    rejected_invalid=0,
                    state_breakdown=st_breakdown,
                    vehicles=st_vehicles,
                )

    if base_resp is None:
        all_feeds = get_india_bus_feeds()
        rt_feeds = [f for f in all_feeds if f["has_realtime"] and f["vehicle_positions_url"]]

        if feed_filter and feed_filter != "all":
            selected_feeds = [f for f in rt_feeds if f["feed_id"] == feed_filter]
            if not selected_feeds:
                return LiveVehiclesResponse(
                    network=feed_filter,
                    feed_status="STATIC_DATA_ONLY",
                    message="Live tracking unavailable (static schedule data only for this network).",
                )
        elif state_filter and state_filter != "All India":
            selected_feeds = [f for f in rt_feeds if f["state"].lower() == state_filter.lower()]
            if not selected_feeds:
                return LiveVehiclesResponse(
                    network=state_filter,
                    feed_status="STATIC_DATA_ONLY",
                    message=f"Live tracking unavailable for {state_filter} (static schedule data only).",
                )
        else:
            selected_feeds = rt_feeds

        server_now = int(time.time())
        limits = httpx.Limits(max_connections=16, max_keepalive_connections=10)
        async with httpx.AsyncClient(timeout=22.0, follow_redirects=True, limits=limits) as client:
            results = await asyncio.gather(*[_fetch_feed_vehicles(client, f, server_now) for f in selected_feeds])

        breakdown: List[StateLiveCount] = []
        all_vehicles: List[LiveVehicle] = []
        total_received = 0
        rejected_stale = 0
        rejected_invalid = 0

        for summary, vehicles, inv in results:
            breakdown.append(summary)
            all_vehicles.extend(vehicles)
            total_received += summary.total_received
            rejected_stale += summary.rejected_stale
            rejected_invalid += inv

        breakdown.sort(key=lambda b: b.verified_count, reverse=True)
        feed_status = "LIVE_VERIFIED" if all_vehicles else "FEED_UNAVAILABLE"
        label = feed_filter or state_filter or "All India"
        msg = (
            f"Showing {len(all_vehicles):,} verified live buses across {sum(1 for b in breakdown if b.verified_count > 0)} active networks (<= 5m old)."
            if all_vehicles
            else f"Live tracking unavailable for {label}: no fresh verified GPS fixes."
        )

        base_resp = LiveVehiclesResponse(
            network=label,
            feed_status=feed_status,
            message=msg,
            total_received=total_received,
            verified_count=len(all_vehicles),
            rejected_stale=rejected_stale,
            rejected_invalid=rejected_invalid,
            state_breakdown=breakdown,
            vehicles=all_vehicles,
        )
        if (not state_filter or state_filter == "All India") and not feed_filter:
            _cache["all_ts"] = now
            _cache["all_resp"] = base_resp

    # Apply optional spatial (nearby buses) and/or specific bus/route filter without mutating cache
    filtered = list(base_resp.vehicles)
    q_clean = (q or "").strip().lower()
    if q_clean:
        filtered = [
            v
            for v in filtered
            if q_clean in v.vehicle_id.lower()
            or (v.route_id and q_clean in v.route_id.lower())
            or q_clean in v.network_name.lower()
            or q_clean in v.state.lower()
        ]

    if lat is not None and lon is not None:
        nearby: List[LiveVehicle] = []
        for v in filtered:
            d = _haversine_km(lat, lon, v.lat, v.lon)
            if d <= radius_km:
                nearby.append(v.model_copy(update={"distance_km": round(d, 2)}))
        nearby.sort(key=lambda v: v.distance_km if v.distance_km is not None else 9999.0)
        filtered = nearby

    if lat is not None and lon is not None:
        if filtered:
            msg = f"Showing {len(filtered):,} verified nearby buses within {int(radius_km)} km (sorted closest first)."
            status = "LIVE_VERIFIED"
        else:
            msg = f"Live tracking unavailable nearby: 0 verified GPS buses within {int(radius_km)} km (this city/district may have static schedules only)."
            status = "FEED_UNAVAILABLE" if base_resp.verified_count == 0 else "STATIC_DATA_ONLY"
    elif q_clean:
        if filtered:
            msg = f"Found {len(filtered):,} verified live bus match(es) for \"{q.strip()}\"."
            status = "LIVE_VERIFIED"
        else:
            msg = f"Live tracking unavailable: no active verified GPS bus found matching \"{q.strip()}\"."
            status = "FEED_UNAVAILABLE"
    else:
        return base_resp

    return LiveVehiclesResponse(
        network=base_resp.network,
        feed_status=status,
        message=msg,
        total_received=base_resp.total_received,
        verified_count=len(filtered),
        rejected_stale=base_resp.rejected_stale,
        rejected_invalid=base_resp.rejected_invalid,
        state_breakdown=base_resp.state_breakdown,
        vehicles=filtered,
    )
