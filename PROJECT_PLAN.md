# Z Transit — Public Transport Application Plan

## 1. Overview & Opening Experience
**Z Transit** is a bus-first public transport application for India-wide bus discovery and journey planning, with **Chennai Metropolitan Transport Corporation (MTC)** as the first detailed implementation.

* **Opening / Splash Screen:**
  * Centered interactive **Z Transit** logo.
  * 3D-style animated bus loading bar progressing to `100%` while initial network metadata loads.

---

## 2. Core Application Modules (5 Modules)

### Module 1: Route Search
* **Purpose:** Search bus routes by route number, route name, or agency.
* **Data Used:** GTFS `routes.txt`, `agency.txt`.
* **Behavior:** Displays matching routes, route type, agency, and quick links to route details and live map.

### Module 2: Stop Discovery
* **Purpose:** Search bus stops by name and discover nearby stops.
* **Data Used:** GTFS `stops.txt` + PostGIS spatial queries.
* **Behavior:** Shows stop names, coordinates, stop IDs, and routes serving each stop.

### Module 3: Schedules
* **Purpose:** Inspect a route's stop sequence, operating days, and published departure times.
* **Data Used:** GTFS `trips.txt`, `stop_times.txt`, `calendar.txt`, `calendar_dates.txt`, `shapes.txt`.
* **Behavior:** Displays ordered stops along the route, scheduled arrival/departure times, and service calendar/exceptions.

### Module 4: Journey Planner
* **Purpose:** Plan trips from an origin to a destination.
* **MVP Behavior:** GTFS-based origin-to-destination stop/route matching (direct and transfer-aware) with a clearly labeled **"Route Preview"** animation along the route polyline.
* **Future Phase:** Full multimodal/walking-leg routing via **OpenTripPlanner (OTP)**.

### Module 5: Live Bus Map
* **Purpose:** View verified live bus locations on an interactive map.
* **Data Used:** GTFS-Realtime `VehiclePositions` (and `TripUpdates` for predicted arrivals where available).
* **Strict Live Tracking Policy:**
  * Only valid, fresh, source-verified GPS positions are shown as live bus markers (with `"Updated at HH:MM"`).
  * Estimated, interpolated, or simulated coordinates are **never** substituted for live GPS.
  * If no verified position is available, the UI explicitly displays **"Live tracking unavailable"** (or **"Static data only"** for networks without real-time feeds).

---

## 3. Data Sources & Third-Party APIs

### Primary Data Source: Reclaim City
* **Authentication:** None required (public, read-only REST/JSON and GTFS endpoints, CORS-enabled).
* **Endpoints Used:**
  * **India Feed Catalogue:** `https://maps.reclaim.city/gtfs/feeds.json` — Lists available networks and feed metadata.
  * **Chennai MTC Static GTFS:** `https://maps.reclaim.city/gtfs/mtc.zip` — Routes, stops, trips, stop times, calendars, and shapes.
  * **Chennai MTC Live VehiclePositions:** `https://maps.reclaim.city/mapsv2/rt/vehicle_positions.json` — Live bus GPS coordinates.
  * **Chennai MTC TripUpdates:** `https://maps.reclaim.city/mapsv2/rt/trip_updates.json` — Predicted stop arrivals/delays.
  * **Chennai MTC Feed Status:** `https://maps.reclaim.city/mapsv2/rt/status.json` — Upstream feed health, vehicle counts, and fix age.
* **Backend Adapter Pattern:** The frontend never calls Reclaim City directly. All upstream calls go through our FastAPI **Reclaim City Adapter**, which normalizes data into our internal schema.

### API Documentation (Requirement 5)
* **Interactive Docs:** Auto-generated OpenAPI / Swagger UI at `/docs` via FastAPI.
* **Integration Guide:** A dedicated `API_DOCUMENTATION.md` documenting Reclaim City's endpoints, request parameters, response schemas, and our internal `/api/v1/*` endpoints.

---

## 4. Data Validation (The Validator)

1. **Schema & Payload Validation — Pydantic v2 (FastAPI):**
   * Strictly validates all incoming GTFS-Realtime JSON payloads, query parameters, and outgoing API responses.
2. **Live GPS Verification Pipeline (Custom Backend Validator):**
   * **Source Allowlist:** Accepts positions only from approved GTFS-Realtime `VehiclePositions` feeds.
   * **Timestamp & Freshness Check:** Rejects missing, future-dated, or stale GPS fixes older than **5 minutes** (configurable).
   * **Coordinate Bounds Check:** Rejects invalid lat/lng values (e.g., `(0, 0)` or out-of-range coordinates).
   * **Vehicle Deduplication:** Deduplicates repeated records by stable vehicle ID.
   * **Feed Health Check:** Monitors `status.json`; if the upstream feed is unhealthy, suppresses live markers and reports `"Live tracking unavailable"`.

---

## 5. Technology Stack

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Frontend** | React + TypeScript + Vite | Fast, type-safe single-page application |
| **UI & Styling** | Tailwind CSS + `shadcn/ui` | Responsive, accessible UI components |
| **Map Renderer** | MapLibre GL JS | Interactive vector map, route polylines, stop & bus markers |
| **Map Tiles** | Public OSM-derived vector tiles (e.g., OpenFreeMap) | Free, no-API-key base map for MVP |
| **Backend API** | Python + FastAPI | REST API, Reclaim City adapter, GTFS ingestion |
| **Validator** | Pydantic v2 + Custom GPS Pipeline | Schema validation & strict live GPS verification |
| **Database** | Neon (Cloud PostgreSQL + PostGIS) | Normalized GTFS storage & spatial stop queries |
| **Journey Routing** | Custom GTFS router (MVP) → OpenTripPlanner (Phase 2) | Origin-to-destination trip planning |

---

## 6. Phase-by-Phase Implementation Plan

| Phase | Scope | Deliverables & Exit Criteria |
| :--- | :--- | :--- |
| **Phase 1: Infrastructure & Repo Setup** | Neon project + GitHub repo + `d:\ZTransit` scaffolding | Cloud Neon PostgreSQL/PostGIS project linked (`young-breeze-17285053`), schema applied, GitHub repo connected (`AMRISH-S-M/ZTransit`), `backend/` (FastAPI) and `frontend/` (React + Vite) initialized. |
| **Phase 2: GTFS Ingestion & Normalization** | Reclaim City Adapter + MTC GTFS importer | `feeds.json` and `mtc.zip` downloaded, parsed, and stored in Neon (`agencies`, `routes`, `stops`, `trips`, `stop_times`, `calendar`, `shapes`). |
| **Phase 3: Backend REST API & Live GPS Validator** | FastAPI endpoints + Pydantic v2 + GPS Verification Pipeline | `/api/v1/cities`, `/routes`, `/stops`, `/departures`, `/journeys`, `/vehicles/live`, `/networks/{id}/status` working with Swagger `/docs` and `API_DOCUMENTATION.md`. |
| **Phase 4: Frontend Shell & 3D Bus Splash** | Z Transit branding, 3D bus loading animation, 5-module navigation | Interactive centered Z Transit logo with 3D-style bus progress to 100%, responsive modern UI (no plain black screens), and MapLibre GL JS base map. |
| **Phase 5: Core 5 Modules Integration** | Route Search, Stop Discovery, Schedules, Journey Planner, Live Bus Map | All 5 modules wired to live FastAPI endpoints, route polylines & stop markers on MapLibre, strict `"Live tracking unavailable"` handling, and Route Preview animation. |
| **Phase 6: Verification & Polish** | End-to-end testing, API doc verification, GitHub push | All endpoints, GPS freshness/bounds checks, and UI flows verified; final commit pushed to GitHub. |
