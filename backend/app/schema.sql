-- Z Transit GTFS Normalized Schema (PostgreSQL / Neon)

CREATE TABLE IF NOT EXISTS feeds (
    feed_id TEXT PRIMARY KEY,
    network_name TEXT NOT NULL,
    state TEXT,
    city TEXT,
    gtfs_url TEXT NOT NULL,
    has_realtime BOOLEAN DEFAULT FALSE,
    realtime_network_id TEXT,
    last_ingested_at TIMESTAMPTZ DEFAULT NOW(),
    source_notes TEXT
);

CREATE TABLE IF NOT EXISTS agencies (
    feed_id TEXT NOT NULL,
    agency_id TEXT NOT NULL,
    agency_name TEXT NOT NULL,
    agency_url TEXT,
    agency_timezone TEXT,
    PRIMARY KEY (feed_id, agency_id)
);

CREATE TABLE IF NOT EXISTS routes (
    feed_id TEXT NOT NULL,
    route_id TEXT NOT NULL,
    agency_id TEXT,
    route_short_name TEXT,
    route_long_name TEXT,
    route_desc TEXT,
    route_type INTEGER,
    PRIMARY KEY (feed_id, route_id)
);

CREATE INDEX IF NOT EXISTS idx_routes_short_name ON routes (feed_id, route_short_name);
CREATE INDEX IF NOT EXISTS idx_routes_long_name ON routes (feed_id, route_long_name);

CREATE TABLE IF NOT EXISTS stops (
    feed_id TEXT NOT NULL,
    stop_id TEXT NOT NULL,
    stop_code TEXT,
    stop_name TEXT NOT NULL,
    stop_lat DOUBLE PRECISION NOT NULL,
    stop_lon DOUBLE PRECISION NOT NULL,
    PRIMARY KEY (feed_id, stop_id)
);

CREATE INDEX IF NOT EXISTS idx_stops_name ON stops (feed_id, stop_name);
CREATE INDEX IF NOT EXISTS idx_stops_lat_lon ON stops (feed_id, stop_lat, stop_lon);

CREATE TABLE IF NOT EXISTS calendar (
    feed_id TEXT NOT NULL,
    service_id TEXT NOT NULL,
    monday INTEGER,
    tuesday INTEGER,
    wednesday INTEGER,
    thursday INTEGER,
    friday INTEGER,
    saturday INTEGER,
    sunday INTEGER,
    start_date TEXT,
    end_date TEXT,
    PRIMARY KEY (feed_id, service_id)
);

CREATE TABLE IF NOT EXISTS trips (
    feed_id TEXT NOT NULL,
    trip_id TEXT NOT NULL,
    route_id TEXT NOT NULL,
    service_id TEXT,
    trip_headsign TEXT,
    direction_id INTEGER,
    shape_id TEXT,
    PRIMARY KEY (feed_id, trip_id)
);

CREATE INDEX IF NOT EXISTS idx_trips_route ON trips (feed_id, route_id);

CREATE TABLE IF NOT EXISTS stop_times (
    feed_id TEXT NOT NULL,
    trip_id TEXT NOT NULL,
    arrival_time TEXT,
    departure_time TEXT,
    stop_id TEXT NOT NULL,
    stop_sequence INTEGER NOT NULL,
    PRIMARY KEY (feed_id, trip_id, stop_sequence)
);

CREATE INDEX IF NOT EXISTS idx_stop_times_stop ON stop_times (feed_id, stop_id);

CREATE TABLE IF NOT EXISTS shapes (
    feed_id TEXT NOT NULL,
    shape_id TEXT NOT NULL,
    shape_pt_lat DOUBLE PRECISION NOT NULL,
    shape_pt_lon DOUBLE PRECISION NOT NULL,
    shape_pt_sequence INTEGER NOT NULL,
    PRIMARY KEY (feed_id, shape_id, shape_pt_sequence)
);
