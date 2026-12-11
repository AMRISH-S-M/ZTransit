import { useEffect, useState } from "react";
import { Bus, Clock, MapPin, Navigation, Radio, Search, Play, Square } from "lucide-react";
import {
  api,
  type DepartureItem,
  type JourneyOption,
  type LiveVehiclesResponse,
  type RouteDetail,
  type RouteSummary,
  type StopSummary,
} from "./api/client";
import { SplashScreen } from "./components/SplashScreen";
import { TransitMap } from "./components/TransitMap";

type ModuleTab = "routes" | "stops" | "schedules" | "journey" | "live";

export function App() {
  const [showSplash, setShowSplash] = useState(true);
  const [activeTab, setActiveTab] = useState<ModuleTab>("routes");

  // Module 1: Route Search
  const [routeQuery, setRouteQuery] = useState("21G");
  const [routes, setRoutes] = useState<RouteSummary[]>([]);
  const [selectedRoute, setSelectedRoute] = useState<RouteDetail | null>(null);

  // Module 2: Stop Discovery
  const [stopQuery, setStopQuery] = useState("Guindy");
  const [stops, setStops] = useState<StopSummary[]>([]);
  const [focusCenter, setFocusCenter] = useState<[number, number] | null>(null);

  // Module 3: Schedules
  const [selectedStopForSched, setSelectedStopForSched] = useState<StopSummary | null>(null);
  const [departures, setDepartures] = useState<DepartureItem[]>([]);

  // Module 4: Journey Planner
  const [fromQuery, setFromQuery] = useState("Broadway");
  const [toQuery, setToQuery] = useState("Guindy");
  const [fromStop, setFromStop] = useState<StopSummary | null>(null);
  const [toStop, setToStop] = useState<StopSummary | null>(null);
  const [journeys, setJourneys] = useState<JourneyOption[]>([]);
  const [previewShape, setPreviewShape] = useState<[number, number][]>([]);
  const [previewPoint, setPreviewPoint] = useState<[number, number] | null>(null);
  const [isPreviewing, setIsPreviewing] = useState(false);

  // Module 5: Live Bus Map
  const [liveData, setLiveData] = useState<LiveVehiclesResponse | null>(null);
  const [liveLoading, setLiveLoading] = useState(false);

  // Initial load
  useEffect(() => {
    api.searchRoutes("21G").then(setRoutes).catch(console.error);
    api.searchStops("Guindy").then(setStops).catch(console.error);
  }, []);

  // Poll live vehicles when Live tab is active
  useEffect(() => {
    if (activeTab !== "live") return;
    let cancelled = false;
    const load = async () => {
      setLiveLoading(true);
      try {
        const res = await api.getLiveVehicles("mtc");
        if (!cancelled) setLiveData(res);
      } catch (e) {
        console.error(e);
      } finally {
        if (!cancelled) setLiveLoading(false);
      }
    };
    load();
    const id = setInterval(load, 15000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [activeTab]);

  // Route Preview animation
  useEffect(() => {
    if (!isPreviewing || previewShape.length < 2) return;
    let idx = 0;
    const id = setInterval(() => {
      setPreviewPoint(previewShape[idx]);
      idx = (idx + 1) % previewShape.length;
    }, 120);
    return () => clearInterval(id);
  }, [isPreviewing, previewShape]);

  const handleSelectRoute = async (routeId: string) => {
    const detail = await api.getRouteDetail(routeId);
    setSelectedRoute(detail);
    setPreviewShape([]);
    setIsPreviewing(false);
    setPreviewPoint(null);
  };

  const handleSearchRoutes = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await api.searchRoutes(routeQuery);
    setRoutes(res);
  };

  const handleSearchStops = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await api.searchStops(stopQuery);
    setStops(res);
  };

  const handleUseMyLocation = () => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(async (pos) => {
      const { latitude, longitude } = pos.coords;
      setFocusCenter([longitude, latitude]);
      const res = await api.searchStops("", "mtc", latitude, longitude);
      setStops(res);
    });
  };

  const handleViewStopSchedule = async (stop: StopSummary) => {
    setSelectedStopForSched(stop);
    setFocusCenter([stop.stop_lon, stop.stop_lat]);
    const deps = await api.getStopDepartures(stop.stop_id);
    setDepartures(deps);
    setActiveTab("schedules");
  };

  const handlePlanJourney = async (e: React.FormEvent) => {
    e.preventDefault();
    const [fromRes, toRes] = await Promise.all([
      api.searchStops(fromQuery),
      api.searchStops(toQuery),
    ]);
    if (!fromRes.length || !toRes.length) return;
    setFromStop(fromRes[0]);
    setToStop(toRes[0]);
    const opts = await api.planJourney(fromRes[0].stop_id, toRes[0].stop_id);
    setJourneys(opts);
    if (opts.length && opts[0].legs[0]?.shape.length) {
      setPreviewShape(opts[0].legs[0].shape);
    }
  };

  const tabs: { id: ModuleTab; label: string; icon: React.ReactNode }[] = [
    { id: "routes", label: "Route Search", icon: <Bus size={16} /> },
    { id: "stops", label: "Stop Discovery", icon: <MapPin size={16} /> },
    { id: "schedules", label: "Schedules", icon: <Clock size={16} /> },
    { id: "journey", label: "Journey Planner", icon: <Navigation size={16} /> },
    { id: "live", label: "Live Bus Map", icon: <Radio size={16} /> },
  ];

  const activeShape = previewShape.length ? previewShape : selectedRoute?.shape || [];

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh", overflow: "hidden" }}>
      {showSplash && <SplashScreen onComplete={() => setShowSplash(false)} />}

      {/* Top Header */}
      <header
        style={{
          height: "60px",
          background: "#ffffff",
          borderBottom: "1px solid var(--border)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 20px",
          zIndex: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <div
            style={{
              width: 34,
              height: 34,
              borderRadius: "10px",
              background: "linear-gradient(135deg, #2563eb, #1d4ed8)",
              color: "#fff",
              fontWeight: 800,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            Z
          </div>
          <div>
            <span style={{ fontWeight: 800, fontSize: "17px", color: "#0f172a" }}>Z Transit</span>
            <span
              style={{
                marginLeft: "10px",
                fontSize: "12px",
                fontWeight: 600,
                padding: "3px 8px",
                borderRadius: "999px",
                background: "#eff6ff",
                color: "#2563eb",
              }}
            >
              Chennai MTC
            </span>
          </div>
        </div>

        {/* 5 Module Navigation */}
        <nav style={{ display: "flex", gap: "6px" }}>
          {tabs.map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setActiveTab(t.id)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "8px 14px",
                  borderRadius: "10px",
                  border: "none",
                  cursor: "pointer",
                  fontSize: "13px",
                  fontWeight: 600,
                  background: active ? "#2563eb" : "#f1f5f9",
                  color: active ? "#ffffff" : "#334155",
                  transition: "all 0.15s ease",
                }}
              >
                {t.icon}
                {t.label}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Split View: Left Module Panel + Right MapLibre */}
      <div style={{ display: "flex", flex: 1, overflow: "hidden" }}>
        <aside
          style={{
            width: "400px",
            background: "#ffffff",
            borderRight: "1px solid var(--border)",
            display: "flex",
            flexDirection: "column",
            overflowY: "auto",
            padding: "18px",
          }}
        >
          {/* MODULE 1: ROUTE SEARCH */}
          {activeTab === "routes" && (
            <div>
              <h2 style={{ margin: "0 0 12px", fontSize: "16px" }}>Search Bus Routes</h2>
              <form onSubmit={handleSearchRoutes} style={{ display: "flex", gap: "8px", marginBottom: "14px" }}>
                <input
                  value={routeQuery}
                  onChange={(e) => setRouteQuery(e.target.value)}
                  placeholder="Route no. or name (e.g. 21G, Adyar)"
                  style={{
                    flex: 1,
                    padding: "9px 12px",
                    borderRadius: "8px",
                    border: "1px solid var(--border)",
                    fontSize: "13px",
                  }}
                />
                <button
                  type="submit"
                  style={{
                    padding: "9px 14px",
                    borderRadius: "8px",
                    border: "none",
                    background: "#2563eb",
                    color: "#fff",
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                  }}
                >
                  <Search size={16} />
                </button>
              </form>

              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                {routes.map((r) => (
                  <div
                    key={r.route_id}
                    onClick={() => handleSelectRoute(r.route_id)}
                    style={{
                      padding: "10px 12px",
                      borderRadius: "10px",
                      border:
                        selectedRoute?.route.route_id === r.route_id
                          ? "1.5px solid #2563eb"
                          : "1px solid var(--border)",
                      background: selectedRoute?.route.route_id === r.route_id ? "#eff6ff" : "#fff",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ fontWeight: 700, fontSize: "14px", color: "#1d4ed8" }}>
                      {r.route_short_name}
                    </div>
                    <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "2px" }}>
                      {r.route_long_name || "Chennai MTC Route"}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* MODULE 2: STOP DISCOVERY */}
          {activeTab === "stops" && (
            <div>
              <h2 style={{ margin: "0 0 12px", fontSize: "16px" }}>Discover Bus Stops</h2>
              <form onSubmit={handleSearchStops} style={{ display: "flex", gap: "8px", marginBottom: "10px" }}>
                <input
                  value={stopQuery}
                  onChange={(e) => setStopQuery(e.target.value)}
                  placeholder="Search stop name (e.g. Guindy)"
                  style={{
                    flex: 1,
                    padding: "9px 12px",
                    borderRadius: "8px",
                    border: "1px solid var(--border)",
                    fontSize: "13px",
                  }}
                />
                <button
                  type="submit"
                  style={{
                    padding: "9px 14px",
                    borderRadius: "8px",
                    border: "none",
                    background: "#2563eb",
                    color: "#fff",
                    cursor: "pointer",
                  }}
                >
                  <Search size={16} />
                </button>
              </form>
              <button
                onClick={handleUseMyLocation}
                style={{
                  width: "100%",
                  padding: "8px",
                  marginBottom: "14px",
                  borderRadius: "8px",
                  border: "1px solid #cbd5e1",
                  background: "#f8fafc",
                  fontSize: "12px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Use My Location (Find Nearest Stops)
              </button>

              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                {stops.map((s) => (
                  <div
                    key={s.stop_id}
                    onClick={() => handleViewStopSchedule(s)}
                    style={{
                      padding: "10px 12px",
                      borderRadius: "10px",
                      border: "1px solid var(--border)",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ fontWeight: 600, fontSize: "13px" }}>{s.stop_name}</div>
                    <div style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "2px" }}>
                      ID: {s.stop_id}
                      {s.distance_km !== undefined ? ` • ${s.distance_km} km away` : ""}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* MODULE 3: SCHEDULES */}
          {activeTab === "schedules" && (
            <div>
              <h2 style={{ margin: "0 0 8px", fontSize: "16px" }}>Schedules &amp; Stop Sequence</h2>
              {selectedStopForSched ? (
                <div>
                  <div style={{ fontSize: "13px", fontWeight: 600, color: "#2563eb", marginBottom: "10px" }}>
                    Departures from {selectedStopForSched.stop_name}
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                    {departures.map((d, i) => (
                      <div
                        key={`${d.trip_id}-${i}`}
                        style={{
                          padding: "9px 12px",
                          borderRadius: "8px",
                          border: "1px solid var(--border)",
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: 700, fontSize: "13px" }}>{d.route_short_name}</div>
                          <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                            {d.trip_headsign || d.route_long_name}
                          </div>
                        </div>
                        <div style={{ fontWeight: 700, fontSize: "13px", color: "#059669" }}>
                          {d.departure_time}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : selectedRoute ? (
                <div>
                  <div style={{ fontSize: "13px", fontWeight: 600, color: "#2563eb", marginBottom: "10px" }}>
                    Route {selectedRoute.route.route_short_name} — {selectedRoute.stops.length} stops
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    {selectedRoute.stops.map((st) => (
                      <div
                        key={st.stop_sequence}
                        style={{
                          padding: "8px 10px",
                          borderRadius: "8px",
                          border: "1px solid var(--border)",
                          display: "flex",
                          justifyContent: "space-between",
                          fontSize: "12px",
                        }}
                      >
                        <span>
                          <strong>#{st.stop_sequence}</strong> {st.stop_name}
                        </span>
                        <span style={{ color: "var(--text-muted)" }}>{st.departure_time}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p style={{ fontSize: "13px", color: "var(--text-muted)" }}>
                  Select a route in Route Search or a stop in Stop Discovery to view its schedule.
                </p>
              )}
            </div>
          )}

          {/* MODULE 4: JOURNEY PLANNER */}
          {activeTab === "journey" && (
            <div>
              <h2 style={{ margin: "0 0 12px", fontSize: "16px" }}>Journey Planner</h2>
              <form onSubmit={handlePlanJourney} style={{ display: "flex", flexDirection: "column", gap: "8px", marginBottom: "14px" }}>
                <input
                  value={fromQuery}
                  onChange={(e) => setFromQuery(e.target.value)}
                  placeholder="Origin stop (e.g. Broadway)"
                  style={{ padding: "9px 12px", borderRadius: "8px", border: "1px solid var(--border)", fontSize: "13px" }}
                />
                <input
                  value={toQuery}
                  onChange={(e) => setToQuery(e.target.value)}
                  placeholder="Destination stop (e.g. Guindy)"
                  style={{ padding: "9px 12px", borderRadius: "8px", border: "1px solid var(--border)", fontSize: "13px" }}
                />
                <button
                  type="submit"
                  style={{
                    padding: "10px",
                    borderRadius: "8px",
                    border: "none",
                    background: "#2563eb",
                    color: "#fff",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  Find Bus Journeys
                </button>
              </form>

              {fromStop && toStop && (
                <div style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "10px" }}>
                  {fromStop.stop_name} → {toStop.stop_name}
                </div>
              )}

              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                {journeys.map((j, idx) => (
                  <div
                    key={idx}
                    style={{
                      padding: "12px",
                      borderRadius: "10px",
                      border: "1px solid var(--border)",
                      background: "#f8fafc",
                    }}
                  >
                    {j.legs.map((leg, lIdx) => (
                      <div key={lIdx}>
                        <div style={{ fontWeight: 700, fontSize: "14px", color: "#1d4ed8" }}>
                          Bus {leg.route_short_name} ({leg.stops_count} stops)
                        </div>
                        <div style={{ fontSize: "12px", marginTop: "4px" }}>
                          {leg.departure_time} → {leg.arrival_time}
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
              </div>

              {previewShape.length > 1 && (
                <button
                  onClick={() => setIsPreviewing((v) => !v)}
                  style={{
                    marginTop: "12px",
                    width: "100%",
                    padding: "9px",
                    borderRadius: "8px",
                    border: "none",
                    background: isPreviewing ? "#ef4444" : "#f59e0b",
                    color: "#fff",
                    fontWeight: 600,
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "6px",
                  }}
                >
                  {isPreviewing ? <Square size={14} /> : <Play size={14} />}
                  {isPreviewing ? "Stop Route Preview" : "Route Preview (Schedule-based)"}
                </button>
              )}
            </div>
          )}

          {/* MODULE 5: LIVE BUS MAP */}
          {activeTab === "live" && (
            <div>
              <h2 style={{ margin: "0 0 10px", fontSize: "16px" }}>Live Bus Map (Chennai MTC)</h2>
              {liveLoading && !liveData && <p style={{ fontSize: "13px" }}>Checking verified GPS feed...</p>}
              {liveData && (
                <div>
                  <div
                    style={{
                      padding: "12px",
                      borderRadius: "10px",
                      background: liveData.feed_status === "LIVE_VERIFIED" ? "#ecfdf5" : "#fef2f2",
                      border:
                        liveData.feed_status === "LIVE_VERIFIED"
                          ? "1px solid #10b981"
                          : "1px solid #ef4444",
                      marginBottom: "12px",
                    }}
                  >
                    <div
                      style={{
                        fontWeight: 700,
                        fontSize: "13px",
                        color: liveData.feed_status === "LIVE_VERIFIED" ? "#047857" : "#b91c1c",
                      }}
                    >
                      {liveData.feed_status === "LIVE_VERIFIED"
                        ? "LIVE — VERIFIED GPS"
                        : "Live tracking unavailable"}
                    </div>
                    <div style={{ fontSize: "12px", marginTop: "4px", color: "#334155" }}>
                      {liveData.message}
                    </div>
                  </div>

                  <div style={{ fontSize: "12px", color: "var(--text-muted)", lineHeight: 1.6 }}>
                    <div>Total received: <strong>{liveData.total_received}</strong></div>
                    <div>Verified (&le; 5m old): <strong>{liveData.verified_count}</strong></div>
                    <div>Rejected (stale/future): <strong>{liveData.rejected_stale}</strong></div>
                    <div>Rejected (invalid coords): <strong>{liveData.rejected_invalid}</strong></div>
                  </div>
                </div>
              )}
            </div>
          )}
        </aside>

        {/* Right: MapLibre GL JS */}
        <main style={{ flex: 1, position: "relative" }}>
          <TransitMap
            shape={activeShape}
            stops={selectedRoute?.stops || []}
            liveVehicles={activeTab === "live" ? liveData?.vehicles || [] : []}
            previewPoint={previewPoint}
            focusCenter={focusCenter}
          />
        </main>
      </div>
    </div>
  );
}

export default App;
