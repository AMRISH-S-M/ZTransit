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
    agency_id: Optional[str] = None
    from_stop_name: Optional[str] = None
    to_stop_name: Optional[str] = None
    distance_km: Optional[float] = None
    estimated_duration_min: Optional[int] = None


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
    from_stop_id: str
    from_stop_name: str
    to_stop_id: str
    to_stop_name: str
    departure_time: str
    arrival_time: str
    stops_count: int
    distance_km: float = 0.0
    estimated_duration_min: int = 0
    shape: List[List[float]] = Field(default_factory=list)


class JourneyOption(BaseModel):
    type: str = Field(description="'direct', 'transfer', or 'interstate'")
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


class GeocodeSuggestion(BaseModel):
    display_name: str
    short_name: str
    state: Optional[str] = None
    district: Optional[str] = None
    lat: float
    lon: float
    nearest_stop: Optional[StopSummary] = None
