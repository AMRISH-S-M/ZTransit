import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeftRight,
  Bus,
  Clock,
  Crosshair,
  Loader2,
  MapPin,
  Navigation,
  Play,
  Radio,
  RefreshCw,
  Search,
  Square,
  Sparkles,
} from "lucide-react";
import {
  api,
  type DepartureItem,
  type JourneyOption,
  type LiveVehiclesResponse,
  type NetworkStatus,
  type RouteDetail,
  type RouteSummary,
  type StopSummary,
} from "./api/client";
import { SplashScreen } from "./components/SplashScreen";
import { TransitMap } from "./components/TransitMap";

type ModuleTab = "routes" | "stops" | "schedules" | "journey" | "live";

const POPULAR_ROUTES = ["21G", "27B", "570", "18A", "47A", "29C"];
const CHENNAI_HUBS = [
  { label: "Central", lat: 13.0827, lon: 80.2707 },
  { label: "T. Nagar", lat: 13.0418, lon: 80.2341 },
  { label: "Guindy", lat: 13.0067, lon: 80.2206 },
  { label: "Adyar", lat: 13.0012, lon: 80.2565 },
];

export function App() {
  const [showSplash, setShowSplash] = useState(true);
  const [activeTab, setActiveTab] = useState<ModuleTab>("routes");
  const [netStatus, setNetStatus] = useState<NetworkStatus | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);

  // Module 1: Route Search
  const [routeQuery, setRouteQuery] = useState("21G");
  const [routes, setRoutes] = useState<RouteSummary[]>([]);
  const [routesLoading, setRoutesLoading] = useState(false);
  const [selectedRoute, setSelectedRoute] = useState<RouteDetail | null>(null);
  const [routeDirection, setRouteDirection] = useState<0 | 1>(0);
  const [routeDetailLoading, setRouteDetailLoading] = useState(false);

  // Module 2: Stop Discovery
  const [stopQuery, setStopQuery] = useState("Guindy");
  const [stops, setStops] = useState<StopSummary[]>([]);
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

  // Module 4: Journey Planner
  const [fromQuery, setFromQuery] = useState("Broadway");
  const [toQuery, setToQuery] = useState("Guindy");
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
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [refitTrigger, setRefitTrigger] = useState(0);

  // Module 5: Live Bus Map
  const [liveData, setLiveData] = useState<LiveVehiclesResponse | null>(null);
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveRouteFilter, setLiveRouteFilter] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(true);

  // Initial data load
  useEffect(() => {
    api.getNetworkStatus("mtc").then(setNetStatus).catch(() => {});
    handleSearchRoutesText("21G", true);
    handleSearchStopsText("Guindy");
  }, []);

  // Poll live vehicles when Live tab is active (or preload once)
  const loadLiveVehicles = async () => {
    setLiveLoading(true);
    try {
      const res = await api.getLiveVehicles("mtc");
      setLiveData(res);
      setApiError(null);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Failed to reach backend API");
    } finally {
      setLiveLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab !== "live") return;
    loadLiveVehicles();
    if (!autoRefresh) return;
    const id = setInterval(loadLiveVehicles, 15000);
    return () => clearInterval(id);
  }, [activeTab, autoRefresh]);

  // Route Preview animation
  useEffect(() => {
    if (!isPreviewing || previewShape.length < 2) return;
    let idx = 0;
    const step = Math.max(1, Math.floor(previewShape.length / 90));
    const id = setInterval(() => {
      setPreviewPoint(previewShape[idx]);
      idx = (idx + step) % previewShape.length;
    }, 90);
    return () => clearInterval(id);
  }, [isPreviewing, previewShape]);

  const handleSearchRoutesText = async (q: string, autoSelectFirst = false) => {
    setRoutesLoading(true);
    setApiError(null);
    try {
      const res = await api.searchRoutes(q);
      setRoutes(res);
      if (autoSelectFirst && res.length > 0) {
        await handleSelectRoute(res[0].route_id, 0);
      }
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Failed to search routes");
    } finally {
      setRoutesLoading(false);
    }
  };

  const handleSelectRoute = async (routeId: string, dir: 0 | 1 = 0) => {
    setRouteDetailLoading(true);
    setApiError(null);
    try {
      const detail = await api.getRouteDetail(routeId, dir);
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

  const handleSearchStopsText = async (q: string) => {
    setStopsLoading(true);
    setStopMsg(null);
    setApiError(null);
    try {
      const res = await api.searchStops(q);
      setStops(res);
      if (!res.length) setStopMsg(`No stops found matching "${q}".`);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Failed to search stops");
    } finally {
      setStopsLoading(false);
    }
  };

  const handleFindNearCoords = async (lat: number, lon: number, label: string) => {
    setStopsLoading(true);
    setStopMsg(`Showing nearest MTC stops to ${label}`);
    setFocusCenter([lon, lat]);
    try {
      const res = await api.searchStops("", "mtc", lat, lon);
      setStops(res);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Failed to load nearby stops");
    } finally {
      setStopsLoading(false);
    }
  };

  const handleUseMyLocation = () => {
    if (!navigator.geolocation) {
      setStopMsg("Geolocation unavailable in browser — showing stops near Chennai Central.");
      handleFindNearCoords(13.0827, 80.2707, "Chennai Central");
      return;
    }
    setStopsLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        handleFindNearCoords(pos.coords.latitude, pos.coords.longitude, "Your Location");
      },
      () => {
        setStopMsg("Location permission denied — showing stops near Chennai Central instead.");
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
      const deps = await api.getStopDepartures(stop.stop_id, useUpcoming ? nowStr : undefined);
      setDepartures(deps);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Failed to load departures");
    } finally {
      setDeparturesLoading(false);
    }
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
      const fStop = fromStop && fromStop.stop_name.toLowerCase() === fQ.toLowerCase()
        ? fromStop
        : (await api.searchStops(fQ))[0];
      const tStop = toStop && toStop.stop_name.toLowerCase() === tQ.toLowerCase()
        ? toStop
        : (await api.searchStops(tQ))[0];

      if (!fStop || !tStop) {
        setJourneyMsg("Could not find matching origin or destination stop. Pick a stop from the suggestions.");
        return;
      }
      setFromStop(fStop);
      setToStop(tStop);

      const opts = await api.planJourney(fStop.stop_id, tStop.stop_id);
      setJourneys(opts);
      setSelectedJourneyIdx(0);
      if (opts.length > 0) {
        const mergedShape = opts[0].legs.flatMap((l) => l.shape);
        setPreviewShape(mergedShape);
        setHighlightedStop(null);
        setRefitTrigger((n) => n + 1);
      } else {
        setPreviewShape([]);
        setJourneyMsg(`No bus routes found between ${fStop.stop_name} and ${tStop.stop_name}.`);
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
        v.vehicle_id.toLowerCase().includes(q)
    );
  }, [liveData, liveRouteFilter]);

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

      {/* Polished Top Navigation Bar */}
      <header className="z-20 flex h-16 shrink-0 items-center justify-between border-b border-slate-200/90 bg-white/95 px-4 sm:px-6 shadow-xs backdrop-blur">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setShowSplash(true)}
            title="Replay ZTransit 3D Intro"
            className="flex items-center gap-2.5 rounded-xl pr-2 transition hover:bg-slate-100 cursor-pointer"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-indigo-600 font-display text-xl font-black text-white shadow-md shadow-blue-600/25">
              Z
            </div>
            <div className="text-left">
              <div className="font-display text-lg font-extrabold tracking-tight text-slate-900 leading-none">
                ZTransit
              </div>
              <div className="mt-0.5 text-[10px] font-bold uppercase tracking-wider text-blue-600">
                Chennai MTC
              </div>
            </div>
          </button>

          {netStatus && (
            <span
              className={`hidden lg:inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold ${
                netStatus.feed_ok
                  ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                  : "bg-amber-50 text-amber-700 ring-1 ring-amber-200"
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  netStatus.feed_ok ? "animate-pulse bg-emerald-500" : "bg-amber-500"
                }`}
              />
              {netStatus.feed_ok
                ? `${netStatus.vehicles_reported.toLocaleString()} live buses`
                : "Feed offline"}
            </span>
          )}
        </div>

        {/* 5 Core Module Tabs */}
        <nav className="flex items-center gap-1 overflow-x-auto py-1">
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

      {apiError && (
        <div className="z-20 flex items-center justify-between bg-rose-50 px-5 py-2 text-xs font-medium text-rose-700 border-b border-rose-200">
          <span>Backend connection notice: {apiError} (Ensure FastAPI is running on port 8000)</span>
          <button
            type="button"
            onClick={() => setApiError(null)}
            className="font-bold underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Interactive Sidebar */}
        <aside className="flex w-full max-w-[420px] shrink-0 flex-col border-r border-slate-200 bg-white overflow-y-auto p-5">
          {/* MODULE 1: ROUTE SEARCH */}
          {activeTab === "routes" && (
            <div className="space-y-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">Route Search</h2>
                <p className="text-xs text-slate-500">Search Chennai MTC routes by number or corridor</p>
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
                  placeholder="Route no. or name (e.g. 21G, Tambaram)"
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

              {/* Popular Quick Chips */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold text-slate-400 mr-1">Popular:</span>
                {POPULAR_ROUTES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => {
                      setRouteQuery(r);
                      handleSearchRoutesText(r, true);
                    }}
                    className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700 transition hover:bg-blue-50 hover:text-blue-600 cursor-pointer"
                  >
                    {r}
                  </button>
                ))}
              </div>

              {/* Active Route Card */}
              {selectedRoute && (
                <div className="rounded-2xl border border-blue-200 bg-gradient-to-br from-blue-50/90 to-indigo-50/60 p-3.5 shadow-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="inline-block rounded-lg bg-blue-600 px-2.5 py-0.5 text-xs font-extrabold text-white">
                        Route {selectedRoute.route.route_short_name}
                      </span>
                      <div className="mt-1.5 text-xs font-semibold text-slate-800">
                        {selectedRoute.stops.length >= 2
                          ? `${selectedRoute.stops[0].stop_name} → ${selectedRoute.stops[selectedRoute.stops.length - 1].stop_name}`
                          : selectedRoute.route.route_long_name}
                      </div>
                      <div className="mt-1 text-[11px] text-slate-500">
                        {selectedRoute.stops.length} stops • {selectedRoute.shape.length} shape points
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
                      View Stop Schedule
                    </button>
                  </div>
                </div>
              )}

              {/* Route Search Results */}
              <div className="space-y-2">
                {routes.map((r) => {
                  const selected = selectedRoute?.route.route_id === r.route_id;
                  return (
                    <button
                      key={r.route_id}
                      type="button"
                      onClick={() => handleSelectRoute(r.route_id, 0)}
                      className={`w-full rounded-xl border p-3 text-left transition cursor-pointer ${
                        selected
                          ? "border-blue-500 bg-blue-50/70 shadow-xs"
                          : "border-slate-200 bg-white hover:border-blue-300 hover:bg-slate-50"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-display text-sm font-extrabold text-blue-700">
                          {r.route_short_name}
                        </span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-500">
                          {r.agency_id || "MTC"}
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-slate-600 line-clamp-2">
                        {r.route_long_name || "Chennai MTC Bus Route"}
                      </div>
                    </button>
                  );
                })}
                {!routesLoading && routes.length === 0 && (
                  <p className="py-6 text-center text-xs text-slate-400">
                    No matching routes found. Try 21G, 27B, or 570.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* MODULE 2: STOP DISCOVERY */}
          {activeTab === "stops" && (
            <div className="space-y-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">Stop Discovery</h2>
                <p className="text-xs text-slate-500">Find bus stops by name or locate nearby stops</p>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSearchStopsText(stopQuery);
                }}
                className="flex gap-2"
              >
                <input
                  value={stopQuery}
                  onChange={(e) => setStopQuery(e.target.value)}
                  placeholder="Search stop (e.g. Guindy, Adyar, Koyambedu)"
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
                Use My Location (Nearest Bus Stops)
              </button>

              {/* Quick Hub Chips */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold text-slate-400 mr-1">Hubs:</span>
                {CHENNAI_HUBS.map((h) => (
                  <button
                    key={h.label}
                    type="button"
                    onClick={() => handleFindNearCoords(h.lat, h.lon, h.label)}
                    className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-blue-50 hover:text-blue-600 cursor-pointer"
                  >
                    {h.label}
                  </button>
                ))}
              </div>

              {stopMsg && (
                <div className="rounded-xl bg-slate-100 px-3 py-2 text-xs font-medium text-slate-600">
                  {stopMsg}
                </div>
              )}

              <div className="space-y-2">
                {stops.map((s) => {
                  const isActive = highlightedStop?.stop_id === s.stop_id;
                  return (
                    <div
                      key={s.stop_id}
                      className={`rounded-xl border p-3 transition ${
                        isActive ? "border-blue-500 bg-blue-50/60" : "border-slate-200 bg-white"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-bold text-slate-900">{s.stop_name}</div>
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            Stop ID: {s.stop_id}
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
            </div>
          )}

          {/* MODULE 3: SCHEDULES */}
          {activeTab === "schedules" && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Schedules</h2>
                  <p className="text-xs text-slate-500">Route stop timelines &amp; stop departures</p>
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
                          ID: {selectedStopForSched.stop_id}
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
                              handleSelectRoute(d.route_id, 0);
                              setActiveTab("routes");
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
                        No departures found for this filter. Try switching to Full Day.
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center">
                    <p className="text-xs text-slate-500 mb-3">
                      Pick a stop in Stop Discovery to view its scheduled bus departures.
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
                <div className="space-y-3">
                  <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3">
                    <div className="text-xs font-bold text-blue-700">
                      Route {selectedRoute.route.route_short_name} ({selectedRoute.stops.length} stops)
                    </div>
                    <div className="text-[11px] text-slate-600 mt-0.5">
                      {selectedRoute.route.route_long_name}
                    </div>
                  </div>

                  <div className="relative space-y-1.5 pl-4">
                    <div className="absolute top-3 bottom-3 left-[7px] w-0.5 bg-blue-200" />
                    {selectedRoute.stops.map((st, idx) => (
                      <button
                        key={st.stop_sequence}
                        type="button"
                        onClick={() => {
                          setHighlightedStop({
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
              ) : (
                <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center">
                  <p className="text-xs text-slate-500 mb-3">
                    Select any route in Route Search to view its full stop-by-stop timeline.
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

          {/* MODULE 4: JOURNEY PLANNER */}
          {activeTab === "journey" && (
            <div className="space-y-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">Journey Planner</h2>
                <p className="text-xs text-slate-500">Direct &amp; 1-transfer Chennai MTC bus trips</p>
              </div>

              <form onSubmit={(e) => handlePlanJourney(e)} className="space-y-2.5">
                {/* Origin with autocomplete */}
                <div className="relative">
                  <input
                    value={fromQuery}
                    onChange={async (e) => {
                      const val = e.target.value;
                      setFromQuery(val);
                      setFromStop(null);
                      if (val.trim().length >= 2) {
                        const res = await api.searchStops(val).catch(() => []);
                        setFromSuggestions(res.slice(0, 5));
                      } else {
                        setFromSuggestions([]);
                      }
                    }}
                    placeholder="From stop (e.g. Broadway)"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm outline-none focus:border-blue-500 focus:bg-white"
                  />
                  {fromSuggestions.length > 0 && (
                    <div className="absolute z-30 mt-1 w-full rounded-xl border border-slate-200 bg-white shadow-lg">
                      {fromSuggestions.map((s) => (
                        <button
                          key={s.stop_id}
                          type="button"
                          onClick={() => {
                            setFromStop(s);
                            setFromQuery(s.stop_name);
                            setFromSuggestions([]);
                          }}
                          className="block w-full px-3 py-2 text-left text-xs hover:bg-blue-50 cursor-pointer"
                        >
                          <span className="font-semibold text-slate-800">{s.stop_name}</span>
                          <span className="ml-2 text-slate-400">({s.stop_id})</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Swap Button */}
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
                    <ArrowLeftRight size={12} /> Swap Stops
                  </button>
                </div>

                {/* Destination with autocomplete */}
                <div className="relative">
                  <input
                    value={toQuery}
                    onChange={async (e) => {
                      const val = e.target.value;
                      setToQuery(val);
                      setToStop(null);
                      if (val.trim().length >= 2) {
                        const res = await api.searchStops(val).catch(() => []);
                        setToSuggestions(res.slice(0, 5));
                      } else {
                        setToSuggestions([]);
                      }
                    }}
                    placeholder="To stop (e.g. Guindy)"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm outline-none focus:border-blue-500 focus:bg-white"
                  />
                  {toSuggestions.length > 0 && (
                    <div className="absolute z-30 mt-1 w-full rounded-xl border border-slate-200 bg-white shadow-lg">
                      {toSuggestions.map((s) => (
                        <button
                          key={s.stop_id}
                          type="button"
                          onClick={() => {
                            setToStop(s);
                            setToQuery(s.stop_name);
                            setToSuggestions([]);
                          }}
                          className="block w-full px-3 py-2 text-left text-xs hover:bg-blue-50 cursor-pointer"
                        >
                          <span className="font-semibold text-slate-800">{s.stop_name}</span>
                          <span className="ml-2 text-slate-400">({s.stop_id})</span>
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

              {/* Sample Trip Chips */}
              <div className="flex flex-wrap gap-1.5">
                {[
                  ["Broadway", "Guindy"],
                  ["T.Nagar", "Koyambedu"],
                  ["Adyar", "Central"],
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

              {/* Journey Options */}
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
                            j.type === "direct"
                              ? "bg-emerald-100 text-emerald-700"
                              : "bg-amber-100 text-amber-700"
                          }`}
                        >
                          {j.type === "direct" ? "Direct Bus" : "1 Transfer"}
                        </span>
                        <span className="text-xs font-semibold text-slate-500">
                          {j.total_stops} stops total
                        </span>
                      </div>
                      {j.legs.map((leg, lIdx) => (
                        <div key={lIdx} className="mt-1.5 border-t border-slate-100 pt-1.5 first:border-0 first:pt-0">
                          <div className="flex items-center justify-between">
                            <span className="font-display text-sm font-extrabold text-blue-700">
                              Bus {leg.route_short_name}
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
                  {isPreviewing ? "Stop Route Preview" : "Route Preview (Schedule-based)"}
                </button>
              )}
            </div>
          )}

          {/* MODULE 5: LIVE BUS MAP */}
          {activeTab === "live" && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Live Bus Map</h2>
                  <p className="text-xs text-slate-500">Strict GPS-verified Chennai MTC vehicles</p>
                </div>
                <button
                  type="button"
                  onClick={loadLiveVehicles}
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

                    <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
                      <div className="rounded-lg bg-white/80 px-2.5 py-1.5">
                        <span className="text-slate-500">Received:</span>{" "}
                        <strong className="text-slate-900">{liveData.total_received}</strong>
                      </div>
                      <div className="rounded-lg bg-white/80 px-2.5 py-1.5">
                        <span className="text-slate-500">Verified (&le;5m):</span>{" "}
                        <strong className="text-emerald-700">{liveData.verified_count}</strong>
                      </div>
                      <div className="rounded-lg bg-white/80 px-2.5 py-1.5">
                        <span className="text-slate-500">Rejected Stale:</span>{" "}
                        <strong className="text-amber-700">{liveData.rejected_stale}</strong>
                      </div>
                      <div className="rounded-lg bg-white/80 px-2.5 py-1.5">
                        <span className="text-slate-500">Rejected Invalid:</span>{" "}
                        <strong className="text-rose-700">{liveData.rejected_invalid}</strong>
                      </div>
                    </div>
                  </div>

                  {/* Filter live buses by Route or Bus ID */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold text-slate-700">
                        Filter Live Buses ({filteredLiveVehicles.length})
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
                      placeholder="Filter by route (e.g. 21G) or vehicle ID..."
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs outline-none focus:border-blue-500 focus:bg-white"
                    />
                  </div>

                  <div className="space-y-1.5">
                    {filteredLiveVehicles.slice(0, 40).map((v) => (
                      <button
                        key={v.vehicle_id}
                        type="button"
                        onClick={() => setFocusCenter([v.lon, v.lat])}
                        className="flex w-full items-center justify-between rounded-xl border border-slate-200 bg-white px-3 py-2 text-left text-xs transition hover:border-emerald-400 hover:bg-emerald-50/40 cursor-pointer"
                      >
                        <div>
                          <span className="font-bold text-slate-900">Bus {v.vehicle_id}</span>
                          {v.route_id && (
                            <span className="ml-2 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-bold text-blue-700">
                              Route {v.route_id}
                            </span>
                          )}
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
            focusCenter={focusCenter}
            refitTrigger={refitTrigger}
          />
        </main>
      </div>
    </div>
  );
}

export default App;
