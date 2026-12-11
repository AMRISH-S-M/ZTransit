import csv
import io
import zipfile
from pathlib import Path
import httpx
from app.db import get_connection

SCHEMA_PATH = Path(__file__).resolve().parent / "schema.sql"
MTC_GTFS_URL = "https://maps.reclaim.city/gtfs/mtc.zip"


def apply_schema(conn) -> None:
    sql = SCHEMA_PATH.read_text(encoding="utf-8")
    with conn.cursor() as cur:
        cur.execute(sql)
    conn.commit()


def _copy_rows(cur, table: str, columns: list[str], rows: list[tuple]) -> int:
    if not rows:
        return 0
    cols_sql = ", ".join(columns)
    with cur.copy(f"COPY {table} ({cols_sql}) FROM STDIN") as copy:
        for row in rows:
            copy.write_row(row)
    return len(rows)


def _read_csv_from_zip(zf: zipfile.ZipFile, filename: str) -> list[dict]:
    if filename not in zf.namelist():
        return []
    with zf.open(filename) as f:
        text = io.TextIOWrapper(f, encoding="utf-8-sig", newline="")
        return list(csv.DictReader(text))


def ingest_mtc() -> dict:
    print(f"Downloading MTC GTFS from {MTC_GTFS_URL}...")
    with httpx.Client(timeout=60.0) as client:
        resp = client.get(MTC_GTFS_URL)
        resp.raise_for_status()

    zf = zipfile.ZipFile(io.BytesIO(resp.content))
    feed_id = "mtc"

    agencies_raw = _read_csv_from_zip(zf, "agency.txt")
    routes_raw = _read_csv_from_zip(zf, "routes.txt")
    stops_raw = _read_csv_from_zip(zf, "stops.txt")
    calendar_raw = _read_csv_from_zip(zf, "calendar.txt")
    trips_raw = _read_csv_from_zip(zf, "trips.txt")
    stop_times_raw = _read_csv_from_zip(zf, "stop_times.txt")
    shapes_raw = _read_csv_from_zip(zf, "shapes.txt")

    with get_connection() as conn:
        apply_schema(conn)
        with conn.cursor() as cur:
            # Upsert feed metadata
            cur.execute(
                """
                INSERT INTO feeds (feed_id, network_name, state, city, gtfs_url, has_realtime, realtime_network_id, source_notes)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (feed_id) DO UPDATE SET
                    last_ingested_at = NOW(),
                    has_realtime = EXCLUDED.has_realtime,
                    realtime_network_id = EXCLUDED.realtime_network_id
                """,
                (
                    feed_id,
                    "Chennai MTC",
                    "Tamil Nadu",
                    "Chennai",
                    MTC_GTFS_URL,
                    True,
                    "mapsv2",
                    "Reclaim City India GTFS (Chennai MTC)",
                ),
            )

            # Clear old mtc data
            for tbl in ["shapes", "stop_times", "trips", "calendar", "stops", "routes", "agencies"]:
                cur.execute(f"DELETE FROM {tbl} WHERE feed_id = %s", (feed_id,))

            counts = {}
            counts["agencies"] = _copy_rows(
                cur,
                "agencies",
                ["feed_id", "agency_id", "agency_name", "agency_url", "agency_timezone"],
                [
                    (
                        feed_id,
                        r.get("agency_id") or "MTC",
                        r.get("agency_name") or "Metropolitan Transport Corporation",
                        r.get("agency_url") or "",
                        r.get("agency_timezone") or "Asia/Kolkata",
                    )
                    for r in agencies_raw
                ],
            )

            counts["routes"] = _copy_rows(
                cur,
                "routes",
                ["feed_id", "route_id", "agency_id", "route_short_name", "route_long_name", "route_desc", "route_type"],
                [
                    (
                        feed_id,
                        r["route_id"],
                        r.get("agency_id") or "MTC",
                        r.get("route_short_name") or "",
                        r.get("route_long_name") or "",
                        r.get("route_desc") or "",
                        int(r["route_type"]) if r.get("route_type") else 3,
                    )
                    for r in routes_raw
                ],
            )

            counts["stops"] = _copy_rows(
                cur,
                "stops",
                ["feed_id", "stop_id", "stop_code", "stop_name", "stop_lat", "stop_lon"],
                [
                    (
                        feed_id,
                        r["stop_id"],
                        r.get("stop_code") or "",
                        r.get("stop_name") or "",
                        float(r["stop_lat"]),
                        float(r["stop_lon"]),
                    )
                    for r in stops_raw
                ],
            )

            counts["calendar"] = _copy_rows(
                cur,
                "calendar",
                ["feed_id", "service_id", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "start_date", "end_date"],
                [
                    (
                        feed_id,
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
                    for r in calendar_raw
                ],
            )

            counts["trips"] = _copy_rows(
                cur,
                "trips",
                ["feed_id", "trip_id", "route_id", "service_id", "trip_headsign", "direction_id", "shape_id"],
                [
                    (
                        feed_id,
                        r["trip_id"],
                        r["route_id"],
                        r.get("service_id") or "",
                        r.get("trip_headsign") or "",
                        int(r["direction_id"]) if r.get("direction_id") not in (None, "") else 0,
                        r.get("shape_id") or "",
                    )
                    for r in trips_raw
                ],
            )

            counts["stop_times"] = _copy_rows(
                cur,
                "stop_times",
                ["feed_id", "trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"],
                [
                    (
                        feed_id,
                        r["trip_id"],
                        r.get("arrival_time") or "",
                        r.get("departure_time") or "",
                        r["stop_id"],
                        int(r["stop_sequence"]),
                    )
                    for r in stop_times_raw
                ],
            )

            counts["shapes"] = _copy_rows(
                cur,
                "shapes",
                ["feed_id", "shape_id", "shape_pt_lat", "shape_pt_lon", "shape_pt_sequence"],
                [
                    (
                        feed_id,
                        r["shape_id"],
                        float(r["shape_pt_lat"]),
                        float(r["shape_pt_lon"]),
                        int(r["shape_pt_sequence"]),
                    )
                    for r in shapes_raw
                ],
            )

        conn.commit()
    return counts


if __name__ == "__main__":
    result = ingest_mtc()
    print("INGESTION COMPLETE:", result)
