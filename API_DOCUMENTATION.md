# Z Transit — API Documentation

## 1. Third-Party API Integration (Reclaim City)
Z Transit integrates **Reclaim City** (`https://maps.reclaim.city`), a public, read-only, CORS-enabled GTFS and GTFS-Realtime API with **no API key required**.

| Resource | Upstream Endpoint | Format | Usage |
| :--- | :--- | :--- | :--- |
| India Feed Catalogue | `https://maps.reclaim.city/gtfs/feeds.json` | JSON | Network discovery |
| Chennai MTC Static GTFS | `https://maps.reclaim.city/gtfs/mtc.zip` | GTFS ZIP | Routes, stops, trips, stop_times, shapes |
| Chennai MTC VehiclePositions | `https://maps.reclaim.city/mapsv2/rt/vehicle_positions.json` | GTFS-RT JSON | Live bus GPS coordinates |
| Chennai MTC Feed Status | `https://maps.reclaim.city/mapsv2/rt/status.json` | JSON | Feed health & fix age |

## 2. Backend Validation Pipeline
All live GPS data passes through `app/gps_validator.py` using **Pydantic v2**:
1. **Source Allowlist:** Only approved GTFS-Realtime `VehiclePositions` feeds.
2. **Freshness Check:** Rejects missing, future-dated (> 60s), or stale (> 300s / 5 minutes) GPS timestamps.
3. **Coordinate Bounds:** Rejects `(0, 0)` and out-of-range coordinates.
4. **Deduplication:** Keeps the newest fix per `vehicle_id`.

## 3. Z Transit REST API (`/api/v1/*`)
Interactive Swagger UI is available at `http://localhost:8000/docs`.

* `GET /api/v1/cities` — List available transit networks.
* `GET /api/v1/routes?network=mtc&q=21G` — Search routes by number or name.
* `GET /api/v1/routes/{route_id}?network=mtc` — Get ordered stops and route polyline.
* `GET /api/v1/stops?network=mtc&q=Guindy` — Search stops by name (or `lat`/`lon` for nearest stops).
* `GET /api/v1/stops/{stop_id}/departures?network=mtc` — Get scheduled departures at a stop.
* `GET /api/v1/journeys?from_stop_id=...&to_stop_id=...` — Plan a bus journey between two stops.
* `GET /api/v1/vehicles/live?network=mtc` — Get verified live bus GPS positions.
* `GET /api/v1/networks/{network_id}/status` — Get static & real-time feed health.
