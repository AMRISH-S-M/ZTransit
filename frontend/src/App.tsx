import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeftRight,
  Bus,
  Clock,
  Crosshair,
  Globe2,
  Loader2,
  MapPin,
  Navigation,
  Play,
  Radio,
  RefreshCw,
  Search,
  Sparkles,
  Square,
} from "lucide-react";
import {
  api,
  type DepartureItem,
  type GeocodeSuggestion,
  type IndiaFeed,
  type JourneyOption,
  type LiveVehiclesResponse,
  type RouteDetail,
  type RouteSummary,
  type StopSummary,
} from "./api/client";
import { SplashScreen } from "./components/SplashScreen";
import { TransitMap } from "./components/TransitMap";

type ModuleTab = "routes" | "stops" | "schedules" | "journey" | "live";

const QUICK_ROUTES = [
  { label: "Chennai 21G", q: "21G", state: "Tamil Nadu", feed: "mtc" },
  { label: "TNSTC Salem", q: "Salem", state: "Tamil Nadu", feed: "tnstc" },
  { label: "KSRTC Mysuru", q: "Mysuru", state: "Karnataka", feed: "ksrtc" },
  { label: "APSRTC Tirupati", q: "Tirupati", state: "Andhra Pradesh", feed: "apsrtc" },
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

export function App() {
  const [showSplash, setShowSplash] = useState(true);
  const [activeTab, setActiveTab] = useState<ModuleTab>("routes");
  const [apiError, setApiError] = useState<string | null>(null);

  // All-India Catalogue & State/District Filters
  const [states, setStates] = useState<string[]>(["All India", "Tamil Nadu"]);
  const [feeds, setFeeds] = useState<IndiaFeed[]>([]);
  const [stateCenters, setStateCenters] = useState<Record<string, [number, number, number]>>({});
  const [selectedState, setSelectedState] = useState<string>("All India");
  const [selectedNetwork, setSelectedNetwork] = useState<string>("all");
  const [ingestingFeed, setIngestingFeed] = useState<string | null>(null);
  const [viewportTarget, setViewportTarget] = useState<[number, number, number] | null>(null);

  // Module 1: Route Search
  const [routeQuery, setRouteQuery] = useState("21G");
  const [routes, setRoutes] = useState<RouteSummary[]>([]);
  const [routesLoading, setRoutesLoading] = useState(false);
  const [selectedRoute, setSelectedRoute] = useState<RouteDetail | null>(null);
  const [routeDirection, setRouteDirection] = useState<0 | 1>(0);
  const [routeDetailLoading, setRouteDetailLoading] = useState(false);

  // Module 2: Stop Discovery (+ Nominatim Place Suggestions like "Hastampatti, Salem")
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

  // Module 4: Journey Planner (Intra-city, Inter-district, State-to-State + 3D Bus Preview)
  const [fromQuery, setFromQuery] = useState("Salem");
  const [toQuery, setToQuery] = useState("Chennai");
  const [fromSuggestions, setFromSuggestions] = useState<StopSummary[]>([]);
  const [toSuggestions, setToSuggestions] = useState<StopSummary[]>([]);
  const [fromStop, setFromStop] = useState<StopSummary | null>(null);
  const [toStop, setToStop] = useState<StopSummary | null>(null);
  const [journeys, setJourneys] = useState<JourneyOption[]>([]);
  const [journeyLoading, setJourneyLoading] = useState(false);
  const [journeyMsg, setJourneyMsg] = useState<string | null>(null);
  const [selectedJourneyIdx, setSelectedJourneyIdx] = useState<number>(0);
  const [previewShape, setPreviewShape] = useState<[number, number][]>([]);
  const [previewPoint, setPreviewPoint] = useState<[number, number] | null>(null);
  const [previewBearing, setPreviewBearing] = useState<number>(90);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [refitTrigger, setRefitTrigger] = useState(0);

  // Module 5: All-India Live Bus Map (State-colored)
  const [liveData, setLiveData] = useState<LiveVehiclesResponse | null>(null);
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveStateFilter, setLiveStateFilter] = useState<string>("All India");
  const [liveRouteFilter, setLiveRouteFilter] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(true);

  const feedsInSelectedState = useMemo(() => {
    if (selectedState === "All India") return feeds;
    return feeds.filter((f) => f.state === selectedState);
  }, [feeds, selectedState]);

  // Initial load: India feeds + sample route & stops
  useEffect(() => {
    api
      .getIndiaFeeds()
      .then((res) => {
        setStates(res.states);
        setFeeds(res.feeds);
        setStateCenters(res.state_centers);
      })
      .catch((err) => setApiError(err.message));

    handleSearchRoutesText("21G", "Tamil Nadu", "mtc", true);
    handleSearchStopsAndPlaces("Hastampatti, Salem", "Tamil Nadu", "all");
  }, []);

  const loadLiveVehicles = async (st = liveStateFilter) => {
    setLiveLoading(true);
    try {
      const res = await api.getLiveVehicles(st, "all");
      setLiveData(res);
      setApiError(null);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Failed to load live GPS feed");
    } finally {
      setLiveLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab !== "live") return;
    loadLiveVehicles(liveStateFilter);
    if (!autoRefresh) return;
    const id = setInterval(() => loadLiveVehicles(liveStateFilter), 15000);
    return () => clearInterval(id);
  }, [activeTab, autoRefresh, liveStateFilter]);

  // Smooth 3D Bus Preview animation along polyline with interpolation & bearing
  useEffect(() => {
    if (!isPreviewing || previewShape.length < 2) return;
    // Build smoothly sampled path (~180 frames)
    const totalPts = previewShape.length;
    const step = Math.max(1, Math.floor(totalPts / 140));
    let idx = 0;

    const id = setInterval(() => {
      const nextIdx = idx + step < totalPts ? idx + step : 0;
      const currPt = previewShape[idx];
      const nextPt = previewShape[nextIdx] || currPt;
      setPreviewPoint(currPt);
      if (currPt[0] !== nextPt[0] || currPt[1] !== nextPt[1]) {
        setPreviewBearing(computeBearing(currPt, nextPt));
      }
      idx = nextIdx;
    }, 80);

    return () => clearInterval(id);
  }, [isPreviewing, previewShape]);

  const handleStateChange = (newState: string) => {
    setSelectedState(newState);
    setSelectedNetwork("all");
    if (stateCenters[newState]) {
      setViewportTarget(stateCenters[newState]);
    }
  };

  const handleNetworkChange = async (newFeedId: string) => {
    setSelectedNetwork(newFeedId);
    if (newFeedId !== "all") {
      const meta = feeds.find((f) => f.feed_id === newFeedId);
      if (meta && !meta.is_cached) {
        setIngestingFeed(meta.name);
        try {
          await api.ingestFeed(newFeedId);
          setFeeds((prev) =>
            prev.map((f) => (f.feed_id === newFeedId ? { ...f, is_cached: true } : f))
          );
        } catch (err) {
          setApiError(err instanceof Error ? err.message : "Failed to load feed");
        } finally {
          setIngestingFeed(null);
        }
      }
      if (meta && stateCenters[meta.state]) {
        setViewportTarget(stateCenters[meta.state]);
      }
    }
  };

  const handleSearchRoutesText = async (
    q: string,
    st = selectedState,
    net = selectedNetwork,
    autoSelectFirst = false
  ) => {
    setRoutesLoading(true);
    setApiError(null);
    try {
      const res = await api.searchRoutes(q, st, net);
      setRoutes(res);
      if (autoSelectFirst && res.length > 0) {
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
    setApiError(null);
    try {
      const detail = await api.getRouteDetail(routeId, feedId, dir);
      setSelectedRoute(detail);
      setRouteDirection(dir);
      setPreviewShape([]);
      setIsPreviewing(false);
      setPreviewPoint(null);
      setHighlightedStop(null);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Failed to load route details");
    } finally {
      setRouteDetailLoading(false);
    }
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
    // Fallback to Nominatim locality -> nearest GTFS stop (e.g. "Hastampatti, Salem" -> "Salem")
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
    setIsPreviewing(false);
    setPreviewPoint(null);

    try {
      const [fStop, tStop] = await Promise.all([
        handleResolveStopForJourney(fQ, overrideFrom ? null : fromStop),
        handleResolveStopForJourney(tQ, overrideTo ? null : toStop),
      ]);

      if (!fStop || !tStop) {
        setJourneyMsg("Could not locate one of those stops. Try selecting a stop or city like Salem, Chennai, Bengaluru, or Tirupati.");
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
        setJourneyMsg(`No bus connection found between ${fStop.stop_name} (${fStop.state}) and ${tStop.stop_name} (${tStop.state}).`);
      }
    } catch (err) {
      setJourneyMsg(err instanceof Error ? err.message : "Failed to plan journey");
    } finally {
      setJourneyLoading(false);
    }
  };

  const filteredLiveVehicles = useMemo(() => {
    const list = liveData?.vehicles || [];
    const q = liveRouteFilter.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (v) =>
        (v.route_id && v.route_id.toLowerCase().includes(q)) ||
        v.vehicle_id.toLowerCase().includes(q) ||
        v.state.toLowerCase().includes(q)
    );
  }, [liveData, liveRouteFilter]);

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

  const activeShape = useMemo(() => {
    if (activeTab === "journey") return previewShape;
    if (activeTab === "routes" || activeTab === "schedules") return selectedRoute?.shape || [];
    return [];
  }, [activeTab, previewShape, selectedRoute]);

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

      {/* Top Navigation Bar */}
      <header className="z-20 flex h-16 shrink-0 items-center justify-between gap-3 border-b border-slate-200/90 bg-white/95 px-4 sm:px-6 shadow-xs backdrop-blur">
        {/* Bus-Structure ZTransit Emblem (no Chennai MTC subtitle) */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setShowSplash(true)}
            title="Replay ZTransit Intro"
            className="flex items-center gap-2.5 rounded-xl py-1 pr-2 transition hover:bg-slate-100 cursor-pointer"
          >
            <svg viewBox="0 0 64 42" className="h-9 w-13 shrink-0 drop-shadow-sm" aria-label="ZTransit Bus Logo">
              <defs>
                <linearGradient id="topLogoBody" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor="#3b82f6" />
                  <stop offset="100%" stopColor="#1d4ed8" />
                </linearGradient>
              </defs>
              {/* Roof AC pod */}
              <rect x="16" y="2" width="28" height="4" rx="2" fill="#93c5fd" />
              {/* Sleek Bus Body */}
              <path
                d="M6,7 L50,7 Q58,7 60,17 L61,30 Q61,34 55,34 L8,34 Q4,34 4,29 L5,11 Q5,7 6,7 Z"
                fill="url(#topLogoBody)"
              />
              {/* Windows */}
              <rect x="9" y="11" width="12" height="8" rx="2" fill="#e0f2fe" />
              <rect x="24" y="11" width="12" height="8" rx="2" fill="#e0f2fe" />
              <path d="M39,11 L54,11 Q57,11 58,19 L39,19 Z" fill="#bae6fd" />
              {/* Z Transit Lightning Stripe integrated into bus side */}
              <path
                d="M10,23 L23,23 L13,29 L26,29"
                stroke="#34d399"
                strokeWidth="2.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                fill="none"
              />
              <rect x="30" y="25" width="22" height="2.5" rx="1.2" fill="#ffffff" opacity="0.85" />
              {/* Headlight & Wheels */}
              <circle cx="58" cy="28" r="2" fill="#fde047" />
              <circle cx="17" cy="35" r="5" fill="#0f172a" stroke="#ffffff" strokeWidth="1.8" />
              <circle cx="47" cy="35" r="5" fill="#0f172a" stroke="#ffffff" strokeWidth="1.8" />
            </svg>
            <span className="font-display text-xl font-black tracking-tight text-slate-900">
              <span className="text-blue-600">Z</span>Transit
            </span>
          </button>

          {/* All-India State Quick Pill */}
          <div className="hidden 2xl:flex items-center gap-1.5 whitespace-nowrap rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-700">
            <Globe2 size={14} className="text-blue-600" />
            <span>India ({feeds.length || 80} networks)</span>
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
                className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2.5 sm:px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                  active
                    ? "bg-blue-600 text-white shadow-sm shadow-blue-600/30"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200/80 hover:text-slate-900"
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
              ? `Downloading & indexing ${ingestingFeed} GTFS data from Reclaim City...`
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
        {/* Left Interactive Sidebar */}
        <aside className="flex w-[370px] lg:w-[410px] shrink-0 flex-col border-r border-slate-200 bg-white overflow-y-auto p-5">
          {/* Shared State & District/Network Filter Bar (for Route Search & Stop Discovery) */}
          {(activeTab === "routes" || activeTab === "stops") && (
            <div className="mb-4 grid grid-cols-2 gap-2 rounded-2xl border border-slate-200 bg-slate-50/80 p-3">
              <div>
                <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  State
                </label>
                <select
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
                <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  District / Network
                </label>
                <select
                  value={selectedNetwork}
                  onChange={(e) => handleNetworkChange(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 outline-none focus:border-blue-500 cursor-pointer"
                >
                  <option value="all">
                    All in {selectedState === "All India" ? "India" : selectedState}
                  </option>
                  {feedsInSelectedState.map((f) => (
                    <option key={f.feed_id} value={f.feed_id}>
                      {f.name} {f.is_cached ? "✓" : "(Load)"}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {/* MODULE 1: ROUTE SEARCH */}
          {activeTab === "routes" && (
            <div className="space-y-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">All-India Bus Route Search</h2>
                <p className="text-xs text-slate-500">
                  Search routes by number, city, or corridor across India
                </p>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSearchRoutesText(routeQuery);
                }}
                className="flex gap-2"
              >
                <input
                  value={routeQuery}
                  onChange={(e) => setRouteQuery(e.target.value)}
                  placeholder="Route no., Salem, Madurai, 21G, Tirupati..."
                  className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm outline-none transition focus:border-blue-500 focus:bg-white focus:ring-2 focus:ring-blue-100"
                />
                <button
                  type="submit"
                  disabled={routesLoading}
                  className="flex items-center justify-center rounded-xl bg-blue-600 px-4 text-white shadow-sm transition hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  {routesLoading ? <Loader2 size={17} className="animate-spin" /> : <Search size={17} />}
                </button>
              </form>

              <div className="flex flex-wrap items-center gap-1.5">
                {QUICK_ROUTES.map((qr) => (
                  <button
                    key={qr.label}
                    type="button"
                    onClick={() => {
                      setSelectedState(qr.state);
                      setSelectedNetwork(qr.feed);
                      setRouteQuery(qr.q);
                      handleSearchRoutesText(qr.q, qr.state, qr.feed, true);
                    }}
                    className="rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-700 transition hover:bg-blue-50 hover:text-blue-600 cursor-pointer"
                  >
                    {qr.label}
                  </button>
                ))}
              </div>

              {selectedRoute && (
                <div className="rounded-2xl border border-blue-200 bg-gradient-to-br from-blue-50/90 to-indigo-50/60 p-3.5 shadow-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="inline-block rounded-lg bg-blue-600 px-2.5 py-0.5 text-xs font-extrabold text-white">
                          {selectedRoute.route.route_short_name}
                        </span>
                        <span className="rounded-md bg-white px-2 py-0.5 text-[10px] font-bold text-slate-600 border border-slate-200">
                          {selectedRoute.route.state || "India"} • {(selectedRoute.feed_id || "mtc").toUpperCase()}
                        </span>
                      </div>
                      <div className="mt-1.5 text-xs font-semibold text-slate-800">
                        {selectedRoute.stops.length >= 2
                          ? `${selectedRoute.stops[0].stop_name} → ${selectedRoute.stops[selectedRoute.stops.length - 1].stop_name}`
                          : selectedRoute.route.route_long_name}
                      </div>
                      <div className="mt-1 text-[11px] text-slate-600">
                        {selectedRoute.stops.length} stops •{" "}
                        <strong>{selectedRoute.schedule?.trips_per_day ?? 0} trips/day</strong>
                      </div>
                    </div>
                    {routeDetailLoading && <Loader2 size={16} className="animate-spin text-blue-600" />}
                  </div>

                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        handleSelectRoute(
                          selectedRoute.route.route_id,
                          selectedRoute.feed_id,
                          routeDirection === 0 ? 1 : 0
                        )
                      }
                      className="flex items-center gap-1 rounded-lg border border-blue-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50 cursor-pointer"
                    >
                      <ArrowLeftRight size={13} />
                      Switch Direction
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSchedMode("route");
                        setActiveTab("schedules");
                      }}
                      className="flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer"
                    >
                      <Clock size={13} />
                      View Full Schedule
                    </button>
                  </div>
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
                        <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                          {r.state || "India"} ({(r.feed_id || "mtc").toUpperCase()})
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-slate-600 line-clamp-2">
                        {r.route_long_name || r.network_name}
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
                <h2 className="text-base font-bold text-slate-900">All-India Stop &amp; Locality Search</h2>
                <p className="text-xs text-slate-500">
                  Try any locality or stop, e.g. &ldquo;Hastampatti, Salem&rdquo; or &ldquo;Guindy&rdquo;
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

              {/* Geocoded Locality Suggestions (e.g. Hastampatti, Salem -> Nearest Bus Stand) */}
              {placeSuggestions.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                    Locality &amp; District Suggestions
                  </div>
                  {placeSuggestions.map((p, idx) => (
                    <div
                      key={idx}
                      className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3"
                    >
                      <div className="text-xs font-bold text-slate-900">{p.short_name}</div>
                      <div className="mt-0.5 text-[11px] text-slate-600">
                        {p.district ? `${p.district}, ` : ""}
                        {p.state}
                      </div>
                      {p.nearest_stop && (
                        <div className="mt-2 rounded-lg bg-white p-2 border border-indigo-100">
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

              {/* Direct GTFS Bus Stops */}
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
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-sm font-bold text-slate-900">{s.stop_name}</div>
                            <div className="mt-0.5 text-[11px] text-slate-500">
                              {s.state || "India"} ({(s.feed_id || "mtc").toUpperCase()}) • ID: {s.stop_id}
                              {s.distance_km != null ? ` • ${s.distance_km} km away` : ""}
                            </div>
                          </div>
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

          {/* MODULE 3: ENHANCED BUS SCHEDULES */}
          {activeTab === "schedules" && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Bus Schedules &amp; Trips</h2>
                  <p className="text-xs text-slate-500">Trips/day, timings &amp; complete stop sequence</p>
                </div>
                <div className="flex rounded-lg bg-slate-100 p-0.5 text-xs font-semibold">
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
                        <div className="text-xs font-bold text-blue-700">
                          {selectedStopForSched.stop_name}
                        </div>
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
                    <p className="text-xs text-slate-500 mb-3">
                      Pick a stop in Stop Discovery to inspect its departures.
                    </p>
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
                  {/* Trips Per Day + Operating Days Summary Card */}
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

                  {/* Grouped Daily Departure Timings */}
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

                  {/* Full Route Stop Sequence */}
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
                            <span className="text-slate-400 mr-1.5">#{st.stop_sequence}</span>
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
                  <p className="text-xs text-slate-500 mb-3">
                    Select any route in Route Search to view trips/day, timings, and stop coverage.
                  </p>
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

          {/* MODULE 4: ALL-INDIA & STATE-TO-STATE JOURNEY PLANNER */}
          {activeTab === "journey" && (
            <div className="space-y-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">All-India Journey Planner</h2>
                <p className="text-xs text-slate-500">
                  Intra-city, district-to-district &amp; state-to-state bus planning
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
                    placeholder="From city / stop (e.g. Salem, Hastampatti, Broadway)"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm outline-none focus:border-blue-500 focus:bg-white"
                  />
                  {fromSuggestions.length > 0 && (
                    <div className="absolute z-30 mt-1 w-full rounded-xl border border-slate-200 bg-white shadow-lg max-h-48 overflow-y-auto">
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
                    placeholder="To city / stop (e.g. Chennai, Bengaluru, Tirupati)"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm outline-none focus:border-blue-500 focus:bg-white"
                  />
                  {toSuggestions.length > 0 && (
                    <div className="absolute z-30 mt-1 w-full rounded-xl border border-slate-200 bg-white shadow-lg max-h-48 overflow-y-auto">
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
                  Find Bus Journeys
                </button>
              </form>

              {/* Inter-District & State-to-State Sample Trips */}
              <div className="flex flex-wrap gap-1.5">
                {[
                  ["Salem", "Chennai"],
                  ["Chennai", "Bengaluru"],
                  ["Salem", "Madurai"],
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
                <div className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800">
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
                        setIsPreviewing(false);
                        setPreviewPoint(null);
                        setRefitTrigger((n) => n + 1);
                      }}
                      className={`w-full rounded-xl border p-3 text-left transition cursor-pointer ${
                        selected
                          ? "border-blue-500 bg-blue-50/70 shadow-xs"
                          : "border-slate-200 bg-white hover:border-blue-300"
                      }`}
                    >
                      <div className="flex items-center justify-between mb-1.5">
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
                        <span className="text-xs font-semibold text-slate-500">
                          {j.total_stops} stops
                        </span>
                      </div>
                      {j.summary && (
                        <div className="mb-1 text-[11px] font-semibold text-indigo-600">{j.summary}</div>
                      )}
                      {j.legs.map((leg, lIdx) => (
                        <div key={lIdx} className="mt-1.5 border-t border-slate-100 pt-1.5 first:border-0 first:pt-0">
                          <div className="flex items-center justify-between">
                            <span className="font-display text-sm font-extrabold text-blue-700">
                              {leg.route_short_name}
                              <span className="ml-1.5 text-[10px] font-semibold text-slate-500">
                                ({(leg.feed_id || "mtc").toUpperCase()})
                              </span>
                            </span>
                            <span className="text-xs font-semibold text-slate-700 tabular-nums">
                              {leg.departure_time} → {leg.arrival_time}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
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
                  onClick={() => {
                    const next = !isPreviewing;
                    setIsPreviewing(next);
                    if (next) {
                      setRefitTrigger((n) => n + 1);
                    } else {
                      setPreviewPoint(null);
                    }
                  }}
                  className={`flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-bold text-white shadow-sm transition cursor-pointer ${
                    isPreviewing ? "bg-rose-600 hover:bg-rose-700" : "bg-amber-500 hover:bg-amber-600"
                  }`}
                >
                  {isPreviewing ? <Square size={14} /> : <Play size={14} />}
                  {isPreviewing ? "Stop 3D Bus Preview" : "Start 3D Bus Preview (Schedule-based)"}
                </button>
              )}
            </div>
          )}

          {/* MODULE 5: ALL-INDIA STATE-COLORED LIVE BUS MAP */}
          {activeTab === "live" && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-slate-900">All-India Live Bus Map</h2>
                  <p className="text-xs text-slate-500">Color-coded by State (verified GPS &le; 5m)</p>
                </div>
                <button
                  type="button"
                  onClick={() => loadLiveVehicles(liveStateFilter)}
                  disabled={liveLoading}
                  className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  <RefreshCw size={13} className={liveLoading ? "animate-spin" : ""} />
                  Refresh
                </button>
              </div>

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
                        liveData.feed_status === "LIVE_VERIFIED"
                          ? "text-emerald-700"
                          : "text-rose-700"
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

                  {/* State Color Legend & Click-to-Filter */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-700">Live States Color Legend</span>
                      <button
                        type="button"
                        onClick={() => {
                          setLiveStateFilter("All India");
                          if (stateCenters["All India"]) setViewportTarget(stateCenters["All India"]);
                        }}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-bold cursor-pointer ${
                          liveStateFilter === "All India"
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
                            setLiveStateFilter(st.state);
                            if (stateCenters[st.state]) setViewportTarget(stateCenters[st.state]);
                          }}
                          className={`flex items-center justify-between rounded-xl border px-3 py-2 text-left text-xs transition cursor-pointer ${
                            liveStateFilter === st.state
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

                  {/* Filter live vehicles */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold text-slate-700">
                        Buses ({filteredLiveVehicles.length.toLocaleString()})
                      </label>
                      <button
                        type="button"
                        onClick={() => setAutoRefresh((v) => !v)}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-bold cursor-pointer ${
                          autoRefresh
                            ? "bg-emerald-100 text-emerald-700"
                            : "bg-slate-100 text-slate-500"
                        }`}
                      >
                        Auto-refresh: {autoRefresh ? "ON (15s)" : "OFF"}
                      </button>
                    </div>
                    <input
                      value={liveRouteFilter}
                      onChange={(e) => setLiveRouteFilter(e.target.value)}
                      placeholder="Filter by state, route, or vehicle ID..."
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs outline-none focus:border-blue-500 focus:bg-white"
                    />
                  </div>

                  <div className="space-y-1.5">
                    {filteredLiveVehicles.slice(0, 35).map((v) => (
                      <button
                        key={`${v.feed_id}-${v.vehicle_id}`}
                        type="button"
                        onClick={() => setFocusCenter([v.lon, v.lat])}
                        className="flex w-full items-center justify-between rounded-xl border border-slate-200 bg-white px-3 py-2 text-left text-xs transition hover:border-blue-400 hover:bg-blue-50/30 cursor-pointer"
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: v.state_color }}
                          />
                          <div>
                            <span className="font-bold text-slate-900">Bus {v.vehicle_id}</span>
                            <span className="ml-1.5 text-[10px] text-slate-500">{v.state}</span>
                            {v.route_id && (
                              <span className="ml-1.5 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-bold text-blue-700">
                                {v.route_id}
                              </span>
                            )}
                          </div>
                        </div>
                        <span className="text-[11px] font-semibold text-emerald-600 tabular-nums">
                          {v.updated_at_iso}
                        </span>
                      </button>
                    ))}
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

        {/* Right: Full-Height Interactive MapLibre Canvas */}
        <main className="relative min-w-0 flex-1">
          <TransitMap
            shape={activeShape}
            stops={activeTab === "routes" || activeTab === "schedules" ? selectedRoute?.stops || [] : []}
            highlightedStop={activeTab === "stops" || activeTab === "schedules" ? highlightedStop : null}
            liveVehicles={activeTab === "live" ? filteredLiveVehicles : []}
            previewPoint={activeTab === "journey" ? previewPoint : null}
            previewBearing={previewBearing}
            focusCenter={focusCenter}
            viewportTarget={viewportTarget}
            refitTrigger={refitTrigger}
          />
        </main>
      </div>
    </div>
  );
}

export default App;
