import csv
import gc
import io
import json
import operator
import re
import shutil
import sqlite3
import threading
import time
import zipfile
from pathlib import Path
from typing import Dict, List, Optional
import httpx

CACHE_DIR = Path(__file__).resolve().parents[1] / "gtfs_cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)
LOCAL_FEEDS_JSON = CACHE_DIR / "feeds.json"

FEEDS_JSON_GITHUB = "https://raw.githubusercontent.com/reclaimchennai/India_GTFS/main/feeds.json"
FEEDS_JSON_MIRROR = "https://maps.reclaim.city/gtfs/feeds.json"

STATE_COLORS: Dict[str, str] = {
    "Andhra Pradesh": "#059669",
    "Arunachal Pradesh": "#0d9488",
    "Assam": "#16a34a",
    "Bihar": "#d97706",
    "Chandigarh": "#0891b2",
    "Delhi": "#e11d48",
    "Goa": "#0284c7",
    "Gujarat": "#db2777",
    "Haryana": "#4f46e5",
    "Himachal Pradesh": "#0f766e",
    "Jammu and Kashmir": "#6366f1",
    "Karnataka": "#7c3aed",
    "Kerala": "#15803d",
    "Madhya Pradesh": "#c2410c",
    "Maharashtra": "#ea580c",
    "Manipur": "#0e7490",
    "Mizoram": "#0369a1",
    "Odisha": "#14b8a6",
    "Punjab": "#b45309",
    "Rajasthan": "#be185d",
    "Sikkim": "#047857",
    "Tamil Nadu": "#2563eb",
    "Telangana": "#65a30d",
    "Uttar Pradesh": "#9333ea",
    "Uttarakhand": "#1d4ed8",
    "West Bengal": "#dc2626",
}

STATE_CENTERS: Dict[str, List[float]] = {
    "All India": [78.9629, 21.5937, 4.5],
    "Andhra Pradesh": [79.7400, 15.9129, 6.7],
    "Arunachal Pradesh": [94.7278, 28.2180, 7.0],
    "Assam": [92.9376, 26.2006, 6.8],
    "Bihar": [85.3131, 25.0961, 7.0],
    "Chandigarh": [76.7794, 30.7333, 11.2],
    "Delhi": [77.2090, 28.6139, 10.6],
    "Goa": [74.1240, 15.2993, 9.2],
    "Gujarat": [71.1924, 22.2587, 6.7],
    "Haryana": [76.0856, 29.0588, 7.4],
    "Himachal Pradesh": [77.1734, 31.1048, 7.3],
    "Jammu and Kashmir": [74.7973, 33.7782, 7.2],
    "Karnataka": [76.6394, 14.5204, 6.6],
    "Kerala": [76.2711, 10.8505, 7.0],
    "Madhya Pradesh": [78.6569, 22.9734, 6.4],
    "Maharashtra": [75.7139, 19.7515, 6.3],
    "Manipur": [93.9063, 24.6637, 7.8],
    "Mizoram": [92.9376, 23.1645, 7.6],
    "Odisha": [85.0985, 20.9517, 6.8],
    "Punjab": [75.3412, 31.1471, 7.2],
    "Rajasthan": [74.2179, 26.9124, 6.4],
    "Sikkim": [88.5122, 27.5330, 8.6],
    "Tamil Nadu": [78.6569, 11.1271, 6.8],
    "Telangana": [79.0193, 17.8495, 7.0],
    "Uttar Pradesh": [80.9462, 26.8467, 6.5],
    "Uttarakhand": [79.0193, 30.0668, 7.3],
    "West Bengal": [87.8550, 22.9868, 6.7],
}

STATEWIDE_FEEDS: Dict[str, str] = {
    "tnstc": "Tamil Nadu",
    "ksrtc": "Karnataka",
    "apsrtc": "Andhra Pradesh",
    "tgsrtc": "Telangana",
    "msrtc": "Maharashtra",
    "gsrtc": "Gujarat",
    "rjrtc": "Rajasthan",
    "hr": "Haryana",
    "upsrtc": "Uttar Pradesh",
    "kerala-ksrtc": "Kerala",
    "hrtc": "Himachal Pradesh",
    "astc": "Assam",
    "bsrtc": "Bihar",
    "jksrtc": "Jammu and Kashmir",
    "utc": "Uttarakhand",
    "pepsu": "Punjab",
    "punbus": "Punjab",
    "apsts": "Arunachal Pradesh",
    "manipur-mst": "Manipur",
    "mizoram-mst": "Mizoram",
    "snt": "Sikkim",
    "goa": "Goa",
}

_catalogue_cache: dict = {"ts": 0.0, "feeds": []}
_districts_cache: dict = {"ts": 0.0, "data": {}}
_locks_guard = threading.Lock()
_feed_locks: Dict[str, threading.Lock] = {}


def _get_feed_lock(feed_id: str) -> threading.Lock:
    with _locks_guard:
        if feed_id not in _feed_locks:
            _feed_locks[feed_id] = threading.Lock()
        return _feed_locks[feed_id]


def get_india_bus_feeds(force: bool = False) -> List[dict]:
    now = time.time()
    if not force and _catalogue_cache["feeds"] and (now - _catalogue_cache["ts"] < 1800):
        # Always refresh live is_cached flags cheaply
        cached = set(list_cached_feed_ids())
        for item in _catalogue_cache["feeds"]:
            item["is_cached"] = item["feed_id"] in cached
        return _catalogue_cache["feeds"]

    raw_feeds = []
    if not force and LOCAL_FEEDS_JSON.exists():
        try:
            raw_feeds = json.loads(LOCAL_FEEDS_JSON.read_text(encoding="utf-8")).get("feeds") or []
        except Exception:
            raw_feeds = []

    if not raw_feeds:
        with httpx.Client(timeout=20.0) as client:
            for url in (FEEDS_JSON_GITHUB, FEEDS_JSON_MIRROR):
                try:
                    resp = client.get(url)
                    if resp.status_code == 200:
                        LOCAL_FEEDS_JSON.write_text(resp.text, encoding="utf-8")
                        raw_feeds = resp.json().get("feeds") or []
                        break
                except Exception:
                    continue

    cached = set(list_cached_feed_ids())
    bus_feeds = []
    for f in raw_feeds:
        if "bus" not in (f.get("modes") or []):
            continue
        fid = f["id"]
        routes_cnt = int(f.get("routes") or 0)
        stops_cnt = int(f.get("stops") or 0)
        rt = f.get("realtime") or {}
        has_rt = bool(rt.get("vehicle_positions"))
        # Skip completely empty placeholder entries without download URL or realtime
        if routes_cnt == 0 and stops_cnt == 0 and not has_rt:
            continue

        state = f.get("state") or "Other"
        bus_feeds.append(
            {
                "feed_id": fid,
                "name": f.get("name") or fid.upper(),
                "state": state,
                "city": f.get("city") or "",
                "download": f.get("download") or "",
                "mirror": f.get("mirror") or f"https://maps.reclaim.city/gtfs/{fid}.zip",
                "routes_count": routes_cnt,
                "stops_count": stops_cnt,
                "trips_count": int(f.get("trips") or 0),
                "has_realtime": has_rt,
                "vehicle_positions_url": (rt.get("vehicle_positions") or "").replace(".pb", ".json"),
                "status_url": rt.get("status") or "",
                "state_color": STATE_COLORS.get(state, "#2563eb"),
                "is_cached": fid in cached,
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
    return p.exists() and p.stat().st_size > 8_000


def list_cached_feed_ids() -> List[str]:
    return sorted(
        p.stem
        for p in CACHE_DIR.glob("*.db")
        if not p.name.endswith(".tmp.db") and p.stat().st_size > 8_000
    )


def _iter_csv_batches(zf: zipfile.ZipFile, filename: str, columns: List[str], batch_size: int = 25000):
    if filename not in zf.namelist():
        return
    with zf.open(filename) as f:
        text = io.TextIOWrapper(f, encoding="utf-8-sig", newline="")
        reader = csv.reader(text)
        header = next(reader, None)
        if not header:
            return
        col_map = {h.strip(): idx for idx, h in enumerate(header)}
        idxs = [col_map.get(col) for col in columns]
        all_present = all(i is not None for i in idxs)
        req_len = (max(i for i in idxs if i is not None) + 1) if any(i is not None for i in idxs) else 0
        getter = operator.itemgetter(*idxs) if (all_present and len(idxs) > 1) else None
        n_cols = len(idxs)
        batch = []
        for row in reader:
            if getter is not None and len(row) >= req_len:
                vals = getter(row)
            else:
                rlen = len(row)
                vals = tuple(row[idxs[k]] if (idxs[k] is not None and idxs[k] < rlen) else "" for k in range(n_cols))
            batch.append(vals)
            if len(batch) >= batch_size:
                yield batch
                batch = []
        if batch:
            yield batch


def ensure_feed_cached(feed_id: str) -> Path:
    db_path = get_db_path(feed_id)
    if is_feed_cached(feed_id):
        return db_path

    lock = _get_feed_lock(feed_id)
    with lock:
        if is_feed_cached(feed_id):
            return db_path

        meta = get_feed_meta(feed_id)
        if not meta:
            raise ValueError(f"Unknown feed_id: {feed_id}")

        urls = [u for u in (meta.get("download"), meta.get("mirror")) if u]
        zip_tmp_path = CACHE_DIR / f"{feed_id}.zip.tmp"
        if zip_tmp_path.exists():
            zip_tmp_path.unlink()

        downloaded = False
        last_err = None
        with httpx.Client(timeout=120.0, follow_redirects=True) as client:
            for url in urls:
                try:
                    with client.stream("GET", url) as resp:
                        resp.raise_for_status()
                        with open(zip_tmp_path, "wb") as fh:
                            for chunk in resp.iter_bytes(chunk_size=65536):
                                if chunk:
                                    fh.write(chunk)
                    downloaded = True
                    break
                except Exception as exc:
                    last_err = exc
                    if zip_tmp_path.exists():
                        try:
                            zip_tmp_path.unlink()
                        except Exception:
                            pass
        if not downloaded:
            raise RuntimeError(f"Failed downloading {feed_id}: {last_err}")

        tmp_path = CACHE_DIR / f"{feed_id}.tmp.db"
        if tmp_path.exists():
            tmp_path.unlink()

        conn = None
        try:
            with zipfile.ZipFile(zip_tmp_path, "r") as zf:
                conn = sqlite3.connect(str(tmp_path))
                cur = conn.cursor()
                cur.executescript(
                    """
                    PRAGMA journal_mode = OFF;
                    PRAGMA synchronous = OFF;
                    PRAGMA temp_store = MEMORY;
                    PRAGMA cache_size = -32000;
                    CREATE TABLE agencies (agency_id TEXT, agency_name TEXT);
                    CREATE TABLE routes (route_id TEXT PRIMARY KEY, agency_id TEXT, route_short_name TEXT, route_long_name TEXT, route_type INTEGER);
                    CREATE TABLE stops (stop_id TEXT PRIMARY KEY, stop_code TEXT, stop_name TEXT, stop_lat REAL, stop_lon REAL);
                    CREATE TABLE calendar (service_id TEXT PRIMARY KEY, monday INTEGER, tuesday INTEGER, wednesday INTEGER, thursday INTEGER, friday INTEGER, saturday INTEGER, sunday INTEGER, start_date TEXT, end_date TEXT);
                    CREATE TABLE trips (trip_id TEXT PRIMARY KEY, route_id TEXT, service_id TEXT, trip_headsign TEXT, direction_id INTEGER, shape_id TEXT);
                    CREATE TABLE stop_times (trip_id TEXT, arrival_time TEXT, departure_time TEXT, stop_id TEXT, stop_sequence INTEGER);
                    CREATE TABLE shapes (shape_id TEXT, shape_pt_lat REAL, shape_pt_lon REAL, shape_pt_sequence INTEGER);
                    CREATE TABLE fare_attributes (fare_id TEXT PRIMARY KEY, price REAL, currency_type TEXT, payment_method INTEGER, transfers INTEGER);
                    CREATE TABLE fare_rules (fare_id TEXT, route_id TEXT, origin_id TEXT, destination_id TEXT, contains_id TEXT);
                    """
                )

                fid_upper = feed_id.upper()
                fallback_name = meta["name"]
                for batch in _iter_csv_batches(zf, "agency.txt", ["agency_id", "agency_name"]):
                    cur.executemany(
                        "INSERT INTO agencies VALUES (?, ?)",
                        [(aid or fid_upper, aname or fallback_name) for aid, aname in batch],
                    )

                for batch in _iter_csv_batches(
                    zf, "routes.txt", ["route_id", "agency_id", "route_short_name", "route_long_name", "route_type"]
                ):
                    cur.executemany(
                        "INSERT OR IGNORE INTO routes VALUES (?, ?, ?, ?, ?)",
                        [
                            (rid, aid or fid_upper, rshort or rid, rlong or "", int(rtype) if rtype else 3)
                            for rid, aid, rshort, rlong, rtype in batch
                            if rid
                        ],
                    )

                for batch in _iter_csv_batches(
                    zf, "stops.txt", ["stop_id", "stop_code", "stop_name", "stop_lat", "stop_lon"]
                ):
                    cur.executemany(
                        "INSERT OR IGNORE INTO stops VALUES (?, ?, ?, ?, ?)",
                        [
                            (sid, scode or "", sname or sid, float(slat), float(slon))
                            for sid, scode, sname, slat, slon in batch
                            if sid and slat and slon
                        ],
                    )

                for batch in _iter_csv_batches(
                    zf,
                    "calendar.txt",
                    [
                        "service_id",
                        "monday",
                        "tuesday",
                        "wednesday",
                        "thursday",
                        "friday",
                        "saturday",
                        "sunday",
                        "start_date",
                        "end_date",
                    ],
                ):
                    cur.executemany(
                        "INSERT OR IGNORE INTO calendar VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        [
                            (
                                cid,
                                int(mo or 0),
                                int(tu or 0),
                                int(we or 0),
                                int(th or 0),
                                int(fr or 0),
                                int(sa or 0),
                                int(su or 0),
                                sd or "",
                                ed or "",
                            )
                            for cid, mo, tu, we, th, fr, sa, su, sd, ed in batch
                            if cid
                        ],
                    )

                for batch in _iter_csv_batches(
                    zf, "trips.txt", ["trip_id", "route_id", "service_id", "trip_headsign", "direction_id", "shape_id"]
                ):
                    cur.executemany(
                        "INSERT OR IGNORE INTO trips VALUES (?, ?, ?, ?, ?, ?)",
                        [
                            (tid, rid, sid or "", hs or "", int(did) if did != "" else 0, shid or "")
                            for tid, rid, sid, hs, did, shid in batch
                            if tid and rid
                        ],
                    )
                conn.commit()

                for batch in _iter_csv_batches(
                    zf, "stop_times.txt", ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"]
                ):
                    cur.executemany(
                        "INSERT INTO stop_times VALUES (?, ?, ?, ?, ?)",
                        [
                            (tid, arr or "", dep or "", sid, int(seq))
                            for tid, arr, dep, sid, seq in batch
                            if tid and sid and seq != ""
                        ],
                    )
                conn.commit()

                for batch in _iter_csv_batches(
                    zf, "shapes.txt", ["shape_id", "shape_pt_lat", "shape_pt_lon", "shape_pt_sequence"]
                ):
                    cur.executemany(
                        "INSERT INTO shapes VALUES (?, ?, ?, ?)",
                        [
                            (shid, float(slat), float(slon), int(seq))
                            for shid, slat, slon, seq in batch
                            if shid and slat and slon and seq != ""
                        ],
                    )
                conn.commit()

                for batch in _iter_csv_batches(
                    zf, "fare_attributes.txt", ["fare_id", "price", "currency_type", "payment_method", "transfers"]
                ):
                    rows_fa = []
                    for fid_row, price_s, curr, pm, tr in batch:
                        if not fid_row or not price_s:
                            continue
                        try:
                            rows_fa.append((fid_row, float(price_s), curr or "INR", int(pm) if pm else 0, int(tr) if tr not in ("", None) else -1))
                        except ValueError:
                            continue
                    if rows_fa:
                        cur.executemany("INSERT OR IGNORE INTO fare_attributes VALUES (?, ?, ?, ?, ?)", rows_fa)

                for batch in _iter_csv_batches(
                    zf, "fare_rules.txt", ["fare_id", "route_id", "origin_id", "destination_id", "contains_id"]
                ):
                    cur.executemany(
                        "INSERT INTO fare_rules VALUES (?, ?, ?, ?, ?)",
                        [(fa, r_id or "", orig or "", dest or "", cont or "") for fa, r_id, orig, dest, cont in batch if fa],
                    )
                conn.commit()

                cur.executescript(
                    """
                    CREATE INDEX idx_routes_short ON routes (route_short_name);
                    CREATE INDEX idx_stops_name ON stops (stop_name);
                    CREATE INDEX idx_trips_route ON trips (route_id);
                    CREATE INDEX idx_st_trip ON stop_times (trip_id, stop_sequence);
                    CREATE INDEX idx_st_stop ON stop_times (stop_id);
                    CREATE INDEX idx_shapes_id ON shapes (shape_id, shape_pt_sequence);
                    CREATE INDEX idx_fare_rules_route ON fare_rules (route_id);
                    """
                )
                conn.commit()
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass
                conn = None
            if zip_tmp_path.exists():
                try:
                    zip_tmp_path.unlink()
                except Exception:
                    pass
            gc.collect()

        for _ in range(5):
            try:
                if db_path.exists():
                    db_path.unlink()
                tmp_path.replace(db_path)
                break
            except PermissionError:
                time.sleep(0.35)
        else:
            shutil.copyfile(tmp_path, db_path)
            try:
                tmp_path.unlink()
            except Exception:
                pass

        for f in _catalogue_cache.get("feeds", []):
            if f["feed_id"] == feed_id:
                f["is_cached"] = True
        _districts_cache["ts"] = 0.0
        return db_path


def get_sqlite_conn(feed_id: str) -> sqlite3.Connection:
    path = ensure_feed_cached(feed_id)
    conn = sqlite3.connect(str(path))
    conn.row_factory = sqlite3.Row
    return conn


def get_districts_by_state(force: bool = False) -> Dict[str, List[dict]]:
    """Build districts, cities, and transit hubs per state across city and statewide GTFS feeds."""
    now = time.time()
    cached = set(list_cached_feed_ids())
    if not force and _districts_cache["data"] and (now - _districts_cache["ts"] < 1800):
        return _districts_cache["data"]

    feeds = get_india_bus_feeds()
    by_state: Dict[str, Dict[str, dict]] = {}

    for f in feeds:
        st = f["state"]
        by_state.setdefault(st, {})
        by_state[st][f["name"]] = {
            "label": f["name"],
            "feed_id": f["feed_id"],
            "query": "",
            "lat": STATE_CENTERS.get(st, [78.96, 21.59, 6.5])[1],
            "lon": STATE_CENTERS.get(st, [78.96, 21.59, 6.5])[0],
            "is_cached": f["feed_id"] in cached,
            "kind": "feed",
        }

    for fid, st in STATEWIDE_FEEDS.items():
        if fid not in cached:
            continue
        conn = sqlite3.connect(str(get_db_path(fid)))
        try:
            total_stops = conn.execute("SELECT COUNT(*) FROM stops").fetchone()[0]
            rows = []
            if total_stops <= 2500:
                rows = conn.execute(
                    "SELECT stop_name, stop_lat, stop_lon FROM stops ORDER BY stop_name"
                ).fetchall()
            else:
                # For very large statewide feeds, extract major terminal endpoints from route names + bus stands
                route_names = conn.execute("SELECT route_long_name FROM routes").fetchall()
                terminal_tokens = set()
                for (rname,) in route_names:
                    if not rname:
                        continue
                    for part in re.split(r"\s*[–—\-→]\s*|\s+to\s+", rname, flags=re.IGNORECASE):
                        tok = part.strip()
                        if 3 <= len(tok) <= 32:
                            terminal_tokens.add(tok)

                all_stop_rows = conn.execute(
                    "SELECT stop_name, stop_lat, stop_lon FROM stops WHERE stop_name IS NOT NULL ORDER BY stop_name"
                ).fetchall()
                seen_lower = set()
                # Prioritize terminal tokens & bus stands/ISBT/CBS hubs
                for name, lat, lon in all_stop_rows:
                    clean = name.strip()
                    low = clean.lower()
                    if low in seen_lower:
                        continue
                    if (
                        clean in terminal_tokens
                        or "bus stand" in low
                        or "isbt" in low
                        or "cbs" in low
                        or "depot" in low
                    ):
                        seen_lower.add(low)
                        rows.append((clean, lat, lon))
                        if len(rows) >= 350:
                            break
                if len(rows) < 120:
                    for name, lat, lon in all_stop_rows:
                        clean = name.strip()
                        if clean.lower() not in seen_lower:
                            seen_lower.add(clean.lower())
                            rows.append((clean, lat, lon))
                            if len(rows) >= 250:
                                break

            by_state.setdefault(st, {})
            if fid == "tnstc":
                from app.tn_districts import DUPLICATE_TN_VARIANTS, NON_TN_TNSTC_STOPS, get_tn_38_districts

                for d in get_tn_38_districts():
                    dname = d["district"]
                    by_state[st][dname] = {
                        "label": f"{dname} District ({d['hub']})",
                        "feed_id": "tnstc",
                        "query": dname,
                        "lat": d["lat"],
                        "lon": d["lon"],
                        "is_cached": True,
                        "kind": "district",
                    }
                for name, lat, lon in rows:
                    clean = name.strip()
                    low = clean.lower()
                    if not clean or low in NON_TN_TNSTC_STOPS or low in DUPLICATE_TN_VARIANTS:
                        continue
                    if clean in by_state[st]:
                        continue
                    by_state[st][clean] = {
                        "label": clean,
                        "feed_id": fid,
                        "query": clean,
                        "lat": lat,
                        "lon": lon,
                        "is_cached": True,
                        "kind": "district",
                    }
            else:
                for name, lat, lon in rows:
                    clean = name.strip()
                    if not clean or clean in by_state[st]:
                        continue
                    by_state[st][clean] = {
                        "label": clean,
                        "feed_id": fid,
                        "query": clean,
                        "lat": lat,
                        "lon": lon,
                        "is_cached": True,
                        "kind": "district",
                    }
        finally:
            conn.close()

    res = {
        st: sorted(
            items.values(),
            key=lambda x: (
                0 if x["kind"] == "feed" else 1,
                0 if x["label"] and x["label"][0].isalpha() else 1,
                x["label"],
            ),
        )
        for st, items in by_state.items()
    }
    _districts_cache["ts"] = now
    _districts_cache["data"] = res
    return res
