const API_BASE = "http://localhost:8000/api/v1";

export interface CityNetwork {
  feed_id: string;
  network_name: string;
  state?: string;
  city?: string;
  has_realtime: boolean;
  realtime_network_id?: string;
}

export interface RouteSummary {
  route_id: string;
  route_short_name: string;
  route_long_name: string;
  route_type: number;
  agency_id?: string;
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

export interface RouteDetail {
  route: RouteSummary;
  trip_id?: string;
  trip_headsign?: string;
  stops: OrderedStop[];
  shape: [number, number][];
}

export interface StopSummary {
  stop_id: string;
  stop_code?: string;
  stop_name: string;
  stop_lat: number;
  stop_lon: number;
  distance_km?: number;
}

export interface DepartureItem {
  trip_id: string;
  route_id: string;
  route_short_name: string;
  route_long_name: string;
  trip_headsign?: string;
  departure_time: string;
}

export interface JourneyLeg {
  route_id: string;
  route_short_name: string;
  route_long_name: string;
  from_stop_id: string;
  from_stop_name: string;
  to_stop_id: string;
  to_stop_name: string;
  departure_time: string;
  arrival_time: string;
  stops_count: number;
  shape: [number, number][];
}

export interface JourneyOption {
  type: string;
  total_stops: number;
  legs: JourneyLeg[];
}

export interface LiveVehicle {
  vehicle_id: string;
  route_id?: string;
  trip_id?: string;
  lat: number;
  lon: number;
  bearing?: number;
  speed?: number;
  gps_timestamp: number;
  updated_at_iso: string;
  status: string;
}

export interface LiveVehiclesResponse {
  network: string;
  feed_status: "LIVE_VERIFIED" | "FEED_UNAVAILABLE" | "STATIC_DATA_ONLY";
  message: string;
  total_received: number;
  verified_count: number;
  rejected_stale: number;
  rejected_invalid: number;
  vehicles: LiveVehicle[];
}

export interface NetworkStatus {
  network: string;
  static_available: boolean;
  realtime_available: boolean;
  feed_ok: boolean;
  vehicles_reported: number;
  newest_fix_age_s?: number;
  static_feed_version?: string;
}

async function fetchJson<T>(path: string): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`);
  if (!res.ok) {
    throw new Error(`API error ${res.status}: ${await res.text()}`);
  }
  return res.json();
}

export const api = {
  getCities: () => fetchJson<CityNetwork[]>("/cities"),
  getNetworkStatus: (network = "mtc") => fetchJson<NetworkStatus>(`/networks/${network}/status`),
  searchRoutes: (q: string, network = "mtc") =>
    fetchJson<RouteSummary[]>(`/routes?network=${network}&q=${encodeURIComponent(q)}&limit=40`),
  getRouteDetail: (routeId: string, direction = 0, network = "mtc") =>
    fetchJson<RouteDetail>(`/routes/${encodeURIComponent(routeId)}?network=${network}&direction=${direction}`),
  searchStops: (q: string, network = "mtc", lat?: number, lon?: number) => {
    const params = new URLSearchParams({ network, q, limit: "30" });
    if (lat !== undefined && lon !== undefined) {
      params.set("lat", String(lat));
      params.set("lon", String(lon));
    }
    return fetchJson<StopSummary[]>(`/stops?${params.toString()}`);
  },
  getStopDepartures: (stopId: string, afterTime?: string, network = "mtc") => {
    const params = new URLSearchParams({ network, limit: "40" });
    if (afterTime) params.set("after_time", afterTime);
    return fetchJson<DepartureItem[]>(`/stops/${encodeURIComponent(stopId)}/departures?${params.toString()}`);
  },
  planJourney: (fromStopId: string, toStopId: string, network = "mtc") =>
    fetchJson<JourneyOption[]>(
      `/journeys?network=${network}&from_stop_id=${encodeURIComponent(fromStopId)}&to_stop_id=${encodeURIComponent(toStopId)}`
    ),
  getLiveVehicles: (network = "mtc") =>
    fetchJson<LiveVehiclesResponse>(`/vehicles/live?network=${network}`),
};
