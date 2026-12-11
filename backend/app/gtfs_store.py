import csv
import io
import sqlite3
import time
import zipfile
from pathlib import Path
from typing import Dict, List, Optional
import httpx

CACHE_DIR = Path(__file__).resolve().parents[1] / "gtfs_cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)

FEEDS_JSON_URL = "https://maps.reclaim.city/gtfs/feeds.json"

# State color palette for All-India Live Bus Tracking
STATE_COLORS: Dict[str, str] = {
    "Tamil Nadu": "#2563eb",       # Cobalt Blue
    "Andhra Pradesh": "#059669",   # Emerald
    "Karnataka": "#7c3aed",        # Violet
    "Telangana": "#65a30d",        # Lime Green
    "Maharashtra": "#ea580c",      # Vibrant Orange
    "Odisha": "#0d9488",           # Teal
    "Delhi": "#e11d48",            # Rose Red
    "Haryana": "#4f46e5",          # Indigo
    "Gujarat": "#db2777",          # Pink
    "Chandigarh": "#0891b2",       # Cyan
}

# Approximate map center [lon, lat, zoom] for Indian states
STATE_CENTERS: Dict[str, List[float]] = {
    "All India": [78.9629, 21.5937, 4.4],
    "Tamil Nadu": [78.6569, 11.1271, 6.7],
    "Andhra Pradesh": [79.7400, 15.9129, 6.7],
    "Karnataka": [76.6394, 14.5204, 6.6],
    "Telangana": [79.0193, 17.8495, 7.0],
    "Maharashtra": [75.7139, 19.7515, 6.3],
    "Odisha": [85.0985, 20.9517, 6.8],
    "Delhi": [77.2090, 28.6139, 10.6],
    "Haryana": [76.0856, 29.0588, 7.4],
    "Gujarat": [71.1924, 22.2587, 6.7],
    "Chandigarh": [76.7794, 30.7333, 11.2],
    "Kerala": [76.2711, 10.8505, 7.0],
    "Rajasthan": [74.2179, 26.9124, 6.4],
    "Uttar Pradesh": [80.9462, 26.8467, 6.5],
    "West Bengal": [87.8550, 22.9868, 6.7],
}

_catalogue_cache: dict = {"ts": 0.0, "feeds": []}


def get_india_bus_feeds(force: bool = False) -> List[dict]:
    now = time.time()
    if not force and _catalogue_cache["feeds"] and (now - _catalogue_cache["ts"] < 1800):
        return _catalogue_cache["feeds"]

    with httpx.Client(timeout=20.0) as client:
        resp = client.get(FEEDS_JSON_URL)
        resp.raise_for_status()
        raw_feeds = resp.json().get("feeds") or []

    bus_feeds = []
    for f in raw_feeds:
        if "bus" not in (f.get("modes") or []):
            continue
        fid = f["id"]
        state = f.get("state") or "Other"
        rt = f.get("realtime") or {}
        bus_feeds.append(
            {
                "feed_id": fid,
                "name": f.get("name") or fid.upper(),
                "state": state,
                "city": f.get("city") or "",
                "mirror": f.get("mirror") or f.get("download") or f"https://maps.reclaim.city/gtfs/{fid}.zip",
                "routes_count": f.get("routes") or 0,
                "stops_count": f.get("stops") or 0,
                "trips_count": f.get("trips") or 0,
                "has_realtime": bool(rt.get("vehicle_positions")),
                "vehicle_positions_url": (rt.get("vehicle_positions") or "").replace(".pb", ".json"),
                "status_url": rt.get("status") or "",
                "state_color": STATE_COLORS.get(state, "#2563eb"),
                "is_cached": is_feed_cached(fid),
            }
        )
    bus_feeds.sort(key=lambda x: (x["state"], x["name"]))
    _catalogue_cache["ts"] = now
    _catalogue_cache["feeds"] = bus_feeds
    return bus_feeds


def get_feed_meta(feed_id: str) -> Optional[dict]:
    for f in get_india_bus_feeds():
        if f["feed_id"] == feed_id:
            return f
    return None


def get_db_path(feed_id: str) -> Path:
    return CACHE_DIR / f"{feed_id}.db"


def is_feed_cached(feed_id: str) -> bool:
    p = get_db_path(feed_id)
    return p.exists() and p.stat().st_size > 10_000


def list_cached_feed_ids() -> List[str]:
    return sorted(p.stem for p in CACHE_DIR.glob("*.db") if p.stat().st_size > 10_000)


def _read_csv_rows(zf: zipfile.ZipFile, filename: str) -> List[dict]:
    if filename not in zf.namelist():
        return []
    with zf.open(filename) as f:
        text = io.TextIOWrapper(f, encoding="utf-8-sig", newline="")
        return list(csv.DictReader(text))


def ensure_feed_cached(feed_id: str) -> Path:
    db_path = get_db_path(feed_id)
    if is_feed_cached(feed_id):
        return db_path

    meta = get_feed_meta(feed_id)
    if not meta:
        raise ValueError(f"Unknown feed_id: {feed_id}")

    url = meta["mirror"]
    with httpx.Client(timeout=120.0, follow_redirects=True) as client:
        resp = client.get(url)
        resp.raise_for_status()

    zf = zipfile.ZipFile(io.BytesIO(resp.content))
    tmp_path = CACHE_DIR / f"{feed_id}.tmp.db"
    if tmp_path.exists():
        tmp_path.unlink()

    conn = sqlite3.connect(str(tmp_path))
    cur = conn.cursor()
    cur.executescript(
        """
        PRAGMA journal_mode = OFF;
        PRAGMA synchronous = OFF;
        CREATE TABLE agencies (agency_id TEXT, agency_name TEXT);
        CREATE TABLE routes (route_id TEXT PRIMARY KEY, agency_id TEXT, route_short_name TEXT, route_long_name TEXT, route_type INTEGER);
        CREATE TABLE stops (stop_id TEXT PRIMARY KEY, stop_code TEXT, stop_name TEXT, stop_lat REAL, stop_lon REAL);
        CREATE TABLE calendar (service_id TEXT PRIMARY KEY, monday INTEGER, tuesday INTEGER, wednesday INTEGER, thursday INTEGER, friday INTEGER, saturday INTEGER, sunday INTEGER, start_date TEXT, end_date TEXT);
        CREATE TABLE trips (trip_id TEXT PRIMARY KEY, route_id TEXT, service_id TEXT, trip_headsign TEXT, direction_id INTEGER, shape_id TEXT);
        CREATE TABLE stop_times (trip_id TEXT, arrival_time TEXT, departure_time TEXT, stop_id TEXT, stop_sequence INTEGER);
        CREATE TABLE shapes (shape_id TEXT, shape_pt_lat REAL, shape_pt_lon REAL, shape_pt_sequence INTEGER);
        """
    )

    agencies = _read_csv_rows(zf, "agency.txt")
    cur.executemany(
        "INSERT INTO agencies VALUES (?, ?)",
        [(r.get("agency_id") or feed_id.upper(), r.get("agency_name") or meta["name"]) for r in agencies],
    )

    routes = _read_csv_rows(zf, "routes.txt")
    cur.executemany(
        "INSERT OR IGNORE INTO routes VALUES (?, ?, ?, ?, ?)",
        [
            (
                r["route_id"],
                r.get("agency_id") or feed_id.upper(),
                r.get("route_short_name") or r["route_id"],
                r.get("route_long_name") or "",
                int(r["route_type"]) if r.get("route_type") else 3,
            )
            for r in routes
        ],
    )

    stops = _read_csv_rows(zf, "stops.txt")
    cur.executemany(
        "INSERT OR IGNORE INTO stops VALUES (?, ?, ?, ?, ?)",
        [
            (
                r["stop_id"],
                r.get("stop_code") or "",
                r.get("stop_name") or r["stop_id"],
                float(r["stop_lat"]),
                float(r["stop_lon"]),
            )
            for r in stops
            if r.get("stop_lat") and r.get("stop_lon")
        ],
    )

    cals = _read_csv_rows(zf, "calendar.txt")
    cur.executemany(
        "INSERT OR IGNORE INTO calendar VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (
                r["service_id"],
                int(r.get("monday") or 0),
                int(r.get("tuesday") or 0),
                int(r.get("wednesday") or 0),
                int(r.get("thursday") or 0),
                int(r.get("friday") or 0),
                int(r.get("saturday") or 0),
                int(r.get("sunday") or 0),
                r.get("start_date") or "",
                r.get("end_date") or "",
            )
            for r in cals
        ],
    )

    trips = _read_csv_rows(zf, "trips.txt")
    cur.executemany(
        "INSERT OR IGNORE INTO trips VALUES (?, ?, ?, ?, ?, ?)",
        [
            (
                r["trip_id"],
                r["route_id"],
                r.get("service_id") or "",
                r.get("trip_headsign") or "",
                int(r["direction_id"]) if r.get("direction_id") not in (None, "") else 0,
                r.get("shape_id") or "",
            )
            for r in trips
        ],
    )

    stop_times = _read_csv_rows(zf, "stop_times.txt")
    cur.executemany(
        "INSERT INTO stop_times VALUES (?, ?, ?, ?, ?)",
        [
            (
                r["trip_id"],
                r.get("arrival_time") or "",
                r.get("departure_time") or "",
                r["stop_id"],
                int(r["stop_sequence"]),
            )
            for r in stop_times
        ],
    )

    shapes = _read_csv_rows(zf, "shapes.txt")
    cur.executemany(
        "INSERT INTO shapes VALUES (?, ?, ?, ?)",
        [
            (
                r["shape_id"],
                float(r["shape_pt_lat"]),
                float(r["shape_pt_lon"]),
                int(r["shape_pt_sequence"]),
            )
            for r in shapes
            if r.get("shape_pt_lat") and r.get("shape_pt_lon")
        ],
    )

    cur.executescript(
        """
        CREATE INDEX idx_routes_short ON routes (route_short_name);
        CREATE INDEX idx_stops_name ON stops (stop_name);
        CREATE INDEX idx_trips_route ON trips (route_id);
        CREATE INDEX idx_st_trip ON stop_times (trip_id, stop_sequence);
        CREATE INDEX idx_st_stop ON stop_times (stop_id);
        CREATE INDEX idx_shapes_id ON shapes (shape_id, shape_pt_sequence);
        """
    )
    conn.commit()
    conn.close()
    del conn

    for attempt in range(5):
        try:
            if db_path.exists():
                db_path.unlink()
            tmp_path.replace(db_path)
            break
        except PermissionError:
            time.sleep(0.4)
    else:
        # Fallback if Windows Defender briefly holds tmp_path
        import shutil
        shutil.copyfile(tmp_path, db_path)
    # Refresh catalogue cache flag
    for f in _catalogue_cache.get("feeds", []):
        if f["feed_id"] == feed_id:
            f["is_cached"] = True
    return db_path


def get_sqlite_conn(feed_id: str) -> sqlite3.Connection:
    path = ensure_feed_cached(feed_id)
    conn = sqlite3.connect(str(path))
    conn.row_factory = sqlite3.Row
    return conn
