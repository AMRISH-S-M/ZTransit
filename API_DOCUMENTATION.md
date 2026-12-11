# Z Transit — API Documentation (All-India v2.0)

## 1. Third-Party APIs Integrated
1. **Reclaim City India GTFS & GTFS-Realtime (`https://maps.reclaim.city`):**
   * **Authentication:** Public, read-only, CORS-enabled (no API key required).
   * **Catalogue:** `https://maps.reclaim.city/gtfs/feeds.json` (80 bus feeds across 27+ Indian states/UTs).
   * **Static GTFS:** `https://maps.reclaim.city/gtfs/{feed_id}.zip` (routes, stops, trips, stop_times, calendars, shapes).
   * **Live VehiclePositions:** `https://maps.reclaim.city/{rt_net}/rt/vehicle_positions.json` (Chennai MTC, APSRTC, TGSRTC, Delhi, Mumbai, Bengaluru, OSRTC, Chandigarh Tricity, Haryana, Ahmedabad).
2. **OpenStreetMap Nominatim Geocoding (`https://nominatim.openstreetmap.org/search`):**
   * Resolves Indian localities & districts (e.g., `"Hastampatti, Salem"`) and maps them to the nearest GTFS bus hubs.

## 2. Backend Validation Pipeline
All live GPS data passes through `app/gps_validator.py` using **Pydantic v2**:
1. **Source Allowlist:** Only approved GTFS-Realtime `VehiclePositions` feeds.
2. **Freshness Check:** Rejects missing, future-dated (> 60s), or stale (> 300s / 5 minutes) GPS timestamps.
3. **Coordinate Bounds:** Rejects `(0, 0)` and out-of-range coordinates.
4. **Deduplication:** Keeps the newest fix per `vehicle_id` and assigns state-specific map colors.

## 3. Z Transit REST API (`/api/v1/*`)
Running on `http://localhost:8001` (Interactive Swagger UI at `http://localhost:8001/docs`):

* `GET /api/v1/india/feeds` — List all 80 India bus feeds, states, state colors, and cache status.
* `POST /api/v1/india/ingest/{feed_id}` — Download & index any Indian state/city GTFS feed on demand.
* `GET /api/v1/geocode?q=Hastampatti, Salem` — Locality geocoding + nearest bus stand resolution.
* `GET /api/v1/routes?state=Tamil Nadu&network=all&q=Salem` — Search routes across a network, state, or All India.
* `GET /api/v1/routes/{route_id}?network=tnstc&direction=0` — Route details, ordered stops, polyline, **trips/day, operating days, and all scheduled departure timings**.
* `GET /api/v1/stops?state=Tamil Nadu&q=Salem` — Search bus stops by name or coordinates across India.
* `GET /api/v1/stops/{stop_id}/departures?network=mtc` — Scheduled departures at a stop.
* `GET /api/v1/journeys?from_stop_id=...&to_stop_id=...&from_feed=...&to_feed=...` — Intra-city, inter-district, and state-to-state journey planner.
* `GET /api/v1/vehicles/live?state=All India` — All-India state-colored verified live GPS positions.
