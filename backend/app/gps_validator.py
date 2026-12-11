import time
from datetime import datetime, timezone, timedelta
import httpx
from app.models import LiveVehicle, LiveVehiclesResponse, NetworkStatus

IST = timezone(timedelta(hours=5, minutes=30))
MAX_AGE_SECONDS = 300  # 5-minute strict freshness threshold
MAX_FUTURE_SKEW_SECONDS = 60
CACHE_TTL_SECONDS = 10

MTC_VEHICLE_POSITIONS_URL = "https://maps.reclaim.city/mapsv2/rt/vehicle_positions.json"
MTC_STATUS_URL = "https://maps.reclaim.city/mapsv2/rt/status.json"

_cache: dict = {"ts": 0.0, "vehicles_resp": None, "status_resp": None}


def _is_valid_coord(lat: float | None, lon: float | None) -> bool:
    if lat is None or lon is None:
        return False
    if lat == 0.0 and lon == 0.0:
        return False
    return -90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0


def fetch_network_status(network_id: str = "mtc") -> NetworkStatus:
    if network_id != "mtc":
        return NetworkStatus(
            network=network_id,
            static_available=False,
            realtime_available=False,
            feed_ok=False,
        )

    now = time.time()
    if _cache["status_resp"] and (now - _cache["ts"] < CACHE_TTL_SECONDS):
        return _cache["status_resp"]

    try:
        with httpx.Client(timeout=10.0) as client:
            r = client.get(MTC_STATUS_URL)
            r.raise_for_status()
            data = r.json()
        status = NetworkStatus(
            network="mtc",
            static_available=True,
            realtime_available=True,
            feed_ok=bool(data.get("ok", False)),
            vehicles_reported=int(data.get("vehicles", 0)),
            newest_fix_age_s=data.get("newest_fix_age_s"),
            static_feed_version=data.get("static_feed_version"),
        )
        _cache["status_resp"] = status
        return status
    except Exception:
        return NetworkStatus(
            network="mtc",
            static_available=True,
            realtime_available=True,
            feed_ok=False,
        )


def fetch_verified_live_vehicles(network: str = "mtc") -> LiveVehiclesResponse:
    if network != "mtc":
        return LiveVehiclesResponse(
            network=network,
            feed_status="STATIC_DATA_ONLY",
            message="Live tracking unavailable (static data only for this network).",
        )

    now = time.time()
    if _cache["vehicles_resp"] and (now - _cache["ts"] < CACHE_TTL_SECONDS):
        return _cache["vehicles_resp"]

    try:
        with httpx.Client(timeout=12.0) as client:
            resp = client.get(MTC_VEHICLE_POSITIONS_URL)
            resp.raise_for_status()
            payload = resp.json()
    except Exception as exc:
        return LiveVehiclesResponse(
            network=network,
            feed_status="FEED_UNAVAILABLE",
            message=f"Live tracking unavailable: upstream feed unreachable ({exc}).",
        )

    entities = payload.get("entity") or []
    total_received = len(entities)
    rejected_stale = 0
    rejected_invalid = 0
    deduped: dict[str, LiveVehicle] = {}

    server_now = int(time.time())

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

        # Deduplicate by vehicle_id, keeping newest timestamp
        if vid in deduped and deduped[vid].gps_timestamp >= gps_ts:
            continue

        dt_ist = datetime.fromtimestamp(gps_ts, tz=IST)
        deduped[vid] = LiveVehicle(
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
    feed_status = "LIVE_VERIFIED" if vehicles else "FEED_UNAVAILABLE"
    msg = (
        f"Showing {len(vehicles)} verified live buses (<= {MAX_AGE_SECONDS // 60}m old)."
        if vehicles
        else "Live tracking unavailable: no fresh verified GPS fixes."
    )

    result = LiveVehiclesResponse(
        network=network,
        feed_status=feed_status,
        message=msg,
        total_received=total_received,
        verified_count=len(vehicles),
        rejected_stale=rejected_stale,
        rejected_invalid=rejected_invalid,
        vehicles=vehicles,
    )
    _cache["ts"] = now
    _cache["vehicles_resp"] = result
    return result
