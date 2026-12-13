from typing import Dict, List, Optional
from pydantic import BaseModel, Field


class CityNetwork(BaseModel):
    feed_id: str
    network_name: str
    state: Optional[str] = None
    city: Optional[str] = None
    has_realtime: bool = False
    realtime_network_id: Optional[str] = None
    state_color: str = "#2563eb"
    is_cached: bool = False


class RouteSummary(BaseModel):
    feed_id: str = "mtc"
    state: Optional[str] = None
    network_name: Optional[str] = None
    route_id: str
    route_short_name: str
    route_long_name: str
    route_type: int = 3
    mode_label: str = "Bus"
    agency_id: Optional[str] = None
    from_stop_name: Optional[str] = None
    to_stop_name: Optional[str] = None
    distance_km: Optional[float] = None
    estimated_duration_min: Optional[int] = None
    fare_amount: Optional[float] = None
    fare_currency: Optional[str] = None
    fare_label: Optional[str] = None
    fare_source: Optional[str] = None
    fare_tiers: Optional[Dict[str, int]] = None
    women_free_eligible: bool = False
    has_realtime: bool = False


class StopSummary(BaseModel):
    feed_id: str = "mtc"
    state: Optional[str] = None
    network_name: Optional[str] = None
    stop_id: str
    stop_code: Optional[str] = None
    stop_name: str
    stop_lat: float
    stop_lon: float
    distance_km: Optional[float] = None


class OrderedStop(BaseModel):
    stop_sequence: int
    stop_id: str
    stop_name: str
    stop_lat: float
    stop_lon: float
    arrival_time: Optional[str] = None
    departure_time: Optional[str] = None


class RouteScheduleSummary(BaseModel):
    trips_per_day: int = 0
    operating_days: List[str] = Field(default_factory=list)
    first_departure: Optional[str] = None
    last_departure: Optional[str] = None
    departures: List[str] = Field(default_factory=list)


class RouteDetail(BaseModel):
    feed_id: str = "mtc"
    route: RouteSummary
    trip_id: Optional[str] = None
    trip_headsign: Optional[str] = None
    distance_km: Optional[float] = None
    estimated_duration_min: Optional[int] = None
    stops: List[OrderedStop] = Field(default_factory=list)
    shape: List[List[float]] = Field(default_factory=list, description="List of [lon, lat] pairs")
    schedule: Optional[RouteScheduleSummary] = None


class DepartureItem(BaseModel):
    feed_id: str = "mtc"
    trip_id: str
    route_id: str
    route_short_name: str
    route_long_name: str
    trip_headsign: Optional[str] = None
    departure_time: str


class JourneyLeg(BaseModel):
    feed_id: str = "mtc"
    network_name: Optional[str] = None
    state: Optional[str] = None
    route_id: str
    route_short_name: str
    route_long_name: str
    route_type: int = 3
    mode_label: str = "Bus"
    from_stop_id: str
    from_stop_name: str
    to_stop_id: str
    to_stop_name: str
    departure_time: str
    arrival_time: str
    stops_count: int
    distance_km: float = 0.0
    estimated_duration_min: int = 0
    fare_amount: Optional[float] = None
    fare_currency: Optional[str] = None
    fare_label: Optional[str] = None
    fare_source: Optional[str] = None
    fare_tiers: Optional[Dict[str, int]] = None
    women_free_eligible: bool = False
    has_realtime: bool = False
    stops: List[OrderedStop] = Field(default_factory=list)
    shape: List[List[float]] = Field(default_factory=list)


class JourneyOption(BaseModel):
    type: str = Field(description="'direct', 'transfer', or 'interstate'")
    transfers_count: int = 0
    is_best: bool = False
    transport_modes: List[str] = Field(default_factory=list)
    fare_amount: Optional[float] = None
    fare_currency: Optional[str] = None
    fare_label: str = "Fare calculated per Govt. tariff"
    fare_source: Optional[str] = None
    fare_tiers: Optional[Dict[str, int]] = None
    women_free_eligible: bool = False
    has_live_tracking: bool = False
    total_stops: int
    total_distance_km: float = 0.0
    estimated_duration_min: int = 0
    summary: Optional[str] = None
    legs: List[JourneyLeg]


class LiveVehicle(BaseModel):
    feed_id: str
    state: str
    state_color: str
    network_name: str
    vehicle_id: str
    route_id: Optional[str] = None
    trip_id: Optional[str] = None
    lat: float
    lon: float
    bearing: Optional[float] = None
    speed: Optional[float] = None
    distance_km: Optional[float] = None
    gps_timestamp: int
    updated_at_iso: str
    status: str = "LIVE_VERIFIED"


class StateLiveCount(BaseModel):
    state: str
    feed_id: str
    network_name: str
    color: str
    verified_count: int
    total_received: int
    rejected_stale: int
    feed_ok: bool


class LiveVehiclesResponse(BaseModel):
    network: str
    feed_status: str = Field(description="'LIVE_VERIFIED', 'FEED_UNAVAILABLE', or 'STATIC_DATA_ONLY'")
    message: str
    total_received: int = 0
    verified_count: int = 0
    rejected_stale: int = 0
    rejected_invalid: int = 0
    state_breakdown: List[StateLiveCount] = Field(default_factory=list)
    vehicles: List[LiveVehicle] = Field(default_factory=list)


class NetworkStatus(BaseModel):
    network: str
    static_available: bool
    realtime_available: bool
    feed_ok: bool
    vehicles_reported: int = 0
    newest_fix_age_s: Optional[int] = None
    static_feed_version: Optional[str] = None


class VehicleInsightResponse(BaseModel):
    feed_id: str
    vehicle_id: str
    route_short_name: Optional[str] = None
    route_long_name: Optional[str] = None
    origin_stop: Optional[str] = None
    destination_stop: Optional[str] = None
    nearest_stop_name: Optional[str] = None
    nearest_stop_lat: Optional[float] = None
    nearest_stop_lon: Optional[float] = None
    nearest_stop_distance_km: Optional[float] = None
    next_stop_name: Optional[str] = None
    next_stop_distance_km: Optional[float] = None
    direction_label: Optional[str] = None
    bearing: Optional[float] = None


class GeocodeSuggestion(BaseModel):
    display_name: str
    short_name: str
    state: Optional[str] = None
    district: Optional[str] = None
    lat: float
    lon: float
    nearest_stop: Optional[StopSummary] = None


class SuggestItem(BaseModel):
    label: str
    clean_name: str
    stop_id: Optional[str] = None
    feed_id: Optional[str] = None
    state: Optional[str] = None
    category: str = "Primary Hub"


class SuggestResponse(BaseModel):
    query: str
    did_you_mean: Optional[str] = None
    corrected_query: Optional[str] = None
    items: List[SuggestItem] = Field(default_factory=list)


class AccessTransportOption(BaseModel):
    mode: str
    distance_km: float
    duration_min: int
    fare_display: str
    route_short_name: Optional[str] = None
    board_stop_name: Optional[str] = None
    next_departures: List[str] = Field(default_factory=list)
    note: Optional[str] = None


class StopAccessPlan(BaseModel):
    stop_id: str
    stop_name: str
    feed_id: str
    stop_lat: float
    stop_lon: float
    user_lat: float
    user_lon: float
    distance_km: float
    walk_duration_min: int
    auto_duration_min: int
    shape: List[List[float]] = Field(default_factory=list)
    transports: List[AccessTransportOption] = Field(default_factory=list)
    next_stop_departures: List[DepartureItem] = Field(default_factory=list)
