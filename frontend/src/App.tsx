import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeftRight,
  Bus,
  Clock,
  Crosshair,
  Globe2,
  Loader2,
  LocateFixed,
  MapPin,
  Navigation,
  Play,
  Radio,
  RefreshCw,
  Route as RouteIcon,
  Search,
  Sparkles,
  Square,
  Timer,
} from "lucide-react";
import {
  api,
  type DepartureItem,
  type DistrictEntry,
  type GeocodeSuggestion,
  type IndiaFeed,
  type JourneyOption,
  type LiveVehicle,
  type LiveVehiclesResponse,
  type RouteDetail,
  type RouteSummary,
  type StopSummary,
} from "./api/client";
import { SplashScreen } from "./components/SplashScreen";
import { TransitMap, type NavigationHud } from "./components/TransitMap";

type ModuleTab = "routes" | "stops" | "schedules" | "journey" | "live";

const QUICK_ROUTES = [
  { label: "Chennai → Salem", from: "Chennai", to: "Salem", q: "", state: "Tamil Nadu", feed: "tnstc" },
  { label: "Chennai 21G", from: "", to: "", q: "21G", state: "Tamil Nadu", feed: "mtc" },
  { label: "Salem → Madurai", from: "Salem", to: "Madurai", q: "", state: "Tamil Nadu", feed: "tnstc" },
  { label: "KSRTC Mysuru", from: "", to: "", q: "Mysuru", state: "Karnataka", feed: "ksrtc" },
];

function computeBearing(p1: [number, number], p2: [number, number]): number {
  const [lon1, lat1] = p1;
  const [lon2, lat2] = p2;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const y = Math.sin(dLon) * Math.cos((lat2 * Math.PI) / 180);
  const x =
    Math.cos((lat1 * Math.PI) / 180) * Math.sin((lat2 * Math.PI) / 180) -
    Math.sin((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function formatDuration(min?: number | null): string {
  if (!min || min <= 0) return "—";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function App() {
  const [showSplash, setShowSplash] = useState(true);
  const [activeTab, setActiveTab] = useState<ModuleTab>("routes");
  const [apiError, setApiError] = useState<string | null>(null);

  // All-India Catalogue & Complete State / District Directory
  const [states, setStates] = useState<string[]>(["All India", "Tamil Nadu"]);
  const [feeds, setFeeds] = useState<IndiaFeed[]>([]);
  const [stateCenters, setStateCenters] = useState<Record<string, [number, number, number]>>({});
  const [districtsByState, setDistrictsByState] = useState<Record<string, DistrictEntry[]>>({});
  const [selectedState, setSelectedState] = useState<string>("Tamil Nadu");
  const [selectedDistrictKey, setSelectedDistrictKey] = useState<string>("feed::tnstc::");
  const [selectedNetwork, setSelectedNetwork] = useState<string>("tnstc");
  const [selectedDistrictQuery, setSelectedDistrictQuery] = useState<string>("");
  const [ingestingFeed, setIngestingFeed] = useState<string | null>(null);
  const [viewportTarget, setViewportTarget] = useState<[number, number, number] | null>(null);

  // Module 1: Route Search (Source -> Dest + Live Location + Bus Number + GMap features)
  const [routeFromQuery, setRouteFromQuery] = useState("Chennai");
  const [routeToQuery, setRouteToQuery] = useState("Salem");
  const [routeFromCoords, setRouteFromCoords] = useState<{ lat: number; lon: number; label: string } | null>(null);
  const [routeQuery, setRouteQuery] = useState("");
  const [routes, setRoutes] = useState<RouteSummary[]>([]);
  const [routesLoading, setRoutesLoading] = useState(false);
  const [routesMsg, setRoutesMsg] = useState<string | null>(null);
  const [selectedRoute, setSelectedRoute] = useState<RouteDetail | null>(null);
  const [routeDirection, setRouteDirection] = useState<0 | 1>(0);
  const [routeDetailLoading, setRouteDetailLoading] = useState(false);
  const [routeLiveMsg, setRouteLiveMsg] = useState<string | null>(null);

  // Module 2: Stop Discovery
  const [stopQuery, setStopQuery] = useState("Hastampatti, Salem");
  const [stops, setStops] = useState<StopSummary[]>([]);
  const [placeSuggestions, setPlaceSuggestions] = useState<GeocodeSuggestion[]>([]);
  const [stopsLoading, setStopsLoading] = useState(false);
  const [stopMsg, setStopMsg] = useState<string | null>(null);
  const [highlightedStop, setHighlightedStop] = useState<StopSummary | null>(null);
  const [focusCenter, setFocusCenter] = useState<[number, number] | null>(null);

  // Module 3: Schedules
  const [schedMode, setSchedMode] = useState<"route" | "stop">("route");
  const [selectedStopForSched, setSelectedStopForSched] = useState<StopSummary | null>(null);
  const [departures, setDepartures] = useState<DepartureItem[]>([]);
  const [departuresLoading, setDeparturesLoading] = useState(false);
  const [upcomingOnly, setUpcomingOnly] = useState(false);

  // Module 4: All-India Journey Planner
  const [fromQuery, setFromQuery] = useState("Chennai");
  const [toQuery, setToQuery] = useState("Salem");
  const [fromSuggestions, setFromSuggestions] = useState<StopSummary[]>([]);
  const [toSuggestions, setToSuggestions] = useState<StopSummary[]>([]);
  const [fromStop, setFromStop] = useState<StopSummary | null>(null);
  const [toStop, setToStop] = useState<StopSummary | null>(null);
  const [journeys, setJourneys] = useState<JourneyOption[]>([]);
  const [journeyLoading, setJourneyLoading] = useState(false);
  const [journeyMsg, setJourneyMsg] = useState<string | null>(null);
  const [selectedJourneyIdx, setSelectedJourneyIdx] = useState<number>(0);

  // Shared GMap-style 3D Bus Preview & User Location state
  const [previewShape, setPreviewShape] = useState<[number, number][]>([]);
  const [previewPoint, setPreviewPoint] = useState<[number, number] | null>(null);
  const [previewBearing, setPreviewBearing] = useState<number>(90);
  const [previewProgressPct, setPreviewProgressPct] = useState<number>(0);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [refitTrigger, setRefitTrigger] = useState(0);
  const [userLocation, setUserLocation] = useState<{ lat: number; lon: number; label: string } | null>(null);

  // Module 5: Live Bus Map (State Colors + Nearby Buses + Track Specific Bus)
  const [liveData, setLiveData] = useState<LiveVehiclesResponse | null>(null);
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveStateFilter, setLiveStateFilter] = useState<string>("All India");
  const [liveSearchInput, setLiveSearchInput] = useState("");
  const [liveNearbyCoords, setLiveNearbyCoords] = useState<{ lat: number; lon: number; label: string } | null>(null);
  const [liveRadiusKm, setLiveRadiusKm] = useState<number>(35);
  const [trackedVehicle, setTrackedVehicle] = useState<LiveVehicle | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);

  const districtsInSelectedState = useMemo<DistrictEntry[]>(() => {
    if (selectedState === "All India") {
      return feeds.map((f) => ({
        label: `${f.name} (${f.state})`,
        feed_id: f.feed_id,
        query: "",
        lat: stateCenters[f.state]?.[1],
        lon: stateCenters[f.state]?.[0],
        is_cached: f.is_cached,
        kind: "feed" as const,
      }));
    }
    return districtsByState[selectedState] || [];
  }, [districtsByState, feeds, selectedState, stateCenters]);

  const refreshFeedsCatalogue = async (): Promise<boolean> => {
    try {
      const res = await api.getIndiaFeeds();
      setStates(res.states);
      setFeeds(res.feeds);
      setStateCenters(res.state_centers);
      setDistrictsByState(res.districts_by_state || {});
      return true;
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Failed to load India feeds");
      return false;
    }
  };

  useEffect(() => {
    let active = true;
    const bootstrap = async () => {
      const ok = await refreshFeedsCatalogue();
      if (!active || !ok) return;
      // Start with the lightweight TNSTC statewide feed (Chennai -> Salem) to avoid heavy cold-start pressure
      await handleSearchRoutes({
        fromQ: "Chennai",
        toQ: "Salem",
        q: "",
        state: "Tamil Nadu",
        network: "tnstc",
        autoSelectFirst: true,
      });
      if (!active) return;
      await handleSearchStopsAndPlaces("Hastampatti, Salem", "Tamil Nadu", "tnstc");
    };
    bootstrap();
    return () => {
      active = false;
    };
  }, []);

  const loadLiveVehicles = async (
    st = liveStateFilter,
    nearby = liveNearbyCoords,
    radius = liveRadiusKm,
    query = liveSearchInput
  ) => {
    setLiveLoading(true);
    try {
      const res = await api.getLiveVehicles({
        state: nearby ? "All India" : st,
        network: "all",
        lat: nearby?.lat,
        lon: nearby?.lon,
        radiusKm: radius,
        q: query.trim() || undefined,
      });
      setLiveData(res);
      setApiError(null);
      if (trackedVehicle) {
        const updated = res.vehicles.find((v) => v.vehicle_id === trackedVehicle.vehicle_id);
        if (updated) setTrackedVehicle(updated);
      }
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Failed to load live GPS feed");
    } finally {
      setLiveLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab !== "live") return;
    loadLiveVehicles(liveStateFilter, liveNearbyCoords, liveRadiusKm, liveSearchInput);
    if (!autoRefresh) return;
    const id = setInterval(
      () => loadLiveVehicles(liveStateFilter, liveNearbyCoords, liveRadiusKm, liveSearchInput),
      15000
    );
    return () => clearInterval(id);
  }, [activeTab, autoRefresh, liveStateFilter, liveNearbyCoords, liveRadiusKm]);

  // Determine active route polyline for both map rendering & 3D bus animation
  const activeShape = useMemo(() => {
    if (activeTab === "journey") return previewShape;
    if (activeTab === "routes" || activeTab === "schedules") return selectedRoute?.shape || [];
    return [];
  }, [activeTab, previewShape, selectedRoute]);

  // Smooth 3D Bus Preview animation along whichever route polyline is active
  useEffect(() => {
    if (!isPreviewing || activeShape.length < 2) return;
    const totalPts = activeShape.length;
    const step = Math.max(1, Math.floor(totalPts / 150));
    let idx = 0;

    const id = setInterval(() => {
      const nextIdx = idx + step < totalPts ? idx + step : 0;
      const currPt = activeShape[idx];
      const nextPt = activeShape[nextIdx] || currPt;
      setPreviewPoint(currPt);
      setPreviewProgressPct(Math.round((idx / Math.max(1, totalPts - 1)) * 100));
      if (currPt[0] !== nextPt[0] || currPt[1] !== nextPt[1]) {
        setPreviewBearing(computeBearing(currPt, nextPt));
      }
      idx = nextIdx;
    }, 80);

    return () => clearInterval(id);
  }, [isPreviewing, activeShape]);

  const stopPreview = () => {
    setIsPreviewing(false);
    setPreviewPoint(null);
    setPreviewProgressPct(0);
  };

  const startGMapJourneyPreview = () => {
    if (activeShape.length < 2) return;
    setPreviewPoint(activeShape[0]);
    setPreviewProgressPct(0);
    setIsPreviewing(true);
    setRefitTrigger((n) => n + 1);
  };

  const handleStateChange = (newState: string) => {
    setSelectedState(newState);
    setSelectedDistrictKey("all");
    setSelectedNetwork("all");
    setSelectedDistrictQuery("");
    if (stateCenters[newState]) {
      setViewportTarget(stateCenters[newState]);
    }
  };

  const handleDistrictChange = async (key: string) => {
    setSelectedDistrictKey(key);
    if (key === "all") {
      setSelectedNetwork("all");
      setSelectedDistrictQuery("");
      return;
    }

    const [kind, fid, ...qParts] = key.split("::");
    const distQuery = qParts.join("::");
    setSelectedNetwork(fid);
    setSelectedDistrictQuery(distQuery);

    const meta = feeds.find((f) => f.feed_id === fid);
    if (meta && !meta.is_cached) {
      setIngestingFeed(meta.name);
      try {
        await api.ingestFeed(fid);
        await refreshFeedsCatalogue();
      } catch (err) {
        setApiError(err instanceof Error ? err.message : "Failed to load network");
      } finally {
        setIngestingFeed(null);
      }
    }

    const matchedEntry = districtsInSelectedState.find(
      (d) => d.kind === kind && d.feed_id === fid && d.query === distQuery
    );
    if (matchedEntry?.lat && matchedEntry?.lon) {
      setViewportTarget([matchedEntry.lon, matchedEntry.lat, matchedEntry.kind === "district" ? 11.4 : 10.6]);
    } else if (meta && stateCenters[meta.state]) {
      setViewportTarget(stateCenters[meta.state]);
    }

    if (activeTab === "routes") {
      handleSearchRoutes({
        q: routeQuery,
        state: selectedState,
        network: fid,
        district: distQuery,
        fromQ: routeFromQuery,
        toQ: routeToQuery,
        fromLat: routeFromCoords?.lat,
        fromLon: routeFromCoords?.lon,
        autoSelectFirst: true,
      });
    } else if (activeTab === "stops" && distQuery) {
      setStopQuery(distQuery);
      handleSearchStopsAndPlaces(distQuery, selectedState, fid);
    }
  };

  const handleSearchRoutes = async ({
    q = routeQuery,
    state = selectedState,
    network = selectedNetwork,
    district = selectedDistrictQuery,
    fromQ = routeFromQuery,
    toQ = routeToQuery,
    fromLat = routeFromCoords?.lat,
    fromLon = routeFromCoords?.lon,
    autoSelectFirst = false,
  }: {
    q?: string;
    state?: string;
    network?: string;
    district?: string;
    fromQ?: string;
    toQ?: string;
    fromLat?: number;
    fromLon?: number;
    autoSelectFirst?: boolean;
  } = {}) => {
    setRoutesLoading(true);
    setRoutesMsg(null);
    setApiError(null);
    try {
      const res = await api.searchRoutes({
        q,
        state,
        network,
        district,
        fromQ: fromQ.trim() || undefined,
        toQ: toQ.trim() || undefined,
        fromLat,
        fromLon,
      });
      setRoutes(res);
      if (res.length === 0) {
        setRoutesMsg(
          fromQ || toQ
            ? `No direct corridor route matched "${fromLat ? "Live Location" : fromQ}" → "${toQ}". Try Journey Planner for multi-stop or interstate trips!`
            : `No routes found matching "${q}" in ${district || state}.`
        );
      } else if (autoSelectFirst) {
        await handleSelectRoute(res[0].route_id, res[0].feed_id, 0);
      }
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Failed to search routes");
    } finally {
      setRoutesLoading(false);
    }
  };

  const handleSelectRoute = async (routeId: string, feedId: string, dir: 0 | 1 = 0) => {
    setRouteDetailLoading(true);
    setRouteLiveMsg(null);
    setApiError(null);
    try {
      const detail = await api.getRouteDetail(routeId, feedId, dir);
      setSelectedRoute(detail);
      setRouteDirection(dir);
      stopPreview();
      setHighlightedStop(null);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Failed to load route details");
    } finally {
      setRouteDetailLoading(false);
    }
  };

  const handleCheckRouteLiveGps = async () => {
    if (!selectedRoute) return;
    setRouteLiveMsg("Checking real-time GPS feed...");
    try {
      const res = await api.getLiveVehicles({
        network: selectedRoute.feed_id,
        q: selectedRoute.route.route_short_name,
      });
      if (res.verified_count > 0) {
        setLiveData(res);
        setLiveStateFilter(selectedRoute.route.state || "All India");
        setLiveSearchInput(selectedRoute.route.route_short_name);
        setTrackedVehicle(res.vehicles[0]);
        setActiveTab("live");
      } else {
        setRouteLiveMsg(
          res.feed_status === "STATIC_DATA_ONLY"
            ? "Live tracking unavailable (this network provides static schedule data only)."
            : `Live tracking unavailable: no active GPS buses currently reporting for Route ${selectedRoute.route.route_short_name}.`
        );
      }
    } catch {
      setRouteLiveMsg("Live tracking unavailable right now.");
    }
  };

  const handleUseLiveForRouteSource = () => {
    const applyCoords = (lat: number, lon: number, label: string) => {
      setRouteFromCoords({ lat, lon, label });
      setRouteFromQuery(label);
      setUserLocation({ lat, lon, label });
      setFocusCenter([lon, lat]);
    };
    if (!navigator.geolocation) {
      applyCoords(13.0827, 80.2707, "Live GPS (Chennai Central)");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => applyCoords(pos.coords.latitude, pos.coords.longitude, "My Live Location"),
      () => applyCoords(13.0827, 80.2707, "Live GPS (Chennai Central)"),
      { timeout: 5500 }
    );
  };

  const handleSearchStopsAndPlaces = async (q: string, st = selectedState, net = selectedNetwork) => {
    setStopsLoading(true);
    setStopMsg(null);
    setApiError(null);
    try {
      const [gtfsRes, geoRes] = await Promise.all([
        api.searchStops(q, st, net),
        q.trim().length >= 3 ? api.geocodePlace(q, st).catch(() => []) : Promise.resolve([]),
      ]);
      setStops(gtfsRes);
      setPlaceSuggestions(geoRes);
      if (!gtfsRes.length && !geoRes.length) {
        setStopMsg(`No bus stops or places found matching "${q}".`);
      }
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Failed to search stops");
    } finally {
      setStopsLoading(false);
    }
  };

  const handleFindNearCoords = async (lat: number, lon: number, label: string) => {
    setStopsLoading(true);
    setPlaceSuggestions([]);
    setUserLocation({ lat, lon, label });
    setStopMsg(`Showing nearest bus stands to ${label}`);
    setFocusCenter([lon, lat]);
    try {
      const res = await api.searchStops("", "All India", "all", lat, lon);
      setStops(res);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Failed to load nearby stops");
    } finally {
      setStopsLoading(false);
    }
  };

  const handleUseMyLocation = () => {
    if (!navigator.geolocation) {
      setStopMsg("Geolocation unavailable — showing stops near Chennai Central.");
      handleFindNearCoords(13.0827, 80.2707, "Chennai Central");
      return;
    }
    setStopsLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => handleFindNearCoords(pos.coords.latitude, pos.coords.longitude, "Your Location"),
      () => {
        setStopMsg("Location permission denied — showing stops near Chennai Central.");
        handleFindNearCoords(13.0827, 80.2707, "Chennai Central");
      },
      { timeout: 6000 }
    );
  };

  const handleUseLiveNearbyBuses = () => {
    const activateNearby = (lat: number, lon: number, label: string) => {
      const coords = { lat, lon, label };
      setUserLocation(coords);
      setLiveNearbyCoords(coords);
      setTrackedVehicle(null);
      setViewportTarget([lon, lat, 12.2]);
      loadLiveVehicles("All India", coords, liveRadiusKm, liveSearchInput);
    };
    if (!navigator.geolocation) {
      activateNearby(13.0827, 80.2707, "Chennai Hub");
      return;
    }
    setLiveLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => activateNearby(pos.coords.latitude, pos.coords.longitude, "Your Live Location"),
      () => activateNearby(13.0827, 80.2707, "Chennai Hub"),
      { timeout: 6000 }
    );
  };

  const handleTrackSpecificBusSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    loadLiveVehicles(liveStateFilter, liveNearbyCoords, liveRadiusKm, liveSearchInput);
  };

  const handleViewStopSchedule = async (stop: StopSummary, useUpcoming = upcomingOnly) => {
    setSelectedStopForSched(stop);
    setHighlightedStop(stop);
    setFocusCenter([stop.stop_lon, stop.stop_lat]);
    setSchedMode("stop");
    setActiveTab("schedules");
    setDeparturesLoading(true);
    try {
      const now = new Date();
      const nowStr = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:00`;
      const deps = await api.getStopDepartures(stop.stop_id, stop.feed_id, useUpcoming ? nowStr : undefined);
      setDepartures(deps);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Failed to load departures");
    } finally {
      setDeparturesLoading(false);
    }
  };

  const handleResolveStopForJourney = async (query: string, picked: StopSummary | null): Promise<StopSummary | null> => {
    if (picked && picked.stop_name.toLowerCase() === query.trim().toLowerCase()) {
      return picked;
    }
    const direct = await api.searchStops(query, "All India", "all");
    if (direct.length > 0) return direct[0];
    const geo = await api.geocodePlace(query);
    if (geo.length > 0 && geo[0].nearest_stop) {
      return geo[0].nearest_stop;
    }
    return null;
  };

  const handlePlanJourney = async (e?: React.FormEvent, overrideFrom?: string, overrideTo?: string) => {
    if (e) e.preventDefault();
    const fQ = (overrideFrom ?? fromQuery).trim();
    const tQ = (overrideTo ?? toQuery).trim();
    if (!fQ || !tQ) return;

    setJourneyLoading(true);
    setJourneyMsg(null);
    setJourneys([]);
    stopPreview();

    try {
      const [fStop, tStop] = await Promise.all([
        handleResolveStopForJourney(fQ, overrideFrom ? null : fromStop),
        handleResolveStopForJourney(tQ, overrideTo ? null : toStop),
      ]);

      if (!fStop || !tStop) {
        setJourneyMsg("Could not locate one of those stops. Try selecting from suggestions like Chennai, Salem, Bengaluru, or Tirupati.");
        return;
      }
      setFromStop(fStop);
      setToStop(tStop);

      const opts = await api.planJourney(fStop.stop_id, tStop.stop_id, fStop.feed_id, tStop.feed_id);
      setJourneys(opts);
      setSelectedJourneyIdx(0);
      if (opts.length > 0) {
        const merged = opts[0].legs.flatMap((l) => l.shape);
        setPreviewShape(merged);
        setHighlightedStop(null);
        setRefitTrigger((n) => n + 1);
      } else {
        setPreviewShape([]);
        setJourneyMsg(`No practical bus corridor found between ${fStop.stop_name} (${fStop.state}) and ${tStop.stop_name} (${tStop.state}).`);
      }
    } catch (err) {
      setJourneyMsg(err instanceof Error ? err.message : "Failed to plan journey");
    } finally {
      setJourneyLoading(false);
    }
  };

  const filteredLiveVehicles = useMemo(() => {
    const list = liveData?.vehicles || [];
    const q = liveSearchInput.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (v) =>
        (v.route_id && v.route_id.toLowerCase().includes(q)) ||
        v.vehicle_id.toLowerCase().includes(q) ||
        v.state.toLowerCase().includes(q) ||
        v.network_name.toLowerCase().includes(q)
    );
  }, [liveData, liveSearchInput]);

  const groupedRouteDepartures = useMemo(() => {
    const times = selectedRoute?.schedule?.departures || [];
    const buckets: { label: string; items: string[] }[] = [
      { label: "Morning (04:00 – 11:59)", items: [] },
      { label: "Afternoon (12:00 – 16:59)", items: [] },
      { label: "Evening (17:00 – 20:59)", items: [] },
      { label: "Night (21:00+)", items: [] },
    ];
    for (const t of times) {
      const hr = parseInt(t.split(":")[0] || "0", 10);
      if (hr >= 4 && hr < 12) buckets[0].items.push(t);
      else if (hr >= 12 && hr < 17) buckets[1].items.push(t);
      else if (hr >= 17 && hr < 21) buckets[2].items.push(t);
      else buckets[3].items.push(t);
    }
    return buckets.filter((b) => b.items.length > 0);
  }, [selectedRoute]);

  const activeNavHud: NavigationHud | null = useMemo(() => {
    if (activeTab === "journey" && journeys[selectedJourneyIdx]) {
      const j = journeys[selectedJourneyIdx];
      const names = j.legs.map((l) => l.route_short_name).join(" → ");
      const corridor =
        j.legs.length > 0
          ? `${j.legs[0].from_stop_name} → ${j.legs[j.legs.length - 1].to_stop_name}`
          : `${fromQuery} → ${toQuery}`;
      return {
        routeName: `Route ${names}`,
        corridor,
        distanceKm: j.total_distance_km,
        durationMin: j.estimated_duration_min,
        progressPct: previewProgressPct,
        isPreviewing,
        onStop: isPreviewing ? stopPreview : undefined,
      };
    }
    if ((activeTab === "routes" || activeTab === "schedules") && selectedRoute && (isPreviewing || selectedRoute.distance_km)) {
      const corridor =
        selectedRoute.stops.length >= 2
          ? `${selectedRoute.stops[0].stop_name} → ${selectedRoute.stops[selectedRoute.stops.length - 1].stop_name}`
          : selectedRoute.route.route_long_name;
      return {
        routeName: `Bus ${selectedRoute.route.route_short_name}`,
        corridor,
        distanceKm: selectedRoute.distance_km,
        durationMin: selectedRoute.estimated_duration_min,
        progressPct: previewProgressPct,
        isPreviewing,
        onStop: isPreviewing ? stopPreview : undefined,
      };
    }
    return null;
  }, [activeTab, journeys, selectedJourneyIdx, selectedRoute, isPreviewing, previewProgressPct, fromQuery, toQuery]);

  const tabs: { id: ModuleTab; label: string; icon: React.ReactNode }[] = [
    { id: "routes", label: "Route Search", icon: <Bus size={15} /> },
    { id: "stops", label: "Stop Discovery", icon: <MapPin size={15} /> },
    { id: "schedules", label: "Schedules", icon: <Clock size={15} /> },
    { id: "journey", label: "Journey Planner", icon: <Navigation size={15} /> },
    { id: "live", label: "Live Bus Map", icon: <Radio size={15} /> },
  ];

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-50 text-slate-900">
      {showSplash && <SplashScreen onComplete={() => setShowSplash(false)} />}

      {/* Polished Top Navigation Bar */}
      <header className="z-20 flex h-16 shrink-0 items-center justify-between gap-3 border-b border-slate-200/90 bg-white/95 px-4 sm:px-6 shadow-xs backdrop-blur">
        {/* Redesigned ZTransit Bus-Crest Brand Button (No Chennai MTC subtitle) */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setShowSplash(true)}
            title="Replay ZTransit Intro"
            className="group flex items-center gap-2.5 rounded-2xl border border-slate-200/80 bg-gradient-to-b from-white to-slate-50/90 px-2.5 py-1.5 shadow-xs transition hover:border-blue-300 hover:shadow-sm cursor-pointer"
          >
            <div className="relative flex h-9 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-slate-900 via-blue-950 to-blue-800 shadow-inner">
              <svg viewBox="0 0 64 40" className="h-7 w-10" aria-label="ZTransit Bus Crest">
                <defs>
                  <linearGradient id="dashCoachGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#f8fafc" />
                    <stop offset="100%" stopColor="#cbd5e1" />
                  </linearGradient>
                </defs>
                {/* AC Roof Pods */}
                <rect x="14" y="3" width="14" height="3" rx="1.5" fill="#93c5fd" />
                <rect x="34" y="3" width="14" height="3" rx="1.5" fill="#93c5fd" />
                {/* Sleek Coach Body */}
                <path
                  d="M6,7 L51,7 Q58,7 60,17 L60,30 Q60,33 55,33 L8,33 Q5,33 5,28 L5,11 Q5,7 6,7 Z"
                  fill="url(#dashCoachGrad)"
                />
                {/* Panoramic Tinted Windows */}
                <path d="M8,10 L46,10 L48,20 L8,20 Z" fill="#0f172a" />
                <path d="M50,10 L56,10 Q58,13 59,20 L50,20 Z" fill="#0284c7" />
                {/* Cobalt/Emerald Z Ribbon */}
                <path d="M6,23 L59,23 L59,26.5 L6,26.5 Z" fill="#2563eb" />
                <path
                  d="M11,22 L21,22 L13,29 L23,29"
                  stroke="#34d399"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  fill="none"
                />
                {/* Headlight & Wheels */}
                <circle cx="57" cy="28" r="2.1" fill="#fde047" />
                <circle cx="17" cy="34" r="4.8" fill="#0f172a" stroke="#e2e8f0" strokeWidth="1.6" />
                <circle cx="47" cy="34" r="4.8" fill="#0f172a" stroke="#e2e8f0" strokeWidth="1.6" />
              </svg>
            </div>
            <span className="font-display text-xl font-black tracking-tight text-slate-900">
              <span className="bg-gradient-to-r from-blue-600 to-indigo-600 bg-clip-text text-transparent">
                Z
              </span>
              <span className="text-slate-900">Transit</span>
            </span>
          </button>

          <div className="hidden 2xl:flex items-center gap-1.5 whitespace-nowrap rounded-full border border-emerald-200 bg-emerald-50/70 px-3 py-1 text-xs font-bold text-emerald-700">
            <Globe2 size={14} className="text-emerald-600" />
            <span>All-India ({feeds.length || 75} networks)</span>
          </div>
        </div>

        {/* 5 Core Module Tabs */}
        <nav className="no-scrollbar flex items-center gap-1 overflow-x-auto py-1">
          {tabs.map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2.5 sm:px-3.5 py-2 text-xs font-bold transition cursor-pointer ${
                  active
                    ? "bg-blue-600 text-white shadow-sm shadow-blue-600/30"
                    : "bg-slate-100/90 text-slate-700 hover:bg-slate-200/80 hover:text-slate-900"
                }`}
              >
                {t.icon}
                <span>{t.label}</span>
              </button>
            );
          })}
        </nav>
      </header>

      {(apiError || ingestingFeed) && (
        <div
          className={`z-20 flex items-center justify-between px-5 py-2 text-xs font-medium border-b ${
            ingestingFeed
              ? "bg-blue-50 text-blue-800 border-blue-200"
              : "bg-rose-50 text-rose-700 border-rose-200"
          }`}
        >
          <span>
            {ingestingFeed
              ? `Indexing ${ingestingFeed} district GTFS network...`
              : `Notice: ${apiError}`}
          </span>
          {apiError && (
            <button type="button" onClick={() => setApiError(null)} className="font-bold underline cursor-pointer">
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Interactive Panel */}
        <aside className="flex w-[385px] lg:w-[425px] shrink-0 flex-col border-r border-slate-200 bg-white overflow-y-auto p-5">
          {/* Shared State & Complete District Selector (Route Search & Stop Discovery) */}
          {(activeTab === "routes" || activeTab === "stops") && (
            <div className="mb-4 grid grid-cols-2 gap-2.5 rounded-2xl border border-slate-200 bg-slate-50/90 p-3">
              <div>
                <label htmlFor="state-select" className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  State / UT
                </label>
                <select
                  id="state-select"
                  name="state"
                  value={selectedState}
                  onChange={(e) => handleStateChange(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 outline-none focus:border-blue-500 cursor-pointer"
                >
                  {states.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="district-select" className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  District / Hub ({districtsInSelectedState.length})
                </label>
                <select
                  id="district-select"
                  name="district"
                  value={selectedDistrictKey}
                  onChange={(e) => handleDistrictChange(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 outline-none focus:border-blue-500 cursor-pointer"
                >
                  <option value="all">
                    All in {selectedState === "All India" ? "India" : selectedState}
                  </option>
                  {districtsInSelectedState.map((d, i) => (
                    <option key={`${d.kind}-${d.feed_id}-${d.query}-${i}`} value={`${d.kind}::${d.feed_id}::${d.query}`}>
                      {d.label} {d.kind === "feed" ? (d.is_cached ? "✓" : "(Load)") : ""}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {/* MODULE 1: ROUTE SEARCH (Source -> Destination + Live GPS + Bus Number + GMap Features) */}
          {activeTab === "routes" && (
            <div className="space-y-4">
              <div>
                <h2 className="text-base font-extrabold text-slate-900">All-India Bus Route Search</h2>
                <p className="text-xs text-slate-500">
                  Search by <strong>Source → Destination</strong>, <strong>Live GPS Location</strong>, or <strong>Bus Number</strong>
                </p>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSearchRoutes();
                }}
                className="space-y-2 rounded-2xl border border-slate-200/90 bg-slate-50/70 p-3"
              >
                {/* Source Input + Live GPS button */}
                <div className="relative flex gap-1.5">
                  <input
                    value={routeFromQuery}
                    onChange={(e) => {
                      setRouteFromQuery(e.target.value);
                      setRouteFromCoords(null);
                    }}
                    placeholder="From source stop / city (optional)..."
                    className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium outline-none transition focus:border-blue-500"
                  />
                  <button
                    type="button"
                    onClick={handleUseLiveForRouteSource}
                    title="Use Live Location as Source"
                    className={`flex shrink-0 items-center gap-1 rounded-xl border px-2.5 py-2 text-[11px] font-bold transition cursor-pointer ${
                      routeFromCoords
                        ? "border-blue-600 bg-blue-600 text-white"
                        : "border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100"
                    }`}
                  >
                    <Crosshair size={13} />
                    Live GPS
                  </button>
                </div>

                {/* Destination Input */}
                <div className="flex gap-1.5">
                  <input
                    value={routeToQuery}
                    onChange={(e) => setRouteToQuery(e.target.value)}
                    placeholder="To destination (e.g. Salem, Madurai, T.Nagar)..."
                    className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium outline-none transition focus:border-blue-500"
                  />
                  <button
                    type="button"
                    title="Swap Source & Destination"
                    onClick={() => {
                      setRouteFromQuery(routeToQuery);
                      setRouteToQuery(routeFromQuery);
                      setRouteFromCoords(null);
                    }}
                    className="flex shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white px-2.5 text-slate-600 hover:bg-slate-100 cursor-pointer"
                  >
                    <ArrowLeftRight size={13} />
                  </button>
                </div>

                {/* Bus Number / Route Name + Search CTA */}
                <div className="flex gap-2 pt-0.5">
                  <input
                    value={routeQuery}
                    onChange={(e) => setRouteQuery(e.target.value)}
                    placeholder="Bus no. or keyword (e.g. 21G, 422, 175)..."
                    className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold outline-none transition focus:border-blue-500"
                  />
                  <button
                    type="submit"
                    disabled={routesLoading}
                    className="flex shrink-0 items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                  >
                    {routesLoading ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
                    Search
                  </button>
                </div>
              </form>

              <div className="flex flex-wrap items-center gap-1.5">
                {QUICK_ROUTES.map((qr) => (
                  <button
                    key={qr.label}
                    type="button"
                    onClick={() => {
                      setSelectedState(qr.state);
                      setSelectedDistrictKey(`feed::${qr.feed}::`);
                      setSelectedNetwork(qr.feed);
                      setSelectedDistrictQuery("");
                      setRouteFromQuery(qr.from);
                      setRouteToQuery(qr.to);
                      setRouteFromCoords(null);
                      setRouteQuery(qr.q);
                      handleSearchRoutes({
                        q: qr.q,
                        state: qr.state,
                        network: qr.feed,
                        district: "",
                        fromQ: qr.from,
                        toQ: qr.to,
                        autoSelectFirst: true,
                      });
                    }}
                    className="rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-700 transition hover:bg-blue-50 hover:text-blue-600 cursor-pointer"
                  >
                    {qr.label}
                  </button>
                ))}
              </div>

              {routesMsg && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  {routesMsg}
                </div>
              )}

              {/* GMap-Featured Selected Route Card */}
              {selectedRoute && (
                <div className="rounded-2xl border border-blue-200 bg-gradient-to-br from-blue-50/90 to-indigo-50/70 p-3.5 shadow-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-block rounded-lg bg-blue-600 px-2.5 py-0.5 text-xs font-extrabold text-white">
                          Bus {selectedRoute.route.route_short_name}
                        </span>
                        <span className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-bold text-slate-600">
                          {selectedRoute.route.state || "India"} • {(selectedRoute.feed_id || "mtc").toUpperCase()}
                        </span>
                      </div>
                      <div className="mt-1.5 text-xs font-bold text-slate-900">
                        {selectedRoute.stops.length >= 2
                          ? `${selectedRoute.stops[0].stop_name} → ${selectedRoute.stops[selectedRoute.stops.length - 1].stop_name}`
                          : selectedRoute.route.route_long_name}
                      </div>
                    </div>
                    {routeDetailLoading && <Loader2 size={16} className="animate-spin text-blue-600" />}
                  </div>

                  {/* GMap Distance / ETA / Frequency Metrics */}
                  <div className="mt-2.5 grid grid-cols-3 gap-1.5 rounded-xl border border-blue-100 bg-white/85 p-2 text-center">
                    <div>
                      <div className="text-[10px] font-bold uppercase text-slate-400">Distance</div>
                      <div className="font-display text-xs font-extrabold text-slate-900">
                        {selectedRoute.distance_km ? `${selectedRoute.distance_km} km` : "—"}
                      </div>
                    </div>
                    <div className="border-x border-slate-200">
                      <div className="text-[10px] font-bold uppercase text-slate-400">Est. Time</div>
                      <div className="font-display text-xs font-extrabold text-emerald-700">
                        {formatDuration(selectedRoute.estimated_duration_min)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-bold uppercase text-slate-400">Frequency</div>
                      <div className="font-display text-xs font-extrabold text-blue-700">
                        {selectedRoute.schedule?.trips_per_day ?? 0} trips/day
                      </div>
                    </div>
                  </div>

                  {/* GMap Actions: Start Journey, Live Tracking, Switch Direction, Schedule */}
                  <div className="mt-2.5 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => (isPreviewing ? stopPreview() : startGMapJourneyPreview())}
                      className={`flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold text-white shadow-xs transition cursor-pointer ${
                        isPreviewing ? "bg-rose-600 hover:bg-rose-700" : "bg-emerald-600 hover:bg-emerald-700"
                      }`}
                    >
                      {isPreviewing ? <Square size={13} /> : <Play size={13} />}
                      {isPreviewing ? "Stop Journey" : "Start Journey"}
                    </button>

                    <button
                      type="button"
                      onClick={handleCheckRouteLiveGps}
                      className="flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-blue-700 cursor-pointer"
                    >
                      <LocateFixed size={13} />
                      Live Tracking
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        handleSelectRoute(
                          selectedRoute.route.route_id,
                          selectedRoute.feed_id,
                          routeDirection === 0 ? 1 : 0
                        )
                      }
                      className="flex items-center justify-center gap-1 rounded-xl border border-blue-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-blue-700 hover:bg-blue-50 cursor-pointer"
                    >
                      <ArrowLeftRight size={12} />
                      Reverse Dir
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSchedMode("route");
                        setActiveTab("schedules");
                      }}
                      className="flex items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <Clock size={12} />
                      Full Schedule
                    </button>
                  </div>

                  {routeLiveMsg && (
                    <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-800">
                      {routeLiveMsg}
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-2">
                {routes.map((r) => {
                  const selected =
                    selectedRoute?.route.route_id === r.route_id && selectedRoute?.feed_id === r.feed_id;
                  return (
                    <button
                      key={`${r.feed_id}-${r.route_id}`}
                      type="button"
                      onClick={() => handleSelectRoute(r.route_id, r.feed_id, 0)}
                      className={`w-full rounded-xl border p-3 text-left transition cursor-pointer ${
                        selected
                          ? "border-blue-500 bg-blue-50/70 shadow-xs"
                          : "border-slate-200 bg-white hover:border-blue-300 hover:bg-slate-50"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-display text-sm font-extrabold text-blue-700">
                          {r.route_short_name}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {r.distance_km != null && (
                            <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                              {r.distance_km} km • {formatDuration(r.estimated_duration_min)}
                            </span>
                          )}
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                            {r.state || "India"} ({(r.feed_id || "mtc").toUpperCase()})
                          </span>
                        </div>
                      </div>
                      <div className="mt-1 text-xs text-slate-600 line-clamp-2">
                        {r.from_stop_name && r.to_stop_name
                          ? `${r.from_stop_name} → ${r.to_stop_name} (${r.route_long_name})`
                          : r.route_long_name || r.network_name}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* MODULE 2: STOP DISCOVERY */}
          {activeTab === "stops" && (
            <div className="space-y-4">
              <div>
                <h2 className="text-base font-extrabold text-slate-900">All-India Stop &amp; Locality Search</h2>
                <p className="text-xs text-slate-500">
                  Search any locality or stand, e.g. &ldquo;Hastampatti, Salem&rdquo; or &ldquo;Guindy&rdquo;
                </p>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSearchStopsAndPlaces(stopQuery);
                }}
                className="flex gap-2"
              >
                <input
                  value={stopQuery}
                  onChange={(e) => setStopQuery(e.target.value)}
                  placeholder="e.g. Hastampatti, Salem or Guindy..."
                  className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm outline-none transition focus:border-blue-500 focus:bg-white focus:ring-2 focus:ring-blue-100"
                />
                <button
                  type="submit"
                  disabled={stopsLoading}
                  className="flex items-center justify-center rounded-xl bg-blue-600 px-4 text-white shadow-sm hover:bg-blue-700 cursor-pointer"
                >
                  {stopsLoading ? <Loader2 size={17} className="animate-spin" /> : <Search size={17} />}
                </button>
              </form>

              <button
                type="button"
                onClick={handleUseMyLocation}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50/70 py-2.5 text-xs font-bold text-blue-700 transition hover:bg-blue-100 cursor-pointer"
              >
                <Crosshair size={15} />
                Use My Location (Nearest Bus Stands)
              </button>

              {stopMsg && (
                <div className="rounded-xl bg-slate-100 px-3 py-2 text-xs font-medium text-slate-600">
                  {stopMsg}
                </div>
              )}

              {placeSuggestions.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                    Locality &amp; District Suggestions
                  </div>
                  {placeSuggestions.map((p, idx) => (
                    <div key={idx} className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-900">{p.short_name}</div>
                          <div className="mt-0.5 text-[11px] text-slate-600">
                            {p.district ? `${p.district}, ` : ""}
                            {p.state}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setFocusCenter([p.lon, p.lat]);
                            setHighlightedStop({
                              feed_id: p.nearest_stop?.feed_id || selectedNetwork || "tnstc",
                              stop_id: p.nearest_stop?.stop_id || `geo-${idx}`,
                              stop_name: p.short_name,
                              stop_lat: p.lat,
                              stop_lon: p.lon,
                              state: p.state,
                            });
                          }}
                          className="shrink-0 rounded-md border border-indigo-200 bg-white px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50 cursor-pointer"
                        >
                          Locate
                        </button>
                      </div>
                      {p.nearest_stop && (
                        <div className="mt-2 rounded-lg border border-indigo-100 bg-white p-2">
                          <div className="text-[11px] font-semibold text-blue-700">
                            Nearest Bus Hub: {p.nearest_stop.stop_name} ({p.nearest_stop.distance_km} km)
                          </div>
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setFocusCenter([p.lon, p.lat]);
                                setHighlightedStop({
                                  feed_id: p.nearest_stop!.feed_id,
                                  stop_id: p.nearest_stop!.stop_id,
                                  stop_name: p.short_name,
                                  stop_lat: p.lat,
                                  stop_lon: p.lon,
                                  state: p.state,
                                });
                              }}
                              className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                            >
                              Locate Locality
                            </button>
                            <button
                              type="button"
                              onClick={() => handleViewStopSchedule(p.nearest_stop!)}
                              className="rounded-md bg-blue-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-blue-700 cursor-pointer"
                            >
                              Hub Departures →
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setFromStop(p.nearest_stop!);
                                setFromQuery(p.nearest_stop!.stop_name);
                                setActiveTab("journey");
                              }}
                              className="rounded-md bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 cursor-pointer"
                            >
                              Plan From Here
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {stops.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Matching Bus Stops &amp; Stands ({stops.length})
                  </div>
                  {stops.map((s) => {
                    const isActive = highlightedStop?.stop_id === s.stop_id;
                    return (
                      <div
                        key={`${s.feed_id}-${s.stop_id}`}
                        className={`rounded-xl border p-3 transition ${
                          isActive ? "border-blue-500 bg-blue-50/60" : "border-slate-200 bg-white"
                        }`}
                      >
                        <div className="text-sm font-bold text-slate-900">{s.stop_name}</div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {s.state || "India"} ({(s.feed_id || "mtc").toUpperCase()}) • ID: {s.stop_id}
                          {s.distance_km != null ? ` • ${s.distance_km} km away` : ""}
                        </div>
                        <div className="mt-2.5 flex gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setHighlightedStop(s);
                              setFocusCenter([s.stop_lon, s.stop_lat]);
                            }}
                            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                          >
                            Locate on Map
                          </button>
                          <button
                            type="button"
                            onClick={() => handleViewStopSchedule(s)}
                            className="rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer"
                          >
                            Departures →
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* MODULE 3: BUS SCHEDULES */}
          {activeTab === "schedules" && (
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <h2 className="text-base font-extrabold text-slate-900">Bus Schedules &amp; Trips</h2>
                  <p className="text-xs text-slate-500">Trips/day, timings &amp; complete stop sequence</p>
                </div>
                <div className="flex shrink-0 rounded-lg bg-slate-100 p-0.5 text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setSchedMode("route")}
                    className={`rounded-md px-2.5 py-1 cursor-pointer ${
                      schedMode === "route" ? "bg-white text-blue-600 shadow-xs" : "text-slate-600"
                    }`}
                  >
                    Route
                  </button>
                  <button
                    type="button"
                    onClick={() => setSchedMode("stop")}
                    className={`rounded-md px-2.5 py-1 cursor-pointer ${
                      schedMode === "stop" ? "bg-white text-blue-600 shadow-xs" : "text-slate-600"
                    }`}
                  >
                    Stop
                  </button>
                </div>
              </div>

              {schedMode === "stop" ? (
                selectedStopForSched ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between rounded-xl border border-blue-200 bg-blue-50/70 p-3">
                      <div>
                        <div className="text-xs font-bold text-blue-700">{selectedStopForSched.stop_name}</div>
                        <div className="text-[11px] text-slate-500">
                          {selectedStopForSched.state || "India"} • {(selectedStopForSched.feed_id || "mtc").toUpperCase()}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const next = !upcomingOnly;
                          setUpcomingOnly(next);
                          handleViewStopSchedule(selectedStopForSched, next);
                        }}
                        className={`rounded-lg px-2.5 py-1 text-[11px] font-bold cursor-pointer ${
                          upcomingOnly
                            ? "bg-blue-600 text-white"
                            : "bg-white text-slate-700 border border-slate-200"
                        }`}
                      >
                        {upcomingOnly ? "Upcoming Only" : "Full Day"}
                      </button>
                    </div>

                    {departuresLoading ? (
                      <div className="flex justify-center py-8">
                        <Loader2 className="animate-spin text-blue-600" />
                      </div>
                    ) : departures.length > 0 ? (
                      <div className="space-y-2">
                        {departures.map((d, i) => (
                          <button
                            key={`${d.trip_id}-${i}`}
                            type="button"
                            onClick={() => {
                              handleSelectRoute(d.route_id, d.feed_id, 0);
                              setSchedMode("route");
                            }}
                            className="flex w-full items-center justify-between rounded-xl border border-slate-200 bg-white p-3 text-left transition hover:border-blue-300 hover:bg-slate-50 cursor-pointer"
                          >
                            <div className="min-w-0 pr-2">
                              <span className="inline-block rounded bg-blue-50 px-2 py-0.5 text-xs font-extrabold text-blue-700">
                                {d.route_short_name}
                              </span>
                              <div className="mt-1 truncate text-xs text-slate-600">
                                {d.trip_headsign || d.route_long_name}
                              </div>
                            </div>
                            <span className="shrink-0 font-display text-sm font-bold text-emerald-600 tabular-nums">
                              {d.departure_time}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="py-6 text-center text-xs text-slate-500">
                        No departures found for this filter.
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center">
                    <p className="mb-3 text-xs text-slate-500">Pick a stop in Stop Discovery to inspect its departures.</p>
                    <button
                      type="button"
                      onClick={() => setActiveTab("stops")}
                      className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white cursor-pointer"
                    >
                      Go to Stop Discovery
                    </button>
                  </div>
                )
              ) : selectedRoute ? (
                <div className="space-y-4">
                  <div className="rounded-2xl border border-blue-200 bg-gradient-to-br from-blue-50 to-indigo-50/70 p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="rounded-lg bg-blue-600 px-2.5 py-0.5 text-xs font-extrabold text-white">
                        Route {selectedRoute.route.route_short_name}
                      </span>
                      <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-extrabold text-emerald-800">
                        {selectedRoute.schedule?.trips_per_day ?? 0} trips / day
                      </span>
                    </div>
                    <div className="mt-1.5 text-xs font-bold text-slate-800">
                      {selectedRoute.stops.length >= 2
                        ? `${selectedRoute.stops[0].stop_name} → ${selectedRoute.stops[selectedRoute.stops.length - 1].stop_name}`
                        : selectedRoute.route.route_long_name}
                    </div>
                    <div className="mt-1.5 flex items-center gap-3 text-[11px] font-semibold text-slate-600">
                      {selectedRoute.distance_km && <span>{selectedRoute.distance_km} km</span>}
                      {selectedRoute.estimated_duration_min && <span>{formatDuration(selectedRoute.estimated_duration_min)}</span>}
                    </div>
                    {selectedRoute.schedule && (
                      <div className="mt-2.5 space-y-2">
                        <div className="flex flex-wrap gap-1">
                          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((day) => {
                            const active = selectedRoute.schedule?.operating_days.includes(day);
                            return (
                              <span
                                key={day}
                                className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                  active ? "bg-blue-600 text-white" : "bg-white/70 text-slate-400"
                                }`}
                              >
                                {day}
                              </span>
                            );
                          })}
                        </div>
                        {selectedRoute.schedule.first_departure && (
                          <div className="text-[11px] font-semibold text-slate-600">
                            First bus: <strong>{selectedRoute.schedule.first_departure}</strong> • Last bus:{" "}
                            <strong>{selectedRoute.schedule.last_departure}</strong>
                          </div>
                        )}
                      </div>
                    )}
                    {selectedRoute.shape.length > 1 && (
                      <button
                        type="button"
                        onClick={() => (isPreviewing ? stopPreview() : startGMapJourneyPreview())}
                        className={`mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-bold text-white transition cursor-pointer ${
                          isPreviewing ? "bg-rose-600 hover:bg-rose-700" : "bg-amber-500 hover:bg-amber-600"
                        }`}
                      >
                        {isPreviewing ? <Square size={13} /> : <Play size={13} />}
                        {isPreviewing ? "Stop 3D Bus Preview" : "Start 3D Bus Preview Along Schedule"}
                      </button>
                    )}
                  </div>

                  {groupedRouteDepartures.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Scheduled Departure Timings
                      </div>
                      {groupedRouteDepartures.map((grp) => (
                        <div key={grp.label} className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5">
                          <div className="mb-1.5 text-[11px] font-bold text-slate-700">{grp.label}</div>
                          <div className="flex flex-wrap gap-1.5">
                            {grp.items.map((tm, i) => (
                              <span
                                key={`${tm}-${i}`}
                                className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-800 tabular-nums"
                              >
                                {tm.slice(0, 5)}
                              </span>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div>
                    <div className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Covered Stops &amp; Timings ({selectedRoute.stops.length} stops)
                    </div>
                    <div className="relative space-y-1.5 pl-4">
                      <div className="absolute top-3 bottom-3 left-[7px] w-0.5 bg-blue-200" />
                      {selectedRoute.stops.map((st, idx) => (
                        <button
                          key={st.stop_sequence}
                          type="button"
                          onClick={() => {
                            setHighlightedStop({
                              feed_id: selectedRoute.feed_id,
                              stop_id: st.stop_id,
                              stop_name: st.stop_name,
                              stop_lat: st.stop_lat,
                              stop_lon: st.stop_lon,
                            });
                            setFocusCenter([st.stop_lon, st.stop_lat]);
                          }}
                          className="relative flex w-full items-center justify-between rounded-lg border border-slate-100 bg-white px-3 py-2 text-left text-xs transition hover:border-blue-300 hover:bg-blue-50/40 cursor-pointer"
                        >
                          <span
                            className={`absolute -left-[13px] h-2.5 w-2.5 rounded-full border-2 border-white ${
                              idx === 0
                                ? "bg-emerald-500"
                                : idx === selectedRoute.stops.length - 1
                                  ? "bg-rose-500"
                                  : "bg-blue-600"
                            }`}
                          />
                          <span className="truncate pr-2 font-medium text-slate-800">
                            <span className="mr-1.5 text-slate-400">#{st.stop_sequence}</span>
                            {st.stop_name}
                          </span>
                          <span className="shrink-0 font-semibold text-slate-500 tabular-nums">
                            {st.departure_time}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center">
                  <p className="mb-3 text-xs text-slate-500">Select any route in Route Search to view schedule details.</p>
                  <button
                    type="button"
                    onClick={() => setActiveTab("routes")}
                    className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white cursor-pointer"
                  >
                    Browse Routes
                  </button>
                </div>
              )}
            </div>
          )}

          {/* MODULE 4: ALL-INDIA & STATE-TO-STATE JOURNEY PLANNER (NO UNNECESSARY DETOURS) */}
          {activeTab === "journey" && (
            <div className="space-y-4">
              <div>
                <h2 className="text-base font-extrabold text-slate-900">All-India Journey Planner</h2>
                <p className="text-xs text-slate-500">
                  Direct corridors, inter-district &amp; interstate route options with distance &amp; ETA
                </p>
              </div>

              <form onSubmit={(e) => handlePlanJourney(e)} className="space-y-2.5">
                <div className="relative">
                  <input
                    value={fromQuery}
                    onChange={async (e) => {
                      const val = e.target.value;
                      setFromQuery(val);
                      setFromStop(null);
                      if (val.trim().length >= 2) {
                        const res = await api.searchStops(val, "All India", "all").catch(() => []);
                        setFromSuggestions(res.slice(0, 6));
                      } else {
                        setFromSuggestions([]);
                      }
                    }}
                    placeholder="From city / stop (e.g. Chennai, Salem, Broadway)"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm outline-none focus:border-blue-500 focus:bg-white"
                  />
                  {fromSuggestions.length > 0 && (
                    <div className="absolute z-30 mt-1 max-h-48 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg">
                      {fromSuggestions.map((s) => (
                        <button
                          key={`${s.feed_id}-${s.stop_id}`}
                          type="button"
                          onClick={() => {
                            setFromStop(s);
                            setFromQuery(s.stop_name);
                            setFromSuggestions([]);
                          }}
                          className="block w-full px-3 py-2 text-left text-xs hover:bg-blue-50 cursor-pointer"
                        >
                          <span className="font-semibold text-slate-800">{s.stop_name}</span>
                          <span className="ml-2 text-slate-400">
                            {s.state || "India"} ({(s.feed_id || "mtc").toUpperCase()})
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setFromQuery(toQuery);
                      setToQuery(fromQuery);
                      setFromStop(toStop);
                      setToStop(fromStop);
                    }}
                    className="flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-200 cursor-pointer"
                  >
                    <ArrowLeftRight size={12} /> Swap Origin / Destination
                  </button>
                </div>

                <div className="relative">
                  <input
                    value={toQuery}
                    onChange={async (e) => {
                      const val = e.target.value;
                      setToQuery(val);
                      setToStop(null);
                      if (val.trim().length >= 2) {
                        const res = await api.searchStops(val, "All India", "all").catch(() => []);
                        setToSuggestions(res.slice(0, 6));
                      } else {
                        setToSuggestions([]);
                      }
                    }}
                    placeholder="To city / stop (e.g. Salem, Bengaluru, Madurai)"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm outline-none focus:border-blue-500 focus:bg-white"
                  />
                  {toSuggestions.length > 0 && (
                    <div className="absolute z-30 mt-1 max-h-48 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg">
                      {toSuggestions.map((s) => (
                        <button
                          key={`${s.feed_id}-${s.stop_id}`}
                          type="button"
                          onClick={() => {
                            setToStop(s);
                            setToQuery(s.stop_name);
                            setToSuggestions([]);
                          }}
                          className="block w-full px-3 py-2 text-left text-xs hover:bg-blue-50 cursor-pointer"
                        >
                          <span className="font-semibold text-slate-800">{s.stop_name}</span>
                          <span className="ml-2 text-slate-400">
                            {s.state || "India"} ({(s.feed_id || "mtc").toUpperCase()})
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={journeyLoading}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  {journeyLoading ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />}
                  Find Direct &amp; Possible Routes
                </button>
              </form>

              <div className="flex flex-wrap gap-1.5">
                {[
                  ["Chennai", "Salem"],
                  ["Salem", "Madurai"],
                  ["Chennai", "Bengaluru"],
                  ["Broadway", "Guindy"],
                ].map(([f, t]) => (
                  <button
                    key={`${f}-${t}`}
                    type="button"
                    onClick={() => {
                      setFromQuery(f);
                      setToQuery(t);
                      setFromStop(null);
                      setToStop(null);
                      handlePlanJourney(undefined, f, t);
                    }}
                    className="rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-blue-50 hover:text-blue-600 cursor-pointer"
                  >
                    {f} → {t}
                  </button>
                ))}
              </div>

              {journeyMsg && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  {journeyMsg}
                </div>
              )}

              <div className="space-y-2.5">
                {journeys.map((j, idx) => {
                  const selected = selectedJourneyIdx === idx;
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        setSelectedJourneyIdx(idx);
                        const merged = j.legs.flatMap((l) => l.shape);
                        setPreviewShape(merged);
                        setHighlightedStop(null);
                        stopPreview();
                        setRefitTrigger((n) => n + 1);
                      }}
                      className={`w-full rounded-xl border p-3 text-left transition cursor-pointer ${
                        selected
                          ? "border-blue-500 bg-blue-50/70 shadow-xs"
                          : "border-slate-200 bg-white hover:border-blue-300"
                      }`}
                    >
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <span
                          className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                            j.type === "interstate"
                              ? "bg-violet-100 text-violet-700"
                              : j.type === "direct"
                                ? "bg-emerald-100 text-emerald-700"
                                : "bg-amber-100 text-amber-700"
                          }`}
                        >
                          {j.type === "interstate"
                            ? "State / Intercity"
                            : j.type === "direct"
                              ? "Direct Bus"
                              : "1 Transfer"}
                        </span>
                        <div className="flex items-center gap-2 text-[11px] font-bold text-slate-700">
                          <span className="inline-flex items-center gap-1 text-slate-800">
                            <RouteIcon size={11} className="text-blue-600" />
                            {j.total_distance_km} km
                          </span>
                          <span className="inline-flex items-center gap-1 text-emerald-700">
                            <Timer size={11} />
                            {formatDuration(j.estimated_duration_min)}
                          </span>
                        </div>
                      </div>
                      {j.summary && (
                        <div className="mb-1 text-[11px] font-semibold text-indigo-600">{j.summary}</div>
                      )}
                      {j.legs.map((leg, lIdx) => (
                        <div key={lIdx} className="mt-1.5 border-t border-slate-100 pt-1.5 first:border-0 first:pt-0">
                          <div className="flex items-center justify-between">
                            <span className="font-display text-sm font-extrabold text-blue-700">
                              Bus {leg.route_short_name}
                              <span className="ml-1.5 text-[10px] font-semibold text-slate-500">
                                ({(leg.feed_id || "mtc").toUpperCase()})
                              </span>
                            </span>
                            <span className="text-xs font-semibold text-slate-700 tabular-nums">
                              {leg.departure_time?.slice(0, 5)} → {leg.arrival_time?.slice(0, 5)}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            {leg.from_stop_name} → {leg.to_stop_name} ({leg.stops_count} stops)
                          </div>
                        </div>
                      ))}
                    </button>
                  );
                })}
              </div>

              {previewShape.length > 1 && (
                <button
                  type="button"
                  onClick={() => (isPreviewing ? stopPreview() : startGMapJourneyPreview())}
                  className={`flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-bold text-white shadow-sm transition cursor-pointer ${
                    isPreviewing ? "bg-rose-600 hover:bg-rose-700" : "bg-emerald-600 hover:bg-emerald-700"
                  }`}
                >
                  {isPreviewing ? <Square size={14} /> : <Play size={14} />}
                  {isPreviewing ? "Stop 3D Journey Preview" : "Start Journey (3D Bus Preview)"}
                </button>
              )}
            </div>
          )}

          {/* MODULE 5: LIVE BUS MAP (NEARBY BUSES + TRACK SPECIFIC BUS + STATE COLORS) */}
          {activeTab === "live" && (
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <h2 className="text-base font-extrabold text-slate-900">All-India Live Bus Radar</h2>
                  <p className="text-xs text-slate-500 leading-snug">Nearby moving buses, track specific vehicle, state colors</p>
                </div>
                <button
                  type="button"
                  onClick={() => loadLiveVehicles(liveStateFilter, liveNearbyCoords, liveRadiusKm, liveSearchInput)}
                  disabled={liveLoading}
                  className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  <RefreshCw size={13} className={liveLoading ? "animate-spin" : ""} />
                  Refresh
                </button>
              </div>

              {/* Nearby Moving Buses + Radius Selector */}
              <div className="rounded-2xl border border-blue-200 bg-blue-50/70 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-blue-800">
                    Nearby Moving Buses
                  </span>
                  <div className="flex gap-1">
                    {[15, 35, 75].map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setLiveRadiusKm(r)}
                        className={`rounded-md px-2 py-0.5 text-[10px] font-bold cursor-pointer ${
                          liveRadiusKm === r ? "bg-blue-600 text-white" : "bg-white text-slate-600"
                        }`}
                      >
                        {r} km
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleUseLiveNearbyBuses}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-blue-600 py-2 text-xs font-bold text-white shadow-xs hover:bg-blue-700 cursor-pointer"
                  >
                    <Crosshair size={14} />
                    {liveNearbyCoords ? `Nearby (${liveNearbyCoords.label})` : "Find Nearby Live Buses"}
                  </button>
                  {liveNearbyCoords && (
                    <button
                      type="button"
                      onClick={() => {
                        setLiveNearbyCoords(null);
                        setViewportTarget(stateCenters["All India"]);
                        loadLiveVehicles(liveStateFilter, null, liveRadiusKm, liveSearchInput);
                      }}
                      className="rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      All India
                    </button>
                  )}
                </div>
              </div>

              {/* Track Specific Bus Search Bar */}
              <form onSubmit={handleTrackSpecificBusSubmit} className="space-y-1.5">
                <label htmlFor="live-track-input" className="block text-[11px] font-bold uppercase tracking-wider text-slate-600">
                  Track Specific Bus or Route
                </label>
                <div className="flex gap-2">
                  <input
                    id="live-track-input"
                    name="liveTrackQuery"
                    value={liveSearchInput}
                    onChange={(e) => setLiveSearchInput(e.target.value)}
                    placeholder="Bus ID, route (e.g. 21G, 500D) or state..."
                    className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-medium outline-none focus:border-blue-500 focus:bg-white"
                  />
                  {liveSearchInput && (
                    <button
                      type="button"
                      onClick={() => {
                        setLiveSearchInput("");
                        loadLiveVehicles(liveStateFilter, liveNearbyCoords, liveRadiusKm, "");
                      }}
                      className="shrink-0 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                  <button
                    type="submit"
                    className="flex shrink-0 items-center gap-1 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700 cursor-pointer"
                  >
                    <LocateFixed size={13} />
                    Track
                  </button>
                </div>
              </form>

              {/* Tracked Bus Locked Card */}
              {trackedVehicle && (
                <div className="rounded-2xl border-2 border-emerald-500 bg-emerald-50/90 p-3 shadow-sm">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="h-2.5 w-2.5 animate-ping rounded-full bg-emerald-600" />
                      <span className="font-display text-sm font-black text-slate-900">
                        Tracking Bus {trackedVehicle.vehicle_id}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setTrackedVehicle(null)}
                      className="text-[11px] font-bold text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      Unlock
                    </button>
                  </div>
                  <div className="mt-1 text-xs font-semibold text-slate-700">
                    {trackedVehicle.state} • {trackedVehicle.network_name}
                    {trackedVehicle.route_id ? ` • Route ${trackedVehicle.route_id}` : ""}
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-3 text-[11px] font-bold text-emerald-800">
                    <span>GPS: {trackedVehicle.lat.toFixed(4)}, {trackedVehicle.lon.toFixed(4)}</span>
                    {trackedVehicle.speed != null && trackedVehicle.speed > 0 && (
                      <span>{Math.round(trackedVehicle.speed * 3.6)} km/h</span>
                    )}
                    {trackedVehicle.distance_km != null && <span>{trackedVehicle.distance_km} km away</span>}
                    <span>Updated {trackedVehicle.updated_at_iso}</span>
                  </div>
                </div>
              )}

              {liveData ? (
                <>
                  <div
                    className={`rounded-2xl border p-3.5 ${
                      liveData.feed_status === "LIVE_VERIFIED"
                        ? "border-emerald-200 bg-emerald-50/80"
                        : "border-rose-200 bg-rose-50/80"
                    }`}
                  >
                    <div
                      className={`text-xs font-extrabold uppercase tracking-wide ${
                        liveData.feed_status === "LIVE_VERIFIED" ? "text-emerald-700" : "text-rose-700"
                      }`}
                    >
                      {liveData.feed_status === "LIVE_VERIFIED"
                        ? "● LIVE — VERIFIED GPS"
                        : "Live tracking unavailable"}
                    </div>
                    <div className="mt-1 text-xs text-slate-700">{liveData.message}</div>
                    <div className="mt-2.5 grid grid-cols-3 gap-1.5 text-[11px]">
                      <div className="rounded-lg bg-white/80 px-2 py-1.5">
                        <div className="text-slate-400">Received</div>
                        <strong className="text-slate-900">{liveData.total_received.toLocaleString()}</strong>
                      </div>
                      <div className="rounded-lg bg-white/80 px-2 py-1.5">
                        <div className="text-slate-400">Verified</div>
                        <strong className="text-emerald-700">{liveData.verified_count.toLocaleString()}</strong>
                      </div>
                      <div className="rounded-lg bg-white/80 px-2 py-1.5">
                        <div className="text-slate-400">Stale Drop</div>
                        <strong className="text-amber-700">{liveData.rejected_stale.toLocaleString()}</strong>
                      </div>
                    </div>
                  </div>

                  {/* State Color Legend */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-700">Live States Color Legend</span>
                      <button
                        type="button"
                        onClick={() => {
                          setLiveNearbyCoords(null);
                          setLiveStateFilter("All India");
                          if (stateCenters["All India"]) setViewportTarget(stateCenters["All India"]);
                        }}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-bold cursor-pointer ${
                          liveStateFilter === "All India" && !liveNearbyCoords
                            ? "bg-blue-600 text-white"
                            : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                        }`}
                      >
                        All India
                      </button>
                    </div>
                    <div className="grid grid-cols-1 gap-1.5">
                      {liveData.state_breakdown.map((st) => (
                        <button
                          key={st.feed_id}
                          type="button"
                          onClick={() => {
                            setLiveNearbyCoords(null);
                            setLiveStateFilter(st.state);
                            if (stateCenters[st.state]) setViewportTarget(stateCenters[st.state]);
                          }}
                          className={`flex items-center justify-between rounded-xl border px-3 py-2 text-left text-xs transition cursor-pointer ${
                            liveStateFilter === st.state && !liveNearbyCoords
                              ? "border-blue-500 bg-blue-50/70"
                              : "border-slate-200 bg-white hover:bg-slate-50"
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className="h-3 w-3 shrink-0 rounded-full ring-2 ring-white shadow-xs"
                              style={{ backgroundColor: st.color }}
                            />
                            <div>
                              <div className="font-bold text-slate-800">{st.state}</div>
                              <div className="text-[10px] text-slate-500">{st.network_name}</div>
                            </div>
                          </div>
                          <span className="font-display font-bold text-slate-700 tabular-nums">
                            {st.feed_ok ? `${st.verified_count.toLocaleString()} buses` : "Unavailable"}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Verified Buses List with Click-to-Track */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-700">
                        Active Verified Buses ({filteredLiveVehicles.length.toLocaleString()})
                      </span>
                      <button
                        type="button"
                        onClick={() => setAutoRefresh((v) => !v)}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-bold cursor-pointer ${
                          autoRefresh ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500"
                        }`}
                      >
                        Auto-refresh: {autoRefresh ? "ON" : "OFF"}
                      </button>
                    </div>

                    <div className="space-y-1.5">
                      {filteredLiveVehicles.slice(0, 40).map((v) => {
                        const isTracked = trackedVehicle?.vehicle_id === v.vehicle_id;
                        return (
                          <button
                            key={`${v.feed_id}-${v.vehicle_id}`}
                            type="button"
                            onClick={() => setTrackedVehicle(v)}
                            className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-left text-xs transition cursor-pointer ${
                              isTracked
                                ? "border-emerald-500 bg-emerald-50/80 shadow-xs"
                                : "border-slate-200 bg-white hover:border-blue-400 hover:bg-blue-50/30"
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className="h-2.5 w-2.5 rounded-full shrink-0"
                                style={{ backgroundColor: v.state_color }}
                              />
                              <div className="min-w-0 truncate">
                                <span className="font-bold text-slate-900">Bus {v.vehicle_id}</span>
                                <span className="ml-1.5 text-[10px] text-slate-500">{v.state}</span>
                                {v.route_id && (
                                  <span className="ml-1.5 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-bold text-blue-700">
                                    {v.route_id}
                                  </span>
                                )}
                                {v.distance_km != null && (
                                  <span className="ml-1.5 text-[10px] font-bold text-cyan-700">
                                    {v.distance_km} km
                                  </span>
                                )}
                              </div>
                            </div>
                            <span className="shrink-0 text-[11px] font-bold text-emerald-600 tabular-nums">
                              {isTracked ? "Tracking" : v.updated_at_iso}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              ) : (
                <div className="flex justify-center py-8">
                  <Loader2 className="animate-spin text-blue-600" />
                </div>
              )}
            </div>
          )}
        </aside>

        {/* Right: Interactive MapLibre Canvas */}
        <main className="relative min-w-0 flex-1">
          <TransitMap
            shape={activeShape}
            stops={activeTab === "routes" || activeTab === "schedules" ? selectedRoute?.stops || [] : []}
            highlightedStop={activeTab === "stops" || activeTab === "schedules" ? highlightedStop : null}
            liveVehicles={activeTab === "live" ? filteredLiveVehicles : []}
            trackedVehicle={activeTab === "live" ? trackedVehicle : null}
            userLocation={userLocation}
            previewPoint={previewPoint}
            previewBearing={previewBearing}
            focusCenter={focusCenter}
            viewportTarget={viewportTarget}
            navigationHud={activeNavHud}
            refitTrigger={refitTrigger}
          />
        </main>
      </div>
    </div>
  );
}

export default App;
