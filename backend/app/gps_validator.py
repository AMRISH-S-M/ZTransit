import asyncio
import time
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional
import httpx

from app.gtfs_store import STATE_COLORS, get_india_bus_feeds
from app.models import LiveVehicle, LiveVehiclesResponse, NetworkStatus, StateLiveCount

IST = timezone(timedelta(hours=5, minutes=30))
MAX_AGE_SECONDS = 300  # 5-minute strict freshness threshold
MAX_FUTURE_SKEW_SECONDS = 60
CACHE_TTL_SECONDS = 12

_cache: dict = {"all_ts": 0.0, "all_resp": None, "status_ts": 0.0, "status_resp": None}


def _is_valid_coord(lat: float | None, lon: float | None) -> bool:
    if lat is None or lon is None:
        return False
    if lat == 0.0 and lon == 0.0:
        return False
    # India + surrounding reasonable bounds check as well as valid WGS84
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

    try:
        resp = await client.get(url)
        resp.raise_for_status()
        payload = resp.json()
    except Exception:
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

        vid = str(v_desc.get("id") or ent.get("id") or "").strip()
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


async def fetch_all_india_live_vehicles(state_filter: Optional[str] = None, feed_filter: Optional[str] = None) -> LiveVehiclesResponse:
    now = time.time()
    if _cache["all_resp"] and (now - _cache["all_ts"] < CACHE_TTL_SECONDS) and not state_filter and not feed_filter:
        return _cache["all_resp"]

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
    async with httpx.AsyncClient(timeout=7.5) as client:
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

    resp = LiveVehiclesResponse(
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
    if not state_filter and not feed_filter:
        _cache["all_ts"] = now
        _cache["all_resp"] = resp
    return resp
