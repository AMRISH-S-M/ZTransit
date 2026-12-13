import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Bus,
  ChevronDown,
  ChevronUp,
  Clock,
  Crosshair,
  Footprints,
  Globe2,
  History,
  ListOrdered,
  Loader2,
  LocateFixed,
  MapPin,
  Navigation,
  PanelLeftClose,
  PanelLeftOpen,
  Radio,
  RefreshCw,
  Route as RouteIcon,
  Search,
  Sparkles,
  Timer,
  Trash2,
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
  type StopAccessPlan,
  type StopSummary,
  type SuggestResponse,
  type VehicleInsight,
} from "./api/client";
import { SplashScreen } from "./components/SplashScreen";
import { TransitMap, type NavigationHud, type NavigationHudLeg } from "./components/TransitMap";

type ModuleTab = "routes" | "stops" | "schedules" | "journey" | "live";

interface SearchHistoryEntry {
  id: string;
  label: string;
  fromQ: string;
  toQ: string;
  q: string;
  state: string;
  network: string;
}

const ROUTE_HISTORY_KEY = "ztransit_route_history_v1";
const JOURNEY_HISTORY_KEY = "ztransit_journey_history_v1";

function loadHistory(key: string): SearchHistoryEntry[] {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.slice(0, 6) : [];
  } catch {
    return [];
  }
}

function saveHistoryItem(key: string, entry: SearchHistoryEntry): SearchHistoryEntry[] {
  const prev = loadHistory(key).filter((h) => h.id !== entry.id);
  const next = [entry, ...prev].slice(0, 6);
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

function formatDuration(min?: number | null): string {
  if (!min || min <= 0) return "—";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function formatTransitTime(t?: string | null): string {
  if (!t) return "";
  const clean = t.trim().slice(0, 5);
  const [hhStr, mmStr] = clean.split(":");
  const hh = Number(hhStr);
  if (Number.isNaN(hh) || mmStr === undefined) return clean;
  if (hh >= 24) {
    const nextH = String(hh - 24).padStart(2, "0");
    return `${nextH}:${mmStr} (+1d)`;
  }
  return clean;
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
  const [selectedState, setSelectedState] = useState<string>("All India");
  const [selectedDistrictKey, setSelectedDistrictKey] = useState<string>("all");
  const [selectedNetwork, setSelectedNetwork] = useState<string>("all");
  const [selectedDistrictQuery, setSelectedDistrictQuery] = useState<string>("");
  const [ingestingFeed, setIngestingFeed] = useState<string | null>(null);
  const [viewportTarget, setViewportTarget] = useState<[number, number, number] | null>(null);

  // Module 1: Route Search (Clean Source -> Destination + Autocorrect & Recommendations + Live GPS + Bus Number)
  const [routeFromQuery, setRouteFromQuery] = useState("");
  const [routeToQuery, setRouteToQuery] = useState("");
  const [routeFromSuggest, setRouteFromSuggest] = useState<SuggestResponse | null>(null);
  const [routeToSuggest, setRouteToSuggest] = useState<SuggestResponse | null>(null);
  const routeSuggestTimerRef = useRef<number | null>(null);
  const [routeFromCoords, setRouteFromCoords] = useState<{ lat: number; lon: number; label: string } | null>(null);
  const [routeQuery, setRouteQuery] = useState("");
  const [routes, setRoutes] = useState<RouteSummary[]>([]);
  const [routeJourneys, setRouteJourneys] = useState<JourneyOption[]>([]);
  const [selectedRouteJourneyIdx, setSelectedRouteJourneyIdx] = useState<number | null>(null);
  const [routeHistory, setRouteHistory] = useState<SearchHistoryEntry[]>(() => loadHistory(ROUTE_HISTORY_KEY));
  const [showRouteHistory, setShowRouteHistory] = useState(false);
  const [routesLoading, setRoutesLoading] = useState(false);
  const [routesMsg, setRoutesMsg] = useState<string | null>(null);
  const [selectedRoute, setSelectedRoute] = useState<RouteDetail | null>(null);
  const [routeDirection, setRouteDirection] = useState<0 | 1>(0);
  const [routeDetailLoading, setRouteDetailLoading] = useState(false);
  const [routeLiveMsg, setRouteLiveMsg] = useState<string | null>(null);

  // Module 2: Stop Discovery
  const [stopQuery, setStopQuery] = useState("");
  const [stops, setStops] = useState<StopSummary[]>([]);
  const [placeSuggestions, setPlaceSuggestions] = useState<GeocodeSuggestion[]>([]);
  const [stopsLoading, setStopsLoading] = useState(false);
  const [stopMsg, setStopMsg] = useState<string | null>(null);
  const [highlightedStop, setHighlightedStop] = useState<StopSummary | null>(null);
  const [focusCenter, setFocusCenter] = useState<[number, number] | null>(null);
  const [stopAccessPlan, setStopAccessPlan] = useState<StopAccessPlan | null>(null);
  const [stopAccessLoading, setStopAccessLoading] = useState(false);
  const [stopAccessError, setStopAccessError] = useState<string | null>(null);

  // Module 3: Schedules
  const [schedMode, setSchedMode] = useState<"route" | "stop">("route");
  const [selectedStopForSched, setSelectedStopForSched] = useState<StopSummary | null>(null);
  const [departures, setDepartures] = useState<DepartureItem[]>([]);
  const [departuresLoading, setDeparturesLoading] = useState(false);
  const [upcomingOnly, setUpcomingOnly] = useState(false);

  // Module 4: All-India Journey Planner (Clean Autocorrect Typing + Up to 5 Bus Changes + History)
  const [fromQuery, setFromQuery] = useState("");
  const [toQuery, setToQuery] = useState("");
  const [journeyFromSuggest, setJourneyFromSuggest] = useState<SuggestResponse | null>(null);
  const [journeyToSuggest, setJourneyToSuggest] = useState<SuggestResponse | null>(null);
  const journeySuggestTimerRef = useRef<number | null>(null);
  const [fromStop, setFromStop] = useState<StopSummary | null>(null);
  const [toStop, setToStop] = useState<StopSummary | null>(null);
  const [journeys, setJourneys] = useState<JourneyOption[]>([]);
  const [journeyHistory, setJourneyHistory] = useState<SearchHistoryEntry[]>(() => loadHistory(JOURNEY_HISTORY_KEY));
  const [showJourneyHistory, setShowJourneyHistory] = useState(false);
  const [journeyLoading, setJourneyLoading] = useState(false);
  const [journeyMsg, setJourneyMsg] = useState<string | null>(null);
  const [selectedJourneyIdx, setSelectedJourneyIdx] = useState<number>(0);

  // Shared UI Chrome Lock, Upcoming Stops Stepper & User Location state
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [showUpcomingStops, setShowUpcomingStops] = useState(false);
  const [focusedStopStepIdx, setFocusedStopStepIdx] = useState<number>(0);
  const [refitTrigger, setRefitTrigger] = useState(0);
  const [userLocation, setUserLocation] = useState<{ lat: number; lon: number; label: string } | null>(null);

  // Module 5: Live Bus Map (State Colors + Nearby Buses + Track Specific Bus)
  const [liveData, setLiveData] = useState<LiveVehiclesResponse | null>(null);
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveStateFilter, setLiveStateFilter] = useState<string>("All India");
  const [showStateLegend, setShowStateLegend] = useState(false);
  const [liveSearchInput, setLiveSearchInput] = useState("");
  const [liveNearbyCoords, setLiveNearbyCoords] = useState<{ lat: number; lon: number; label: string } | null>(null);
  const [liveRadiusKm, setLiveRadiusKm] = useState<number>(5);
  const [roadViewTrigger, setRoadViewTrigger] = useState<number>(0);
  const [trackedVehicle, setTrackedVehicle] = useState<LiveVehicle | null>(null);
  const [trackedInsight, setTrackedInsight] = useState<VehicleInsight | null>(null);
  const [trackedInsightLoading, setTrackedInsightLoading] = useState(false);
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
    refreshFeedsCatalogue();
  }, []);

  // Lock navigation header & side panel during zoom gestures so ONLY the map zooms in/out
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const target = e.target as HTMLElement | null;
        if (!target || !target.closest(".maplibregl-map")) {
          window.dispatchEvent(
            new CustomEvent("ztransit-map-zoom", {
              detail: { direction: e.deltaY < 0 ? "in" : "out", step: 0.45 },
            })
          );
        }
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey) {
        if (e.key === "=" || e.key === "+") {
          e.preventDefault();
          window.dispatchEvent(new CustomEvent("ztransit-map-zoom", { detail: { direction: "in", step: 0.65 } }));
        } else if (e.key === "-" || e.key === "_") {
          e.preventDefault();
          window.dispatchEvent(new CustomEvent("ztransit-map-zoom", { detail: { direction: "out", step: 0.65 } }));
        } else if (e.key === "0") {
          e.preventDefault();
          window.dispatchEvent(new CustomEvent("ztransit-map-zoom", { detail: { direction: "reset" } }));
        }
      }
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const handleInspectAndTrackVehicle = async (v: LiveVehicle) => {
    setTrackedVehicle(v);
    setTrackedInsight(null);
    setTrackedInsightLoading(true);
    try {
      const info = await api.inspectVehicle(v);
      setTrackedInsight(info);
    } catch {
      setTrackedInsight(null);
    } finally {
      setTrackedInsightLoading(false);
    }
  };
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
      8000
    );
    return () => clearInterval(id);
  }, [activeTab, autoRefresh, liveStateFilter, liveNearbyCoords, liveRadiusKm]);

  // Determine active route polyline & stops for map rendering & Upcoming Stops list
  const activeRouteJourney =
    activeTab === "routes" && selectedRouteJourneyIdx !== null ? routeJourneys[selectedRouteJourneyIdx] || null : null;

  const activeShape = useMemo(() => {
    if (activeTab === "journey") {
      return journeys[selectedJourneyIdx]?.legs.flatMap((l) => l.shape) || [];
    }
    if (activeTab === "routes" && activeRouteJourney) return activeRouteJourney.legs.flatMap((l) => l.shape);
    if (activeTab === "routes" || activeTab === "schedules") return selectedRoute?.shape || [];
    return [];
  }, [activeTab, activeRouteJourney, journeys, selectedJourneyIdx, selectedRoute]);

  const activeStops = useMemo(() => {
    if (activeTab === "journey" && journeys[selectedJourneyIdx]) {
      return journeys[selectedJourneyIdx].legs.flatMap((l) => l.stops || []);
    }
    if (activeTab === "routes" && activeRouteJourney) {
      return activeRouteJourney.legs.flatMap((l) => l.stops || []);
    }
    if (activeTab === "routes" || activeTab === "schedules") {
      return selectedRoute?.stops || [];
    }
    return [];
  }, [activeTab, activeRouteJourney, journeys, selectedJourneyIdx, selectedRoute]);

  const resetStopInspector = () => {
    setShowUpcomingStops(false);
    setFocusedStopStepIdx(0);
    setFocusedLegIdx(null);
  };
  const [focusedLegIdx, setFocusedLegIdx] = useState<number | null>(null);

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
    const fClean = fromQ.trim();
    const tClean = toQ.trim();
    const qClean = q.trim();
    if (!fClean && !tClean && !qClean && fromLat === undefined && !district) {
      setRoutesMsg("Enter a Source and Destination, or a bus number / keyword to search.");
      return;
    }

    setRoutesLoading(true);
    setRoutesMsg(null);
    setRouteJourneys([]);
    setSelectedRouteJourneyIdx(null);
    setApiError(null);
    resetStopInspector();

    const histLabel =
      (fClean || fromLat !== undefined) && tClean
        ? `${fromLat !== undefined ? "Live GPS" : fClean} → ${tClean}${qClean ? ` (${qClean})` : ""}`
        : qClean || district || `${fClean}${tClean}`;
    if (histLabel) {
      setRouteHistory(
        saveHistoryItem(ROUTE_HISTORY_KEY, {
          id: `${state}|${network}|${fClean}|${tClean}|${qClean}`,
          label: histLabel,
          fromQ: fClean,
          toQ: tClean,
          q: qClean,
          state,
          network,
        })
      );
    }

    try {
      const hasOd = Boolean((fClean || fromLat !== undefined) && tClean);
      const [res, jRes] = await Promise.all([
        api.searchRoutes({
          q: qClean,
          state,
          network,
          district,
          fromQ: fClean || undefined,
          toQ: tClean || undefined,
          fromLat,
          fromLon,
        }),
        hasOd
          ? api
              .searchJourneyByQuery({
                fromQ: fClean || undefined,
                toQ: tClean,
                fromLat,
                fromLon,
                state,
                network,
                maxTransfers: 5,
              })
              .catch(() => [])
          : Promise.resolve([]),
      ]);

      setRoutes(res);
      setRouteJourneys(jRes);
      if (res.length === 0 && jRes.length === 0) {
        setRoutesMsg(
          fClean || tClean
            ? `No bus route or interchange matched "${fromLat ? "Live Location" : fClean}" → "${tClean}".`
            : `No routes found matching "${qClean}" in ${district || state}.`
        );
      } else if (jRes.length > 0 && res.length === 0) {
        setSelectedRouteJourneyIdx(0);
        setSelectedRoute(null);
        setRefitTrigger((n) => n + 1);
      } else if (autoSelectFirst && res.length > 0) {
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
      resetStopInspector();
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
        api.inspectVehicle(res.vehicles[0]).then(setTrackedInsight).catch(() => setTrackedInsight(null));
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
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 }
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
    setStopAccessPlan(null);
    setStopAccessError(null);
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

  const handleFetchStopAccessPlan = (stop: StopSummary) => {
    const loadPlan = async (lat: number, lon: number, label: string) => {
      setStopAccessLoading(true);
      setStopAccessError(null);
      setHighlightedStop(stop);
      setUserLocation({ lat, lon, label });
      try {
        const plan = await api.getStopAccessPlan(stop.stop_id, stop.feed_id, lat, lon);
        setStopAccessPlan(plan);
      } catch (err) {
        setStopAccessError(err instanceof Error ? err.message : "Could not load access routes for this stop");
      } finally {
        setStopAccessLoading(false);
      }
    };

    if (userLocation) {
      loadPlan(userLocation.lat, userLocation.lon, userLocation.label);
      return;
    }
    if (!navigator.geolocation) {
      const fbLat = selectedDistrictKey.includes("Coimbatore") ? 11.0168 : 13.0827;
      const fbLon = selectedDistrictKey.includes("Coimbatore") ? 76.9558 : 80.2707;
      loadPlan(fbLat, fbLon, "Approximate City Center");
      return;
    }
    setStopAccessLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => loadPlan(pos.coords.latitude, pos.coords.longitude, "Your Live GPS"),
      () => {
        // Respect location denial gracefully using stop area offset reference while clearly labeling fallback
        loadPlan(stop.stop_lat + 0.015, stop.stop_lon - 0.014, "Nearby Locality Reference (GPS Blocked)");
      },
      { enableHighAccuracy: true, timeout: 7000, maximumAge: 15000 }
    );
  };

  const handleUseMyLocation = () => {
    if (!navigator.geolocation) {
      setStopMsg("Geolocation unavailable — showing stops near Chennai Central.");
      handleFindNearCoords(13.0827, 80.2707, "Chennai Central");
      return;
    }
    setStopsLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => handleFindNearCoords(pos.coords.latitude, pos.coords.longitude, "Your Live GPS"),
      () => {
        setStopMsg("GPS permission denied — showing stops near Chennai Central.");
        handleFindNearCoords(13.0827, 80.2707, "Chennai Central");
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 }
    );
  };

  const handleUseLiveNearbyBuses = () => {
    const activateNearby = (lat: number, lon: number, label: string) => {
      const coords = { lat, lon, label };
      setUserLocation(coords);
      setLiveNearbyCoords(coords);
      setTrackedVehicle(null);
      setViewportTarget([lon, lat, 14.8]);
      loadLiveVehicles("All India", coords, liveRadiusKm, liveSearchInput);
    };
    if (!navigator.geolocation) {
      activateNearby(13.0827, 80.2707, "Chennai Hub");
      return;
    }
    setLiveLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => activateNearby(pos.coords.latitude, pos.coords.longitude, "Your Live GPS"),
      () => activateNearby(13.0827, 80.2707, "Chennai Hub"),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 }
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

  const triggerRouteSuggest = (field: "from" | "to", val: string) => {
    if (routeSuggestTimerRef.current) window.clearTimeout(routeSuggestTimerRef.current);
    const trimmed = val.trim();
    if (trimmed.length < 2) {
      if (field === "from") setRouteFromSuggest(null);
      else setRouteToSuggest(null);
      return;
    }
    routeSuggestTimerRef.current = window.setTimeout(async () => {
      try {
        const res = await api.suggestPlaces(trimmed, selectedState, selectedNetwork, "routes");
        if (field === "from") setRouteFromSuggest(res);
        else setRouteToSuggest(res);
      } catch {
        // ignore transient typing suggestion errors
      }
    }, 180);
  };

  const triggerJourneySuggest = (field: "from" | "to", val: string) => {
    if (journeySuggestTimerRef.current) window.clearTimeout(journeySuggestTimerRef.current);
    const trimmed = val.trim();
    if (trimmed.length < 2) {
      if (field === "from") setJourneyFromSuggest(null);
      else setJourneyToSuggest(null);
      return;
    }
    journeySuggestTimerRef.current = window.setTimeout(async () => {
      try {
        // 'journey' mode returns ONLY spelling corrections & clean hub names (no destination search dump while typing)
        const res = await api.suggestPlaces(trimmed, "All India", "all", "journey");
        if (field === "from") setJourneyFromSuggest(res);
        else setJourneyToSuggest(res);
      } catch {
        // ignore typing assist errors cleanly
      }
    }, 180);
  };

  const handlePlanJourney = async (e?: React.FormEvent, overrideFrom?: string, overrideTo?: string) => {
    if (e) e.preventDefault();
    const fQ = (overrideFrom ?? fromQuery).trim();
    const tQ = (overrideTo ?? toQuery).trim();
    if (!fQ || !tQ) return;

    setJourneyLoading(true);
    setJourneyMsg(null);
    setJourneys([]);
    resetStopInspector();

    try {
      let opts: JourneyOption[] = [];
      if (!overrideFrom && !overrideTo && fromStop && toStop) {
        opts = await api.planJourney(fromStop.stop_id, toStop.stop_id, fromStop.feed_id, toStop.feed_id, 5);
      } else {
        let resolvedFromQ = fQ;
        let resolvedToQ = tQ;
        try {
          const [sf, st] = await Promise.all([
            api.suggestPlaces(fQ, "All India", "all", "journey"),
            api.suggestPlaces(tQ, "All India", "all", "journey"),
          ]);
          if (sf.corrected_query) resolvedFromQ = sf.corrected_query;
          if (st.corrected_query) resolvedToQ = st.corrected_query;
        } catch {
          // fallback cleanly
        }
        opts = await api.searchJourneyByQuery({
          fromQ: resolvedFromQ,
          toQ: resolvedToQ,
          maxTransfers: 5,
        });
      }

      setJourneyHistory(
        saveHistoryItem(JOURNEY_HISTORY_KEY, {
          id: `${fQ.toLowerCase()}|${tQ.toLowerCase()}`,
          label: `${fQ} → ${tQ}`,
          fromQ: fQ,
          toQ: tQ,
          q: "",
          state: "All India",
          network: "all",
        })
      );

      setJourneys(opts);
      setSelectedJourneyIdx(0);
      if (opts.length > 0) {
        setHighlightedStop(null);
        setRefitTrigger((n) => n + 1);
      } else {
        setJourneyMsg(`No practical bus corridor found between "${fQ}" and "${tQ}".`);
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
    const mapJourneyHud = (j: JourneyOption, fallbackCorridor: string): NavigationHud => {
      const names = j.legs.map((l) => l.route_short_name).join(" → ");
      const corridor =
        j.legs.length > 0
          ? `${j.legs[0].from_stop_name} → ${j.legs[j.legs.length - 1].to_stop_name}`
          : fallbackCorridor;
      const hudLegs: NavigationHudLeg[] = j.legs.map((l) => {
        const s0 = l.stops?.[0];
        const s1 = l.stops?.[l.stops.length - 1];
        return {
          modeLabel: l.mode_label || "Bus",
          routeShortName: l.route_short_name,
          fromStopName: l.from_stop_name,
          toStopName: l.to_stop_name,
          distanceKm: l.distance_km,
          durationMin: l.estimated_duration_min,
          fareAmount: l.fare_amount,
          fareLabel: l.fare_label,
          stopsCount: l.stops_count,
          feedId: l.feed_id,
          shape: l.shape,
          boardCoord: s0 ? [s0.stop_lon, s0.stop_lat] : l.shape?.[0],
          alightCoord: s1 ? [s1.stop_lon, s1.stop_lat] : l.shape?.[l.shape.length - 1],
        };
      });
      return {
        routeName: `Route ${names}`,
        corridor,
        distanceKm: j.total_distance_km,
        durationMin: j.estimated_duration_min,
        fareLabel: j.fare_label,
        transfersCount: j.transfers_count,
        legs: hudLegs,
        activeLegIdx: focusedLegIdx,
        onFocusLeg: (idx) => setFocusedLegIdx((prev) => (prev === idx ? null : idx)),
        onResetOverview: () => {
          setFocusedLegIdx(null);
          setRefitTrigger((n) => n + 1);
        },
      };
    };

    if (activeTab === "journey" && journeys[selectedJourneyIdx]) {
      return mapJourneyHud(journeys[selectedJourneyIdx], `${fromQuery} → ${toQuery}`);
    }
    if (activeTab === "routes" && activeRouteJourney) {
      return mapJourneyHud(activeRouteJourney, `${routeFromQuery} → ${routeToQuery}`);
    }
    if ((activeTab === "routes" || activeTab === "schedules") && selectedRoute && selectedRoute.distance_km) {
      const corridor =
        selectedRoute.stops.length >= 2
          ? `${selectedRoute.stops[0].stop_name} → ${selectedRoute.stops[selectedRoute.stops.length - 1].stop_name}`
          : selectedRoute.route.route_long_name;
      return {
        routeName: `Bus ${selectedRoute.route.route_short_name}`,
        corridor,
        distanceKm: selectedRoute.distance_km,
        durationMin: selectedRoute.estimated_duration_min,
        fareLabel: selectedRoute.route.fare_label,
        transfersCount: 0,
      };
    }
    return null;
  }, [
    activeTab,
    activeRouteJourney,
    journeys,
    selectedJourneyIdx,
    selectedRoute,
    focusedLegIdx,
    fromQuery,
    toQuery,
    routeFromQuery,
    routeToQuery,
  ]);

  const renderJourneyFlowAndBoarding = (j: JourneyOption, selected: boolean) => (
    <div className="mt-2 space-y-1.5 border-t border-slate-100 pt-2">
      {/* Node-to-Node Corridor Flow Summary */}
      <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-50 px-2 py-1 text-[10px] font-bold text-slate-700">
        {j.legs.map((leg, idx) => (
          <span key={`flow-node-${idx}`} className="inline-flex items-center gap-1">
            <span className="max-w-[110px] truncate text-slate-800">{leg.from_stop_name}</span>
            <span className="rounded bg-blue-100 px-1 py-0.2 text-[9px] text-blue-800">
              {leg.route_short_name}
            </span>
            <span className="text-slate-400">→</span>
            {idx === j.legs.length - 1 && (
              <span className="max-w-[110px] truncate text-emerald-700">{leg.to_stop_name}</span>
            )}
          </span>
        ))}
      </div>

      {/* Explicit Step-by-Step Boarding & Changeover Guide */}
      {j.legs.map((leg, lIdx) => {
        const boardStop = leg.stops?.[0];
        const isLegFocused = selected && focusedLegIdx === lIdx;
        return (
          <div key={`leg-step-${lIdx}`} className="space-y-1">
            {lIdx > 0 && (
              <div className="flex items-center justify-between gap-1.5 rounded-lg border border-amber-200 bg-amber-50/90 px-2 py-1 text-[10px] font-bold text-amber-900">
                <span className="min-w-0">
                  <RefreshCw size={10} className="mr-1 inline text-amber-600" />
                  Change #{lIdx} at <span className="underline">{leg.from_stop_name}</span>: get down from{" "}
                  {j.legs[lIdx - 1].route_short_name} → board{" "}
                  <span className="text-blue-700">{leg.route_short_name}</span>
                </span>
              </div>
            )}

            <div
              className={`rounded-lg border px-2.5 py-1.5 transition ${
                isLegFocused ? "border-blue-500 bg-blue-50/90" : "border-slate-200/80 bg-white/80"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-display text-xs font-extrabold text-blue-700">
                  {lIdx === 0 ? "Board: " : `Change ${lIdx}: `}
                  {leg.mode_label || "Bus"} {leg.route_short_name}
                  <span className="ml-1 text-[10px] font-semibold text-slate-400">
                    ({(leg.feed_id || "mtc").toUpperCase()})
                  </span>
                </span>
                <div className="flex items-center gap-1.5 text-[11px] font-bold tabular-nums">
                  {leg.fare_amount != null && (
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] text-emerald-700">
                      ₹{leg.fare_amount}
                    </span>
                  )}
                  <span className="text-slate-700">
                    {leg.distance_km} km • {formatDuration(leg.estimated_duration_min)}
                  </span>
                </div>
              </div>

              <div className="mt-0.5 flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-600">
                <span className="min-w-0">
                  <strong className="text-slate-800">{leg.from_stop_name}</strong> →{" "}
                  <strong className="text-slate-800">{leg.to_stop_name}</strong>
                  <span className="ml-1 text-[10px] text-slate-400">
                    ({leg.stops_count} {leg.stops_count === 1 ? "stop" : "stops"})
                  </span>
                </span>
                {leg.departure_time && (
                  <span className="text-[10px] font-bold text-indigo-700 tabular-nums">
                    {formatTransitTime(leg.departure_time)} → {formatTransitTime(leg.arrival_time)}
                  </span>
                )}
              </div>

              {selected && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setFocusedLegIdx((prev) => (prev === lIdx ? null : lIdx));
                    }}
                    className={`rounded-md border px-2 py-0.5 text-[10px] font-bold cursor-pointer ${
                      isLegFocused
                        ? "border-blue-600 bg-blue-600 text-white"
                        : "border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100"
                    }`}
                  >
                    {isLegFocused ? "Showing All Legs" : `Focus Leg ${lIdx + 1} on Map`}
                  </button>
                  {boardStop && (
                    <button
                      type="button"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        setHighlightedStop({
                          feed_id: leg.feed_id,
                          stop_id: leg.from_stop_id,
                          stop_name: leg.from_stop_name,
                          stop_lat: boardStop.stop_lat,
                          stop_lon: boardStop.stop_lon,
                          state: leg.state,
                        });
                        setFocusCenter([boardStop.stop_lon, boardStop.stop_lat]);
                      }}
                      className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      Locate Boarding Point
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );

  const renderUpcomingStopsPanel = (stopsList: typeof activeStops) => {
    if (!showUpcomingStops || !stopsList.length) return null;
    const total = stopsList.length;
    const curIdx = Math.min(total - 1, Math.max(0, focusedStopStepIdx));
    const upcoming = stopsList.slice(curIdx);
    return (
      <div className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50/90 to-cyan-50/70 p-3.5 shadow-xs">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-emerald-800">
            <ListOrdered size={13} className="text-emerald-700" />
            Upcoming Stops ({upcoming.length} remaining)
          </span>
          {curIdx < total - 1 && (
            <button
              type="button"
              onClick={() => {
                const next = curIdx + 1;
                setFocusedStopStepIdx(next);
                const st = stopsList[next];
                if (st) {
                  setHighlightedStop({
                    feed_id: selectedRoute?.feed_id || selectedNetwork || "mtc",
                    stop_id: st.stop_id,
                    stop_name: st.stop_name,
                    stop_lat: st.stop_lat,
                    stop_lon: st.stop_lon,
                  });
                  setFocusCenter([st.stop_lon, st.stop_lat]);
                }
              }}
              className="rounded-full bg-emerald-600 px-2.5 py-0.5 text-[10px] font-bold text-white hover:bg-emerald-700 cursor-pointer"
            >
              Next Stop →
            </button>
          )}
        </div>
        <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
          {upcoming.map((s, idx) => {
            const isNext = idx === 0;
            const globalNum = curIdx + idx + 1;
            return (
              <button
                key={`${s.stop_id}-${globalNum}`}
                type="button"
                onClick={() => {
                  setFocusedStopStepIdx(curIdx + idx);
                  setHighlightedStop({
                    feed_id: selectedRoute?.feed_id || selectedNetwork || "mtc",
                    stop_id: s.stop_id,
                    stop_name: s.stop_name,
                    stop_lat: s.stop_lat,
                    stop_lon: s.stop_lon,
                  });
                  setFocusCenter([s.stop_lon, s.stop_lat]);
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                  isNext ? "bg-emerald-600 text-white shadow-xs" : "bg-white/90 text-slate-800 hover:bg-white"
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-black ${
                      isNext ? "bg-white text-emerald-700" : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {globalNum}
                  </span>
                  <span className="truncate font-semibold">{s.stop_name}</span>
                </div>
                <span className={`shrink-0 text-[10px] font-bold tabular-nums ${isNext ? "text-emerald-100" : "text-slate-500"}`}>
                  {isNext ? "CURRENT" : s.departure_time || s.arrival_time || "—"}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const tabs: { id: ModuleTab; label: string; icon: React.ReactNode }[] = [
    { id: "routes", label: "Route Search", icon: <Bus size={15} /> },
    { id: "stops", label: "Stop Discovery", icon: <MapPin size={15} /> },
    { id: "schedules", label: "Schedules", icon: <Clock size={15} /> },
    { id: "journey", label: "Journey Planner", icon: <Navigation size={15} /> },
    { id: "live", label: "Live Bus Map", icon: <Radio size={15} /> },
  ];

  return (
    <div className="fixed inset-0 flex h-[100dvh] w-screen flex-col overflow-hidden bg-[#eef2f7] text-slate-900 select-none sm:select-auto">
      {showSplash && <SplashScreen onComplete={() => setShowSplash(false)} />}

      {/* Fixed Glassmorphic Deep-Navy Navigation Bar */}
      <header className="ztransit-fixed-chrome fixed top-0 right-0 left-0 z-30 flex h-16 shrink-0 items-center justify-between gap-3 border-b border-cyan-400/20 bg-gradient-to-r from-[#090f1e] via-[#0f172a] to-[#172554] px-4 sm:px-6 text-white shadow-lg">
        {/* Redesigned ZTransit Bus-Crest Brand Button */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setShowSplash(true)}
            title="Replay ZTransit Intro"
            className="group flex items-center gap-2.5 rounded-2xl border border-white/15 bg-white/8 px-2.5 py-1.5 shadow-sm backdrop-blur transition hover:border-cyan-400/50 hover:bg-white/14 cursor-pointer"
          >
            <div className="relative flex h-9 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 via-indigo-700 to-cyan-500 shadow-inner">
              <svg viewBox="0 0 64 40" className="h-7 w-10" aria-label="ZTransit Bus Crest">
                <defs>
                  <linearGradient id="dashCoachGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#f8fafc" />
                    <stop offset="100%" stopColor="#cbd5e1" />
                  </linearGradient>
                </defs>
                <rect x="14" y="3" width="14" height="3" rx="1.5" fill="#93c5fd" />
                <rect x="34" y="3" width="14" height="3" rx="1.5" fill="#93c5fd" />
                <path
                  d="M6,7 L51,7 Q58,7 60,17 L60,30 Q60,33 55,33 L8,33 Q5,33 5,28 L5,11 Q5,7 6,7 Z"
                  fill="url(#dashCoachGrad)"
                />
                <path d="M8,10 L46,10 L48,20 L8,20 Z" fill="#0f172a" />
                <path d="M50,10 L56,10 Q58,13 59,20 L50,20 Z" fill="#0284c7" />
                <path d="M6,23 L59,23 L59,26.5 L6,26.5 Z" fill="#2563eb" />
                <path
                  d="M11,22 L21,22 L13,29 L23,29"
                  stroke="#34d399"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  fill="none"
                />
                <circle cx="57" cy="28" r="2.1" fill="#fde047" />
                <circle cx="17" cy="34" r="4.8" fill="#0f172a" stroke="#e2e8f0" strokeWidth="1.6" />
                <circle cx="47" cy="34" r="4.8" fill="#0f172a" stroke="#e2e8f0" strokeWidth="1.6" />
              </svg>
            </div>
            <span className="font-display text-xl font-black tracking-tight text-white">
              <span className="bg-gradient-to-r from-cyan-300 to-emerald-300 bg-clip-text text-transparent">
                Z
              </span>
              <span>Transit</span>
            </span>
          </button>

          <div className="hidden 2xl:flex items-center gap-1.5 whitespace-nowrap rounded-full border border-emerald-400/30 bg-emerald-500/15 px-3 py-1 text-xs font-bold text-emerald-300">
            <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
            <Globe2 size={14} className="text-emerald-300" />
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
                className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2 xl:px-3 py-1.5 text-[11px] xl:text-xs font-bold transition cursor-pointer ${
                  active
                    ? "bg-gradient-to-r from-cyan-500 to-blue-600 text-white shadow-md shadow-cyan-500/25 ring-1 ring-white/25"
                    : "bg-white/8 text-slate-200 hover:bg-white/15 hover:text-white"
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
          className={`fixed top-16 right-0 left-0 z-30 flex items-center justify-between px-5 py-2 text-xs font-medium border-b ${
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

      {/* Main Split Workspace Locked Beneath Fixed Header */}
      <div className="fixed inset-x-0 top-16 bottom-0 flex overflow-hidden">
        {/* Left Fixed Interactive Side Panel */}
        <aside
          className={`ztransit-fixed-chrome relative z-20 flex shrink-0 flex-col border-r border-slate-200/90 bg-[#f8fafc] transition-all duration-200 ${
            isSidebarOpen ? "w-[365px] lg:w-[425px] max-w-[92vw] overflow-y-auto p-5" : "w-0 overflow-hidden p-0 border-r-0"
          }`}
        >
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
                className="space-y-2.5 rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-xs"
              >
                {/* Source Input + Live Recommendations / Typo Autocorrect + Live GPS */}
                <div className="relative">
                  <label htmlFor="route-source-input" className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    Source
                  </label>
                  <div className="relative flex gap-1.5">
                    <input
                      id="route-source-input"
                      name="routeSource"
                      autoComplete="off"
                      value={routeFromQuery}
                      onFocus={() => setRouteToSuggest(null)}
                      onChange={(e) => {
                        const v = e.target.value;
                        setRouteFromQuery(v);
                        setRouteFromCoords(null);
                        setRouteToSuggest(null);
                        triggerRouteSuggest("from", v);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") setRouteFromSuggest(null);
                      }}
                      placeholder="Source stop or city..."
                      className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs font-medium outline-none transition focus:border-blue-500 focus:bg-white"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setRouteFromSuggest(null);
                        handleUseLiveForRouteSource();
                      }}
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
                  {routeFromSuggest && (routeFromSuggest.did_you_mean || routeFromSuggest.items.length > 0) && (
                    <div className="absolute z-35 mt-1 max-h-56 w-full overflow-y-auto rounded-xl border border-blue-200 bg-white shadow-xl">
                      {routeFromSuggest.did_you_mean && (
                        <button
                          type="button"
                          onClick={() => {
                            setRouteFromQuery(routeFromSuggest.did_you_mean!);
                            setRouteFromSuggest(null);
                          }}
                          className="flex w-full items-center justify-between border-b border-amber-100 bg-amber-50/90 px-3 py-2 text-left text-[11px] font-bold text-amber-800 hover:bg-amber-100 cursor-pointer"
                        >
                          <span>Did you mean: <strong className="text-blue-700 underline">{routeFromSuggest.did_you_mean}</strong>?</span>
                          <span className="rounded bg-amber-200/80 px-1.5 py-0.5 text-[9px] uppercase">Auto-fix</span>
                        </button>
                      )}
                      {routeFromSuggest.items.map((item, idx) => (
                        <button
                          key={`rfs-${idx}-${item.label}`}
                          type="button"
                          onClick={() => {
                            setRouteFromQuery(item.clean_name);
                            setRouteFromSuggest(null);
                          }}
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-blue-50 cursor-pointer"
                        >
                          <div className="min-w-0 truncate">
                            <span className="font-semibold text-slate-800">{item.label}</span>
                            {item.state && <span className="ml-1.5 text-[10px] text-slate-400">{item.state}</span>}
                          </div>
                          <span className="shrink-0 rounded bg-blue-50 px-1.5 py-0.5 text-[9px] font-bold text-blue-700">
                            {item.category}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Destination Input + Live Recommendations / Typo Autocorrect */}
                <div className="relative">
                  <label htmlFor="route-dest-input" className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    Destination
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      id="route-dest-input"
                      name="routeDestination"
                      autoComplete="off"
                      value={routeToQuery}
                      onFocus={() => setRouteFromSuggest(null)}
                      onChange={(e) => {
                        const v = e.target.value;
                        setRouteToQuery(v);
                        setRouteFromSuggest(null);
                        triggerRouteSuggest("to", v);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") setRouteToSuggest(null);
                      }}
                      placeholder="Destination stop or city..."
                      className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs font-medium outline-none transition focus:border-blue-500 focus:bg-white"
                    />
                    <button
                      type="button"
                      title="Swap Source & Destination"
                      onClick={() => {
                        setRouteFromQuery(routeToQuery);
                        setRouteToQuery(routeFromQuery);
                        setRouteFromCoords(null);
                        setRouteFromSuggest(null);
                        setRouteToSuggest(null);
                      }}
                      className="flex shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-slate-600 hover:bg-slate-100 cursor-pointer"
                    >
                      <ArrowLeftRight size={13} />
                    </button>
                  </div>
                  {routeToSuggest && (routeToSuggest.did_you_mean || routeToSuggest.items.length > 0) && (
                    <div className="absolute z-35 mt-1 max-h-56 w-full overflow-y-auto rounded-xl border border-blue-200 bg-white shadow-xl">
                      {routeToSuggest.did_you_mean && (
                        <button
                          type="button"
                          onClick={() => {
                            setRouteToQuery(routeToSuggest.did_you_mean!);
                            setRouteToSuggest(null);
                          }}
                          className="flex w-full items-center justify-between border-b border-amber-100 bg-amber-50/90 px-3 py-2 text-left text-[11px] font-bold text-amber-800 hover:bg-amber-100 cursor-pointer"
                        >
                          <span>Did you mean: <strong className="text-blue-700 underline">{routeToSuggest.did_you_mean}</strong>?</span>
                          <span className="rounded bg-amber-200/80 px-1.5 py-0.5 text-[9px] uppercase">Auto-fix</span>
                        </button>
                      )}
                      {routeToSuggest.items.map((item, idx) => (
                        <button
                          key={`rts-${idx}-${item.label}`}
                          type="button"
                          onClick={() => {
                            setRouteToQuery(item.clean_name);
                            setRouteToSuggest(null);
                          }}
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-blue-50 cursor-pointer"
                        >
                          <div className="min-w-0 truncate">
                            <span className="font-semibold text-slate-800">{item.label}</span>
                            {item.state && <span className="ml-1.5 text-[10px] text-slate-400">{item.state}</span>}
                          </div>
                          <span className="shrink-0 rounded bg-blue-50 px-1.5 py-0.5 text-[9px] font-bold text-blue-700">
                            {item.category}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Bus Number / Route Name + Search CTA */}
                <div className="flex gap-2 pt-0.5">
                  <input
                    id="route-bus-input"
                    name="routeBusQuery"
                    value={routeQuery}
                    onChange={(e) => setRouteQuery(e.target.value)}
                    placeholder="Bus no. or keyword (optional)..."
                    className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs font-semibold outline-none transition focus:border-blue-500 focus:bg-white"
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

              {/* Search History Option (Hidden by default; shown ONLY when clicked) */}
              <div className="rounded-xl border border-slate-200/80 bg-white/90">
                <button
                  type="button"
                  onClick={() => setShowRouteHistory((v) => !v)}
                  className="flex w-full items-center justify-between px-3 py-2 text-left cursor-pointer hover:bg-slate-50/70 rounded-xl transition"
                >
                  <span className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                    <History size={13} className="text-blue-600" />
                    Search History ({routeHistory.length})
                  </span>
                  <span className="flex items-center gap-1 text-[10px] font-bold text-blue-600">
                    {showRouteHistory ? "Hide" : "Show"}
                    {showRouteHistory ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  </span>
                </button>

                {showRouteHistory && (
                  <div className="border-t border-slate-100 px-3 pb-2.5 pt-2">
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-[10px] font-semibold text-slate-400">
                        Click a saved route search to replay
                      </span>
                      {routeHistory.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setRouteHistory([]);
                            localStorage.removeItem(ROUTE_HISTORY_KEY);
                          }}
                          className="flex items-center gap-1 text-[10px] font-bold text-slate-400 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 size={11} /> Clear
                        </button>
                      )}
                    </div>
                    {routeHistory.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {routeHistory.map((h) => (
                          <button
                            key={h.id}
                            type="button"
                            onClick={() => {
                              setSelectedState(h.state);
                              setSelectedNetwork(h.network);
                              setSelectedDistrictKey(h.network !== "all" ? `feed::${h.network}::` : "all");
                              setRouteFromQuery(h.fromQ);
                              setRouteToQuery(h.toQ);
                              setRouteFromCoords(null);
                              setRouteQuery(h.q);
                              setShowRouteHistory(false);
                              handleSearchRoutes({
                                q: h.q,
                                state: h.state,
                                network: h.network,
                                district: "",
                                fromQ: h.fromQ,
                                toQ: h.toQ,
                                autoSelectFirst: true,
                              });
                            }}
                            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-700 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 cursor-pointer"
                          >
                            {h.label}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-400">
                        No route searches saved yet.
                      </p>
                    )}
                  </div>
                )}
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

                  {/* Official Distance / ETA / Ticket Fare / Frequency Metrics */}
                  <div className="mt-2.5 grid grid-cols-2 gap-1.5 rounded-xl border border-blue-100 bg-white/90 p-2 text-center sm:grid-cols-4">
                    <div>
                      <div className="text-[10px] font-bold uppercase text-slate-400">Distance</div>
                      <div className="font-display text-xs font-extrabold text-slate-900">
                        {selectedRoute.distance_km ? `${selectedRoute.distance_km} km` : "—"}
                      </div>
                    </div>
                    <div className="sm:border-l border-slate-200">
                      <div className="text-[10px] font-bold uppercase text-slate-400">Est. Time</div>
                      <div className="font-display text-xs font-extrabold text-emerald-700">
                        {formatDuration(selectedRoute.estimated_duration_min)}
                      </div>
                    </div>
                    <div className="sm:border-l border-slate-200">
                      <div className="text-[10px] font-bold uppercase text-slate-400">Ticket Fare</div>
                      <div className="font-display text-xs font-extrabold text-amber-700">
                        {selectedRoute.route.fare_amount != null ? `₹${selectedRoute.route.fare_amount}` : "Slab"}
                      </div>
                    </div>
                    <div className="sm:border-l border-slate-200">
                      <div className="text-[10px] font-bold uppercase text-slate-400">Frequency</div>
                      <div className="font-display text-xs font-extrabold text-blue-700">
                        {selectedRoute.schedule?.trips_per_day ?? 0}/day
                      </div>
                    </div>
                  </div>
                  {(selectedRoute.route.fare_tiers || selectedRoute.route.fare_source) && (
                    <div className="mt-1.5 rounded-xl border border-emerald-200/80 bg-white/85 px-2.5 py-1.5 text-[10px] text-slate-600">
                      <div className="flex flex-wrap items-center justify-between gap-1 font-bold text-emerald-800">
                        <span>{selectedRoute.route.fare_label}</span>
                        {selectedRoute.route.women_free_eligible && (
                          <span className="rounded bg-pink-100 px-1.5 py-0.5 text-[9px] font-extrabold text-pink-700">
                            Women Free (Vidiyal Payanam)
                          </span>
                        )}
                      </div>
                      {selectedRoute.route.fare_source && (
                        <div className="mt-0.5 text-[9px] text-slate-400">
                          Source: {selectedRoute.route.fare_source}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Route Actions: Upcoming Stops, Live Tracking, Switch Direction, Schedule */}
                  <div className="mt-2.5 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setShowUpcomingStops((v) => !v)}
                      className={`flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold text-white shadow-xs transition cursor-pointer ${
                        showUpcomingStops ? "bg-slate-700 hover:bg-slate-800" : "bg-emerald-600 hover:bg-emerald-700"
                      }`}
                    >
                      <ListOrdered size={13} />
                      {showUpcomingStops ? "Hide Stops" : `Upcoming Stops (${selectedRoute.stops.length})`}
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

              {activeTab === "routes" && renderUpcomingStopsPanel(activeStops)}

              {routeJourneys.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-700">
                      All Route &amp; Interchange Options ({routeJourneys.length})
                    </span>
                    <span className="text-[10px] font-bold text-slate-500">Up to 5 Bus Changes</span>
                  </div>
                  {routeJourneys.map((j, idx) => {
                    const selected = selectedRouteJourneyIdx === idx;
                    return (
                      <div
                        key={`rj-${idx}`}
                        className={`rounded-xl border p-3 transition ${
                          selected
                            ? "border-blue-500 bg-blue-50/75 shadow-xs"
                            : j.is_best
                              ? "border-emerald-300 bg-emerald-50/35 hover:border-blue-400"
                              : "border-slate-200 bg-white hover:border-blue-300"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedRouteJourneyIdx(idx);
                            setSelectedRoute(null);
                            resetStopInspector();
                            setRefitTrigger((n) => n + 1);
                          }}
                          className="w-full text-left cursor-pointer"
                        >
                          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
                            <div className="flex flex-wrap items-center gap-1">
                              {j.is_best && (
                                <span className="rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-black uppercase text-white">
                                  ★ Best Option
                                </span>
                              )}
                              <span className="rounded bg-indigo-100 px-2 py-0.5 text-[10px] font-bold uppercase text-indigo-700">
                                {j.transfers_count === 0
                                  ? "Direct • 0 Changes"
                                  : `${j.transfers_count} Bus Change${j.transfers_count > 1 ? "s" : ""}`}
                              </span>
                              {(j.transport_modes || ["Bus"]).map((m) => (
                                <span key={m} className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                                  {m}
                                </span>
                              ))}
                            </div>
                            <span className="text-[11px] font-extrabold text-emerald-700">
                              {j.total_distance_km} km • {formatDuration(j.estimated_duration_min)}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold text-slate-700">
                            <span>Buses: {j.legs.map((l) => l.route_short_name).join(" → ")}</span>
                            <span className="text-slate-400">•</span>
                            <span className="font-bold text-emerald-700">
                              Fare: {j.fare_label || "Govt. Tariff"}
                            </span>
                          </div>
                          {j.summary && <div className="mt-1 text-[11px] text-indigo-600">{j.summary}</div>}
                        </button>

                        {renderJourneyFlowAndBoarding(j, selected)}

                        {selected && (
                          <div className="mt-2.5 flex flex-wrap gap-2 border-t border-blue-200/70 pt-2">
                            <button
                              type="button"
                              onClick={() => setShowUpcomingStops((v) => !v)}
                              className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-white cursor-pointer ${
                                showUpcomingStops ? "bg-slate-700 hover:bg-slate-800" : "bg-emerald-600 hover:bg-emerald-700"
                              }`}
                            >
                              <ListOrdered size={12} />
                              {showUpcomingStops ? "Hide Stops" : "View Upcoming Stops"}
                            </button>
                            {j.has_live_tracking && j.legs[0] && (
                              <button
                                type="button"
                                onClick={() => {
                                  setLiveStateFilter(j.legs[0].state || "All India");
                                  setLiveSearchInput(j.legs[0].route_short_name);
                                  setActiveTab("live");
                                }}
                                className="flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-blue-700 cursor-pointer"
                              >
                                <LocateFixed size={12} /> Live Track
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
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
                      onClick={() => {
                        setSelectedRouteJourneyIdx(null);
                        handleSelectRoute(r.route_id, r.feed_id, 0);
                      }}
                      className={`w-full rounded-xl border p-3 text-left transition cursor-pointer ${
                        selected
                          ? "border-blue-500 bg-blue-50/70 shadow-xs"
                          : "border-slate-200 bg-white hover:border-blue-300 hover:bg-slate-50"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="font-display text-sm font-extrabold text-blue-700">
                            {r.route_short_name}
                          </span>
                          <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-bold text-blue-700">
                            {r.mode_label || "Bus"}
                          </span>
                          {r.has_realtime && (
                            <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                              ● Live GPS
                            </span>
                          )}
                        </div>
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
                      <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-[10px] font-bold text-emerald-700">
                        <span>Fare: {r.fare_label || "Govt. Tariff"}</span>
                        {r.women_free_eligible && (
                          <span className="rounded bg-pink-50 px-1.5 py-0.5 text-[9px] text-pink-700">
                            Women Free (Ord)
                          </span>
                        )}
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

              <div className="grid grid-cols-1 gap-2">
                <button
                  type="button"
                  onClick={handleUseMyLocation}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50/70 py-2.5 text-xs font-bold text-blue-700 transition hover:bg-blue-100 cursor-pointer"
                >
                  <Crosshair size={15} />
                  Use My Location (Nearest Bus Stands)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab("live");
                    handleUseLiveNearbyBuses();
                  }}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/80 py-2 text-xs font-bold text-emerald-700 transition hover:bg-emerald-100 cursor-pointer"
                >
                  <Radio size={14} />
                  See Nearby Moving Buses Live →
                </button>
              </div>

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

              {stopAccessError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
                  {stopAccessError}
                </div>
              )}

              {stopAccessPlan && (
                <div className="rounded-2xl border border-cyan-300 bg-gradient-to-b from-cyan-50/85 to-white p-3.5 shadow-sm space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider text-cyan-800">
                        <Footprints size={12} /> How to Reach This Bus Stop
                      </div>
                      <div className="mt-0.5 text-sm font-extrabold text-slate-900 truncate">
                        {stopAccessPlan.stop_name}
                      </div>
                      <div className="text-[11px] text-slate-600">
                        {stopAccessPlan.distance_km} km away • Walk {formatDuration(stopAccessPlan.walk_duration_min)} • Auto{" "}
                        {formatDuration(stopAccessPlan.auto_duration_min)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setStopAccessPlan(null)}
                      className="rounded-lg border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-bold text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      Close
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {stopAccessPlan.transports.map((tr, tIdx) => (
                      <div key={`acc-tr-${tIdx}`} className="rounded-xl border border-slate-200/80 bg-white px-2.5 py-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-extrabold text-slate-900">{tr.mode}</span>
                          <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                            {formatDuration(tr.duration_min)} • {tr.fare_display}
                          </span>
                        </div>
                        {tr.board_stop_name && (
                          <div className="mt-0.5 text-[11px] text-slate-600">
                            Board at: <strong>{tr.board_stop_name}</strong>
                          </div>
                        )}
                        {tr.next_departures.length > 0 && (
                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            <span className="text-[10px] font-bold text-blue-700">Next arrivals:</span>
                            {tr.next_departures.map((depT, dIdx) => (
                              <span
                                key={`dep-${dIdx}`}
                                className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-bold text-blue-700 tabular-nums"
                              >
                                {formatTransitTime(depT)}
                              </span>
                            ))}
                          </div>
                        )}
                        {tr.note && tr.next_departures.length === 0 && (
                          <div className="mt-0.5 text-[10px] text-slate-500">{tr.note}</div>
                        )}
                      </div>
                    ))}
                  </div>

                  {stopAccessPlan.next_stop_departures.length > 0 && (
                    <div className="border-t border-cyan-100 pt-2">
                      <div className="mb-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                        Upcoming Buses Departing {stopAccessPlan.stop_name}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {stopAccessPlan.next_stop_departures.slice(0, 6).map((dep, dIdx) => (
                          <span
                            key={`st-dep-${dIdx}`}
                            className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700"
                          >
                            <strong className="text-blue-700">{dep.route_short_name}</strong> @ {formatTransitTime(dep.departure_time)}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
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
                        <div className="mt-2.5 flex flex-wrap gap-1.5">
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
                            disabled={stopAccessLoading}
                            onClick={() => handleFetchStopAccessPlan(s)}
                            className="inline-flex items-center gap-1 rounded-lg border border-cyan-300 bg-cyan-50 px-2.5 py-1 text-xs font-bold text-cyan-800 hover:bg-cyan-100 cursor-pointer"
                          >
                            <Footprints size={12} />
                            {stopAccessLoading && highlightedStop?.stop_id === s.stop_id ? "Loading..." : "How to Reach"}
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
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] font-semibold text-slate-600">
                      {selectedRoute.distance_km && <span>{selectedRoute.distance_km} km</span>}
                      {selectedRoute.estimated_duration_min && <span>{formatDuration(selectedRoute.estimated_duration_min)}</span>}
                      {selectedRoute.route.fare_label && (
                        <span className="rounded bg-emerald-100/80 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                          {selectedRoute.route.fare_label}
                        </span>
                      )}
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

              <form
                onSubmit={(e) => {
                  setJourneyFromSuggest(null);
                  setJourneyToSuggest(null);
                  handlePlanJourney(e);
                }}
                className="space-y-2.5 rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-xs"
              >
                <div className="relative">
                  <label htmlFor="journey-source-input" className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    Source
                  </label>
                  <input
                    id="journey-source-input"
                    name="journeySource"
                    autoComplete="off"
                    value={fromQuery}
                    onChange={(e) => {
                      const val = e.target.value;
                      setFromQuery(val);
                      setFromStop(null);
                      triggerJourneySuggest("from", val);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setJourneyFromSuggest(null);
                    }}
                    placeholder="Enter source city or bus stand..."
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm outline-none focus:border-blue-500 focus:bg-white"
                  />
                  {journeyFromSuggest && (journeyFromSuggest.did_you_mean || journeyFromSuggest.items.length > 0) && (
                    <div className="mt-1.5 rounded-xl border border-slate-200 bg-slate-50/90 p-2 space-y-1.5">
                      {journeyFromSuggest.did_you_mean && (
                        <button
                          type="button"
                          onClick={() => {
                            setFromQuery(journeyFromSuggest.did_you_mean!);
                            setJourneyFromSuggest(null);
                          }}
                          className="flex w-full items-center justify-between rounded-lg bg-amber-100/90 px-2.5 py-1.5 text-left text-[11px] font-bold text-amber-900 hover:bg-amber-200/80 cursor-pointer"
                        >
                          <span>Did you mean: <strong className="text-blue-700 underline">{journeyFromSuggest.did_you_mean}</strong>?</span>
                          <span className="text-[9px] uppercase text-amber-700">Apply</span>
                        </button>
                      )}
                      {journeyFromSuggest.items.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {journeyFromSuggest.items.slice(0, 5).map((item, idx) => (
                            <button
                              key={`jfs-${idx}-${item.clean_name}`}
                              type="button"
                              onClick={() => {
                                setFromQuery(item.clean_name);
                                setJourneyFromSuggest(null);
                              }}
                              className="rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:border-blue-400 hover:bg-blue-50 hover:text-blue-700 cursor-pointer"
                            >
                              {item.clean_name}
                            </button>
                          ))}
                        </div>
                      )}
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
                      setJourneyFromSuggest(null);
                      setJourneyToSuggest(null);
                    }}
                    className="flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-200 cursor-pointer"
                  >
                    <ArrowLeftRight size={12} /> Swap Source / Destination
                  </button>
                </div>

                <div className="relative">
                  <label htmlFor="journey-dest-input" className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    Destination
                  </label>
                  <input
                    id="journey-dest-input"
                    name="journeyDestination"
                    autoComplete="off"
                    value={toQuery}
                    onChange={(e) => {
                      const val = e.target.value;
                      setToQuery(val);
                      setToStop(null);
                      triggerJourneySuggest("to", val);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setJourneyToSuggest(null);
                    }}
                    placeholder="Enter destination city or bus stand..."
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm outline-none focus:border-blue-500 focus:bg-white"
                  />
                  {journeyToSuggest && (journeyToSuggest.did_you_mean || journeyToSuggest.items.length > 0) && (
                    <div className="mt-1.5 rounded-xl border border-slate-200 bg-slate-50/90 p-2 space-y-1.5">
                      {journeyToSuggest.did_you_mean && (
                        <button
                          type="button"
                          onClick={() => {
                            setToQuery(journeyToSuggest.did_you_mean!);
                            setJourneyToSuggest(null);
                          }}
                          className="flex w-full items-center justify-between rounded-lg bg-amber-100/90 px-2.5 py-1.5 text-left text-[11px] font-bold text-amber-900 hover:bg-amber-200/80 cursor-pointer"
                        >
                          <span>Did you mean: <strong className="text-blue-700 underline">{journeyToSuggest.did_you_mean}</strong>?</span>
                          <span className="text-[9px] uppercase text-amber-700">Apply</span>
                        </button>
                      )}
                      {journeyToSuggest.items.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {journeyToSuggest.items.slice(0, 5).map((item, idx) => (
                            <button
                              key={`jts-${idx}-${item.clean_name}`}
                              type="button"
                              onClick={() => {
                                setToQuery(item.clean_name);
                                setJourneyToSuggest(null);
                              }}
                              className="rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:border-blue-400 hover:bg-blue-50 hover:text-blue-700 cursor-pointer"
                            >
                              {item.clean_name}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={journeyLoading}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  {journeyLoading ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />}
                  Plan Journey (Up to 5 Changes)
                </button>
              </form>

              {/* Journey Search History Option (Hidden by default; shown ONLY when clicked) */}
              <div className="rounded-xl border border-slate-200/80 bg-white/90">
                <button
                  type="button"
                  onClick={() => setShowJourneyHistory((v) => !v)}
                  className="flex w-full items-center justify-between px-3 py-2 text-left cursor-pointer hover:bg-slate-50/70 rounded-xl transition"
                >
                  <span className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                    <History size={13} className="text-blue-600" />
                    Search History ({journeyHistory.length})
                  </span>
                  <span className="flex items-center gap-1 text-[10px] font-bold text-blue-600">
                    {showJourneyHistory ? "Hide" : "Show"}
                    {showJourneyHistory ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  </span>
                </button>

                {showJourneyHistory && (
                  <div className="border-t border-slate-100 px-3 pb-2.5 pt-2">
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-[10px] font-semibold text-slate-400">
                        Click a saved journey to re-plan
                      </span>
                      {journeyHistory.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setJourneyHistory([]);
                            localStorage.removeItem(JOURNEY_HISTORY_KEY);
                          }}
                          className="flex items-center gap-1 text-[10px] font-bold text-slate-400 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 size={11} /> Clear
                        </button>
                      )}
                    </div>
                    {journeyHistory.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {journeyHistory.map((h) => (
                          <button
                            key={h.id}
                            type="button"
                            onClick={() => {
                              setFromQuery(h.fromQ);
                              setToQuery(h.toQ);
                              setFromStop(null);
                              setToStop(null);
                              setShowJourneyHistory(false);
                              handlePlanJourney(undefined, h.fromQ, h.toQ);
                            }}
                            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 cursor-pointer"
                          >
                            {h.label}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-400">
                        No recent journeys saved yet.
                      </p>
                    )}
                  </div>
                )}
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
                    <div
                      key={idx}
                      className={`rounded-xl border p-3 transition ${
                        selected
                          ? "border-blue-500 bg-blue-50/75 shadow-xs"
                          : j.is_best
                            ? "border-emerald-300 bg-emerald-50/35 hover:border-blue-400"
                            : "border-slate-200 bg-white hover:border-blue-300"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedJourneyIdx(idx);
                          setHighlightedStop(null);
                          resetStopInspector();
                          setRefitTrigger((n) => n + 1);
                        }}
                        className="w-full text-left cursor-pointer"
                      >
                        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1">
                            {j.is_best && (
                              <span className="rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-black uppercase text-white">
                                ★ Best Option
                              </span>
                            )}
                            <span
                              className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                                j.type === "interstate"
                                  ? "bg-violet-100 text-violet-700"
                                  : j.transfers_count === 0
                                    ? "bg-emerald-100 text-emerald-700"
                                    : "bg-amber-100 text-amber-700"
                              }`}
                            >
                              {j.transfers_count === 0
                                ? "Direct • 0 Changes"
                                : `${j.transfers_count} Bus Change${j.transfers_count > 1 ? "s" : ""}`}
                            </span>
                            {(j.transport_modes || ["Bus"]).map((m) => (
                              <span key={m} className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                                {m}
                              </span>
                            ))}
                          </div>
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

                        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1 text-[11px]">
                          <span className="font-semibold text-indigo-700">{j.summary || "Transit Route"}</span>
                          <span className="font-bold text-emerald-700">
                            Fare: {j.fare_label || "Govt. Tariff"}
                          </span>
                        </div>
                      </button>

                      {renderJourneyFlowAndBoarding(j, selected)}

                      {selected && j.has_live_tracking && j.legs[0] && (
                        <div className="mt-2 border-t border-blue-200/60 pt-2">
                          <button
                            type="button"
                            onClick={() => {
                              setLiveStateFilter(j.legs[0].state || "All India");
                              setLiveSearchInput(j.legs[0].route_short_name);
                              setActiveTab("live");
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-blue-700 cursor-pointer"
                          >
                            <LocateFixed size={12} /> Track Live Vehicles on Leg 1
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {journeys.length > 0 && activeStops.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowUpcomingStops((v) => !v)}
                  className={`flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-bold text-white shadow-sm transition cursor-pointer ${
                    showUpcomingStops ? "bg-slate-700 hover:bg-slate-800" : "bg-emerald-600 hover:bg-emerald-700"
                  }`}
                >
                  <ListOrdered size={14} />
                  {showUpcomingStops ? "Hide Upcoming Stops" : `Show Upcoming Stops (${activeStops.length})`}
                </button>
              )}

              {activeTab === "journey" && renderUpcomingStopsPanel(activeStops)}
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

              {/* Nearby Moving Buses + 1 km–250 km Coverage Boundary & Road-Eye View */}
              <div className="rounded-2xl border border-blue-200 bg-blue-50/70 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-blue-800">
                    Nearby Moving Buses
                  </span>
                  <span className="rounded-full bg-blue-600 px-2 py-0.5 text-[10px] font-extrabold text-white tabular-nums">
                    {liveRadiusKm} km Zone{liveNearbyCoords ? ` • ${filteredLiveVehicles.length} live` : ""}
                  </span>
                </div>

                {/* Preset Radius Chips starting at 1 km */}
                <div className="flex flex-wrap gap-1">
                  {[1, 2, 5, 10, 25, 50, 100, 250].map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setLiveRadiusKm(r)}
                      className={`rounded-md px-2 py-0.5 text-[10px] font-bold transition cursor-pointer ${
                        liveRadiusKm === r
                          ? "bg-blue-600 text-white shadow-xs"
                          : "bg-white text-slate-600 hover:bg-blue-100"
                      }`}
                    >
                      {r === 250 ? "Max (250km)" : `${r} km`}
                    </button>
                  ))}
                </div>

                {/* Smooth Precision Radius Slider (1 km to 250 km) */}
                <div className="flex items-center gap-2 px-0.5">
                  <span className="text-[10px] font-bold text-slate-500">1 km</span>
                  <input
                    type="range"
                    aria-label="Nearby buses radius in kilometers"
                    min={1}
                    max={250}
                    value={liveRadiusKm}
                    onChange={(e) => setLiveRadiusKm(Number(e.target.value))}
                    className="h-1.5 flex-1 cursor-pointer accent-blue-600"
                  />
                  <span className="text-[10px] font-bold text-slate-500">250 km</span>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={handleUseLiveNearbyBuses}
                    className="flex flex-1 min-w-[140px] items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-2.5 py-2 text-xs font-bold text-white shadow-xs hover:bg-blue-700 cursor-pointer"
                  >
                    <Crosshair size={14} />
                    {liveNearbyCoords ? `Nearby (${liveNearbyCoords.label})` : "Find Nearby Live Buses"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!liveNearbyCoords) {
                        handleUseLiveNearbyBuses();
                      }
                      setRoadViewTrigger((n) => n + 1);
                    }}
                    title="Drop to Street-Level From-the-Road 3D View"
                    className="flex items-center justify-center gap-1 rounded-xl border border-cyan-500 bg-cyan-50 px-2.5 py-2 text-xs font-extrabold text-cyan-800 hover:bg-cyan-100 cursor-pointer"
                  >
                    <Navigation size={13} />
                    Road View
                  </button>
                  {liveNearbyCoords && (
                    <button
                      type="button"
                      onClick={() => {
                        setLiveNearbyCoords(null);
                        setViewportTarget(stateCenters["All India"]);
                        loadLiveVehicles(liveStateFilter, null, liveRadiusKm, liveSearchInput);
                      }}
                      className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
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

              {/* Tracked Bus Locked Card with Direction, Origin -> Destination, Nearest & Next Stop */}
              {trackedVehicle && (
                <div className="rounded-2xl border-2 border-emerald-500 bg-emerald-50/90 p-3.5 shadow-sm">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="h-2.5 w-2.5 shrink-0 animate-ping rounded-full bg-emerald-600" />
                      <span className="font-display text-sm font-black text-slate-900 truncate">
                        Bus {trackedVehicle.vehicle_id}
                      </span>
                      {(trackedInsight?.route_short_name || trackedVehicle.route_id) && (
                        <span className="shrink-0 rounded-md bg-blue-600 px-2 py-0.5 text-[10px] font-extrabold text-white">
                          Route {trackedInsight?.route_short_name || trackedVehicle.route_id}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setTrackedVehicle(null);
                        setTrackedInsight(null);
                      }}
                      className="shrink-0 text-[11px] font-bold text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      Unlock
                    </button>
                  </div>

                  <div className="mt-1 text-xs font-semibold text-slate-700">
                    {trackedVehicle.state} • {trackedVehicle.network_name}
                  </div>

                  {trackedInsightLoading ? (
                    <div className="mt-2 flex items-center gap-1.5 text-[11px] font-semibold text-blue-700">
                      <Loader2 size={12} className="animate-spin" />
                      Resolving route endpoints, next stop &amp; direction...
                    </div>
                  ) : trackedInsight ? (
                    <div className="mt-2 space-y-1 rounded-xl border border-emerald-200 bg-white/85 p-2.5 text-[11px]">
                      {trackedInsight.origin_stop && trackedInsight.destination_stop && (
                        <div className="font-bold text-slate-900">
                          {trackedInsight.origin_stop} → {trackedInsight.destination_stop}
                        </div>
                      )}
                      {trackedInsight.next_stop_name && (
                        <div className="font-bold text-emerald-700">
                          Next Stop: {trackedInsight.next_stop_name}
                          {trackedInsight.next_stop_distance_km != null ? ` (${trackedInsight.next_stop_distance_km} km ahead)` : ""}
                        </div>
                      )}
                      {trackedInsight.nearest_stop_name && (
                        <div className="font-semibold text-blue-700">
                          Nearest Stop: {trackedInsight.nearest_stop_name}
                          {trackedInsight.nearest_stop_distance_km != null ? ` (${trackedInsight.nearest_stop_distance_km} km)` : ""}
                        </div>
                      )}
                      {trackedInsight.direction_label && (
                        <div className="font-semibold text-slate-600">
                          Direction Heading: {trackedInsight.direction_label}
                        </div>
                      )}
                    </div>
                  ) : null}

                  <div className="mt-2 flex flex-wrap gap-3 text-[11px] font-bold text-emerald-800">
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

                  {/* Collapsible Live States Color Legend Option (Hidden by default; expands on click) */}
                  <div className="rounded-xl border border-slate-200 bg-white">
                    <div className="flex items-center justify-between gap-2 px-3 py-2">
                      <button
                        type="button"
                        onClick={() => setShowStateLegend((v) => !v)}
                        className="flex flex-1 items-center justify-between text-left cursor-pointer"
                      >
                        <span className="flex items-center gap-2 text-xs font-bold text-slate-700">
                          <Globe2 size={13} className="text-blue-600" />
                          Live States Color Legend
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                            {liveStateFilter === "All India" ? `${liveData.state_breakdown.length} states` : liveStateFilter}
                          </span>
                        </span>
                        <span className="flex items-center gap-1 text-[10px] font-bold text-blue-600 mr-1">
                          {showStateLegend ? "Hide" : "Select"}
                          {showStateLegend ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setLiveNearbyCoords(null);
                          setLiveStateFilter("All India");
                          if (stateCenters["All India"]) setViewportTarget(stateCenters["All India"]);
                        }}
                        className={`shrink-0 rounded-md px-2 py-0.5 text-[11px] font-bold cursor-pointer ${
                          liveStateFilter === "All India" && !liveNearbyCoords
                            ? "bg-blue-600 text-white"
                            : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                        }`}
                      >
                        All India
                      </button>
                    </div>
                    {showStateLegend && (
                      <div className="grid grid-cols-1 gap-1.5 border-t border-slate-100 p-2.5 max-h-64 overflow-y-auto">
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
                    )}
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
                            onClick={() => handleInspectAndTrackVehicle(v)}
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

        {/* Right: Interactive MapLibre Canvas with Fixed Sidebar Collapse/Expand Toggle */}
        <main className="relative min-w-0 flex-1 h-full overflow-hidden">
          <button
            type="button"
            onClick={() => setIsSidebarOpen((v) => !v)}
            title={isSidebarOpen ? "Collapse Side Panel" : "Expand Side Panel"}
            className="ztransit-fixed-chrome absolute top-4 left-4 z-30 flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200/90 bg-white/95 text-slate-700 shadow-lg backdrop-blur transition hover:bg-blue-50 hover:text-blue-600 cursor-pointer"
          >
            {isSidebarOpen ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
          </button>

          <TransitMap
            shape={activeShape}
            stops={activeTab === "routes" || activeTab === "schedules" || activeTab === "journey" ? activeStops : []}
            accessPath={activeTab === "stops" ? stopAccessPlan?.shape || [] : []}
            highlightedStop={activeTab === "stops" || activeTab === "schedules" || activeTab === "journey" || activeTab === "routes" ? highlightedStop : null}
            liveVehicles={activeTab === "live" ? filteredLiveVehicles : []}
            liveRadiusZone={
              activeTab === "live" && liveNearbyCoords
                ? { lat: liveNearbyCoords.lat, lon: liveNearbyCoords.lon, radiusKm: liveRadiusKm }
                : null
            }
            roadViewTrigger={roadViewTrigger}
            trackedVehicle={activeTab === "live" ? trackedVehicle : null}
            trackedInsight={activeTab === "live" ? trackedInsight : null}
            onSelectVehicle={handleInspectAndTrackVehicle}
            userLocation={userLocation}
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
