const rawApiBase = (import.meta.env.VITE_API_BASE || "http://localhost:8001/api/v1").trim().replace(/\/+$/, "");
const withScheme = /^https?:\/\//i.test(rawApiBase)
  ? rawApiBase
  : rawApiBase.startsWith("localhost") || rawApiBase.startsWith("127.")
    ? `http://${rawApiBase}`
    : `https://${rawApiBase}`;
const API_BASE = withScheme.endsWith("/api/v1") ? withScheme : `${withScheme}/api/v1`;

export interface IndiaFeed {
  feed_id: string;
  name: string;
  state: string;
  city: string;
  has_realtime: boolean;
  state_color: string;
  is_cached: boolean;
  routes_count: number;
  stops_count: number;
}

export interface DistrictEntry {
  label: string;
  feed_id: string;
  query: string;
  lat?: number;
  lon?: number;
  is_cached: boolean;
  kind: "feed" | "district";
}

export interface IndiaFeedsResponse {
  count: number;
  states: string[];
  state_colors: Record<string, string>;
  state_centers: Record<string, [number, number, number]>;
  districts_by_state: Record<string, DistrictEntry[]>;
  feeds: IndiaFeed[];
}

export interface RouteSummary {
  feed_id: string;
  state?: string;
  network_name?: string;
  route_id: string;
  route_short_name: string;
  route_long_name: string;
  route_type: number;
  mode_label?: string;
  agency_id?: string;
  from_stop_name?: string;
  to_stop_name?: string;
  distance_km?: number;
  estimated_duration_min?: number;
  fare_amount?: number;
  fare_currency?: string;
  fare_label?: string;
  fare_source?: string;
  fare_tiers?: Record<string, number>;
  women_free_eligible?: boolean;
  has_realtime?: boolean;
}

export interface OrderedStop {
  stop_sequence: number;
  stop_id: string;
  stop_name: string;
  stop_lat: number;
  stop_lon: number;
  arrival_time?: string;
  departure_time?: string;
}

export interface RouteScheduleSummary {
  trips_per_day: number;
  operating_days: string[];
  first_departure?: string;
  last_departure?: string;
  departures: string[];
}

export interface RouteDetail {
  feed_id: string;
  route: RouteSummary;
  trip_id?: string;
  trip_headsign?: string;
  distance_km?: number;
  estimated_duration_min?: number;
  stops: OrderedStop[];
  shape: [number, number][];
  schedule?: RouteScheduleSummary;
}

export interface StopSummary {
  feed_id: string;
  state?: string;
  network_name?: string;
  stop_id: string;
  stop_code?: string;
  stop_name: string;
  stop_lat: number;
  stop_lon: number;
  distance_km?: number;
}

export interface GeocodeSuggestion {
  display_name: string;
  short_name: string;
  state?: string;
  district?: string;
  lat: number;
  lon: number;
  nearest_stop?: StopSummary;
}

export interface SuggestItem {
  label: string;
  clean_name: string;
  stop_id?: string;
  feed_id?: string;
  state?: string;
  category: string;
}

export interface SuggestResponse {
  query: string;
  did_you_mean?: string;
  corrected_query?: string;
  items: SuggestItem[];
}

export interface DepartureItem {
  feed_id: string;
  trip_id: string;
  route_id: string;
  route_short_name: string;
  route_long_name: string;
  trip_headsign?: string;
  departure_time: string;
}

export interface AccessTransportOption {
  mode: string;
  distance_km: number;
  duration_min: number;
  fare_display: string;
  route_short_name?: string;
  board_stop_name?: string;
  next_departures: string[];
  note?: string;
}

export interface StopAccessPlan {
  stop_id: string;
  stop_name: string;
  feed_id: string;
  stop_lat: number;
  stop_lon: number;
  user_lat: number;
  user_lon: number;
  distance_km: number;
  walk_duration_min: number;
  auto_duration_min: number;
  shape: [number, number][];
  transports: AccessTransportOption[];
  next_stop_departures: DepartureItem[];
}

export interface JourneyLeg {
  feed_id: string;
  network_name?: string;
  state?: string;
  route_id: string;
  route_short_name: string;
  route_long_name: string;
  route_type?: number;
  mode_label?: string;
  from_stop_id: string;
  from_stop_name: string;
  to_stop_id: string;
  to_stop_name: string;
  departure_time: string;
  arrival_time: string;
  stops_count: number;
  distance_km: number;
  estimated_duration_min: number;
  fare_amount?: number;
  fare_currency?: string;
  fare_label?: string;
  fare_source?: string;
  fare_tiers?: Record<string, number>;
  women_free_eligible?: boolean;
  has_realtime?: boolean;
  stops?: OrderedStop[];
  shape: [number, number][];
}

export interface JourneyOption {
  type: string;
  transfers_count: number;
  is_best?: boolean;
  transport_modes?: string[];
  fare_amount?: number;
  fare_currency?: string;
  fare_label?: string;
  fare_source?: string;
  fare_tiers?: Record<string, number>;
  women_free_eligible?: boolean;
  has_live_tracking?: boolean;
  total_stops: number;
  total_distance_km: number;
  estimated_duration_min: number;
  summary?: string;
  legs: JourneyLeg[];
}

export interface LiveVehicle {
  feed_id: string;
  state: string;
  state_color: string;
  network_name: string;
  vehicle_id: string;
  route_id?: string;
  trip_id?: string;
  lat: number;
  lon: number;
  bearing?: number;
  speed?: number;
  distance_km?: number;
  gps_timestamp: number;
  updated_at_iso: string;
  status: string;
}

export interface StateLiveCount {
  state: string;
  feed_id: string;
  network_name: string;
  color: string;
  verified_count: number;
  total_received: number;
  rejected_stale: number;
  feed_ok: boolean;
}

export interface LiveVehiclesResponse {
  network: string;
  feed_status: "LIVE_VERIFIED" | "FEED_UNAVAILABLE" | "STATIC_DATA_ONLY";
  message: string;
  total_received: number;
  verified_count: number;
  rejected_stale: number;
  rejected_invalid: number;
  state_breakdown: StateLiveCount[];
  vehicles: LiveVehicle[];
}

export interface RouteSearchParams {
  q?: string;
  state?: string;
  network?: string;
  district?: string;
  fromQ?: string;
  toQ?: string;
  fromLat?: number;
  fromLon?: number;
}

export interface VehicleInsight {
  feed_id: string;
  vehicle_id: string;
  route_short_name?: string;
  route_long_name?: string;
  origin_stop?: string;
  destination_stop?: string;
  nearest_stop_name?: string;
  nearest_stop_lat?: number;
  nearest_stop_lon?: number;
  nearest_stop_distance_km?: number;
  next_stop_name?: string;
  next_stop_distance_km?: number;
  direction_label?: string;
  bearing?: number;
}

export interface LiveVehicleParams {
  state?: string;
  network?: string;
  lat?: number;
  lon?: number;
  radiusKm?: number;
  q?: string;
}

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  const isGet = !init?.method || init.method.toUpperCase() === "GET";
  const maxAttempts = isGet ? 3 : 1;
  let lastErr: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(`${API_BASE}${path}`, init);
      if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, attempt * 2500));
        continue;
      }
      if (!res.ok) {
        throw new Error(`API error ${res.status}: ${await res.text()}`);
      }
      return res.json();
    } catch (err) {
      lastErr = err;
      const isNetworkErr = err instanceof TypeError;
      if (isNetworkErr && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, attempt * 2500));
        continue;
      }
      if (isNetworkErr) {
        throw new Error(
          `Unable to reach ZTransit backend (${API_BASE}). If hosted on Render Free tier, the backend may still be waking up (~30-45s) or indexing a heavy GTFS archive—please wait a moment and retry.`
        );
      }
      throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Failed to reach ZTransit API");
}

export const api = {
  getIndiaFeeds: () => fetchJson<IndiaFeedsResponse>("/india/feeds"),
  suggestPlaces: (q: string, state?: string, network = "all", mode: "routes" | "journey" = "routes", limit = 12) => {
    const params = new URLSearchParams({ q, network, mode, limit: String(limit) });
    if (state && state !== "All India") params.set("state", state);
    return fetchJson<SuggestResponse>(`/suggest?${params.toString()}`);
  },
  ingestFeed: (feedId: string) =>
    fetchJson<{ ok: boolean; feed_id: string; size_mb: number }>(`/india/ingest/${encodeURIComponent(feedId)}`, {
      method: "POST",
    }),
  geocodePlace: (q: string, state?: string) => {
    const params = new URLSearchParams({ q });
    if (state && state !== "All India") params.set("state", state);
    return fetchJson<GeocodeSuggestion[]>(`/geocode?${params.toString()}`);
  },
  searchRoutes: ({
    q = "",
    state,
    network = "all",
    district,
    fromQ,
    toQ,
    fromLat,
    fromLon,
  }: RouteSearchParams) => {
    const params = new URLSearchParams({ network, q, limit: "50" });
    if (state && state !== "All India") params.set("state", state);
    if (district) params.set("district", district);
    if (fromQ) params.set("from_q", fromQ);
    if (toQ) params.set("to_q", toQ);
    if (fromLat !== undefined && fromLon !== undefined) {
      params.set("from_lat", String(fromLat));
      params.set("from_lon", String(fromLon));
    }
    return fetchJson<RouteSummary[]>(`/routes?${params.toString()}`);
  },
  getRouteDetail: (routeId: string, network = "mtc", direction = 0) =>
    fetchJson<RouteDetail>(`/routes/${encodeURIComponent(routeId)}?network=${encodeURIComponent(network)}&direction=${direction}`),
  searchStops: (q: string, state?: string, network = "all", lat?: number, lon?: number) => {
    const params = new URLSearchParams({ network, q, limit: "35" });
    if (state && state !== "All India") params.set("state", state);
    if (lat !== undefined && lon !== undefined) {
      params.set("lat", String(lat));
      params.set("lon", String(lon));
    }
    return fetchJson<StopSummary[]>(`/stops?${params.toString()}`);
  },
  getStopDepartures: (stopId: string, network = "mtc", afterTime?: string) => {
    const params = new URLSearchParams({ network, limit: "40" });
    if (afterTime) params.set("after_time", afterTime);
    return fetchJson<DepartureItem[]>(`/stops/${encodeURIComponent(stopId)}/departures?${params.toString()}`);
  },
  getStopAccessPlan: (stopId: string, feedId: string, userLat: number, userLon: number) => {
    const params = new URLSearchParams({
      feed_id: feedId,
      user_lat: String(userLat),
      user_lon: String(userLon),
    });
    return fetchJson<StopAccessPlan>(`/stops/${encodeURIComponent(stopId)}/access-plan?${params.toString()}`);
  },
  planJourney: (fromStopId: string, toStopId: string, fromFeed = "mtc", toFeed = "mtc", maxTransfers = 5) =>
    fetchJson<JourneyOption[]>(
      `/journeys?from_stop_id=${encodeURIComponent(fromStopId)}&to_stop_id=${encodeURIComponent(toStopId)}&from_feed=${encodeURIComponent(fromFeed)}&to_feed=${encodeURIComponent(toFeed)}&max_transfers=${maxTransfers}`
    ),
  searchJourneyByQuery: ({
    fromQ,
    toQ,
    fromLat,
    fromLon,
    state,
    network = "all",
    maxTransfers = 5,
  }: {
    fromQ?: string;
    toQ: string;
    fromLat?: number;
    fromLon?: number;
    state?: string;
    network?: string;
    maxTransfers?: number;
  }) => {
    const params = new URLSearchParams({
      to_q: toQ,
      network,
      max_transfers: String(maxTransfers),
      limit: "12",
    });
    if (fromQ) params.set("from_q", fromQ);
    if (state && state !== "All India") params.set("state", state);
    if (fromLat !== undefined && fromLon !== undefined) {
      params.set("from_lat", String(fromLat));
      params.set("from_lon", String(fromLon));
    }
    return fetchJson<JourneyOption[]>(`/journeys/by-query?${params.toString()}`);
  },
  getLiveVehicles: ({ state, network = "all", lat, lon, radiusKm, q }: LiveVehicleParams = {}) => {
    const params = new URLSearchParams({ network });
    if (state && state !== "All India") params.set("state", state);
    if (lat !== undefined && lon !== undefined) {
      params.set("lat", String(lat));
      params.set("lon", String(lon));
      if (radiusKm !== undefined) params.set("radius_km", String(radiusKm));
    }
    if (q) params.set("q", q);
    return fetchJson<LiveVehiclesResponse>(`/vehicles/live?${params.toString()}`);
  },
  inspectVehicle: (v: LiveVehicle) => {
    const params = new URLSearchParams({
      feed_id: v.feed_id,
      vehicle_id: v.vehicle_id,
      lat: String(v.lat),
      lon: String(v.lon),
    });
    if (v.route_id) params.set("route_id", v.route_id);
    if (v.trip_id) params.set("trip_id", v.trip_id);
    if (v.bearing !== undefined && v.bearing !== null) params.set("bearing", String(v.bearing));
    return fetchJson<VehicleInsight>(`/vehicles/inspect?${params.toString()}`);
  },
};
