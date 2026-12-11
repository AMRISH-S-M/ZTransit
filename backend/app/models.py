from typing import List, Optional
from pydantic import BaseModel, Field


class CityNetwork(BaseModel):
    feed_id: str
    network_name: str
    state: Optional[str] = None
    city: Optional[str] = None
    has_realtime: bool = False
    realtime_network_id: Optional[str] = None


class RouteSummary(BaseModel):
    route_id: str
    route_short_name: str
    route_long_name: str
    route_type: int = 3
    agency_id: Optional[str] = None


class StopSummary(BaseModel):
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


class RouteDetail(BaseModel):
    route: RouteSummary
    trip_id: Optional[str] = None
    trip_headsign: Optional[str] = None
    stops: List[OrderedStop] = Field(default_factory=list)
    shape: List[List[float]] = Field(default_factory=list, description="List of [lon, lat] pairs")


class DepartureItem(BaseModel):
    trip_id: str
    route_id: str
    route_short_name: str
    route_long_name: str
    trip_headsign: Optional[str] = None
    departure_time: str


class JourneyLeg(BaseModel):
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
    shape: List[List[float]] = Field(default_factory=list)


class JourneyOption(BaseModel):
    type: str = Field(description="'direct' or 'transfer'")
    total_stops: int
    legs: List[JourneyLeg]


class LiveVehicle(BaseModel):
    vehicle_id: str
    route_id: Optional[str] = None
    trip_id: Optional[str] = None
    lat: float
    lon: float
    bearing: Optional[float] = None
    speed: Optional[float] = None
    gps_timestamp: int
    updated_at_iso: str
    status: str = "LIVE_VERIFIED"


class LiveVehiclesResponse(BaseModel):
    network: str
    feed_status: str = Field(description="'LIVE_VERIFIED', 'FEED_UNAVAILABLE', or 'STATIC_DATA_ONLY'")
    message: str
    total_received: int = 0
    verified_count: int = 0
    rejected_stale: int = 0
    rejected_invalid: int = 0
    vehicles: List[LiveVehicle] = Field(default_factory=list)


class NetworkStatus(BaseModel):
    network: str
    static_available: bool
    realtime_available: bool
    feed_ok: bool
    vehicles_reported: int = 0
    newest_fix_age_s: Optional[int] = None
    static_feed_version: Optional[str] = None
