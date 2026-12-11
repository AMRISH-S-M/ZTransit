import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { Compass, Minus, Navigation, Plus, X } from "lucide-react";
import type { LiveVehicle, OrderedStop } from "../api/client";

maplibregl.setWorkerUrl(maplibreWorkerUrl);

export interface NavigationHud {
  routeName: string;
  corridor: string;
  distanceKm?: number;
  durationMin?: number;
  progressPct?: number;
  isPreviewing?: boolean;
  onStop?: () => void;
}

interface TransitMapProps {
  shape?: [number, number][];
  stops?: OrderedStop[];
  highlightedStop?: { stop_name: string; stop_lat: number; stop_lon: number; stop_id?: string; state?: string } | null;
  liveVehicles?: LiveVehicle[];
  trackedVehicle?: LiveVehicle | null;
  userLocation?: { lat: number; lon: number; label: string } | null;
  previewPoint?: [number, number] | null;
  previewBearing?: number;
  focusCenter?: [number, number] | null;
  viewportTarget?: [number, number, number] | null;
  navigationHud?: NavigationHud | null;
  refitTrigger?: number;
}

const INDIA_CENTER: [number, number] = [78.9629, 20.5937];
const CARTO_VOYAGER_STYLE = "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json";

function formatDuration(min?: number): string {
  if (!min || min <= 0) return "—";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function TransitMap({
  shape = [],
  stops = [],
  highlightedStop = null,
  liveVehicles = [],
  trackedVehicle = null,
  userLocation = null,
  previewPoint = null,
  previewBearing = 0,
  focusCenter = null,
  viewportTarget = null,
  navigationHud = null,
  refitTrigger = 0,
}: TransitMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const stopMarkersRef = useRef<maplibregl.Marker[]>([]);
  const highlightMarkerRef = useRef<maplibregl.Marker | null>(null);
  const previewMarkerRef = useRef<maplibregl.Marker | null>(null);
  const trackedMarkerRef = useRef<maplibregl.Marker | null>(null);
  const userMarkerRef = useRef<maplibregl.Marker | null>(null);
  const [zoomLevel, setZoomLevel] = useState<number>(4.8);
  const [mapReady, setMapReady] = useState(false);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: CARTO_VOYAGER_STYLE,
      center: INDIA_CENTER,
      zoom: 4.8,
      minZoom: 3.5,
      maxZoom: 19,
      scrollZoom: true,
      dragPan: true,
      doubleClickZoom: true,
      touchZoomRotate: true,
      boxZoom: true,
    });

    map.on("zoom", () => {
      setZoomLevel(Number(map.getZoom().toFixed(1)));
    });

    map.on("load", () => {
      map.addSource("route-line", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "route-line-casing",
        type: "line",
        source: "route-line",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "#ffffff",
          "line-width": 8.5,
          "line-opacity": 0.94,
        },
      });
      map.addLayer({
        id: "route-line-layer",
        type: "line",
        source: "route-line",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "#2563eb",
          "line-width": 4.8,
          "line-opacity": 0.94,
        },
      });

      // All-India WebGL GeoJSON source & state-colored layers
      map.addSource("live-buses", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "live-buses-halo",
        type: "circle",
        source: "live-buses",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 4.2, 8, 6.5, 12, 9.5, 16, 13.5],
          "circle-color": ["coalesce", ["get", "state_color"], "#2563eb"],
          "circle-opacity": 0.24,
        },
      });
      map.addLayer({
        id: "live-buses-core",
        type: "circle",
        source: "live-buses",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 3, 8, 4.5, 12, 6.5, 16, 9],
          "circle-color": ["coalesce", ["get", "state_color"], "#2563eb"],
          "circle-stroke-width": 1.6,
          "circle-stroke-color": "#ffffff",
        },
      });

      map.on("mouseenter", "live-buses-core", () => {
        map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", "live-buses-core", () => {
        map.getCanvas().style.cursor = "";
      });
      map.on("click", "live-buses-core", (e) => {
        const feat = e.features?.[0];
        if (!feat || feat.geometry.type !== "Point") return;
        const props = feat.properties || {};
        const color = props.state_color || "#059669";
        const speedKmh = props.speed && Number(props.speed) > 0 ? ` • ${Math.round(Number(props.speed) * 3.6)} km/h` : "";
        const distTag = props.distance_km !== undefined && props.distance_km !== "" ? `<div style="font-size:11px;color:#0284c7;font-weight:600;margin-top:2px">${props.distance_km} km away</div>` : "";
        new maplibregl.Popup({ offset: 12 })
          .setLngLat(feat.geometry.coordinates as [number, number])
          .setHTML(
            `<div style="font-family:Inter,sans-serif;padding:2px 4px">
              <div style="display:flex;align-items:center;gap:6px">
                <span style="width:9px;height:9px;border-radius:50%;background:${color};display:inline-block"></span>
                <strong style="font-size:13px;color:#0f172a">Bus ${props.vehicle_id}</strong>
              </div>
              <div style="font-size:11px;color:#475569;margin-top:2px">${props.state} • ${props.network_name}${speedKmh}</div>
              ${props.route_id ? `<div style="font-size:12px;color:#2563eb;font-weight:700;margin-top:2px">Route ${props.route_id}</div>` : ""}
              ${distTag}
              <div style="font-size:11px;color:#059669;font-weight:600;margin-top:4px">● LIVE GPS — Updated at ${props.updated_at_iso}</div>
            </div>`
          )
          .addTo(map);
      });

      setMapReady(true);
    });

    const resizeObserver = new ResizeObserver(() => {
      map.resize();
    });
    resizeObserver.observe(containerRef.current);

    mapRef.current = map;
    return () => {
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Update route polyline and fit bounds
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const src = map.getSource("route-line") as maplibregl.GeoJSONSource | undefined;
    if (!src) return;

    if (shape.length > 1) {
      src.setData({
        type: "Feature",
        properties: {},
        geometry: { type: "LineString", coordinates: shape },
      });
      const bounds = shape.reduce(
        (b, coord) => b.extend(coord as [number, number]),
        new maplibregl.LngLatBounds(shape[0], shape[0])
      );
      map.fitBounds(bounds, { padding: 75, maxZoom: 14, duration: 750 });
    } else {
      src.setData({ type: "FeatureCollection", features: [] });
    }
  }, [shape, mapReady, refitTrigger]);

  // Update stop markers along selected route
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    stopMarkersRef.current.forEach((m) => m.remove());
    stopMarkersRef.current = [];

    stops.forEach((s, idx) => {
      const isEndpoint = idx === 0 || idx === stops.length - 1;
      const el = document.createElement("div");
      el.style.width = isEndpoint ? "15px" : "9px";
      el.style.height = isEndpoint ? "15px" : "9px";
      el.style.borderRadius = "50%";
      el.style.background = idx === 0 ? "#10b981" : idx === stops.length - 1 ? "#ef4444" : "#ffffff";
      el.style.border = isEndpoint ? "2.5px solid #ffffff" : "2.5px solid #2563eb";
      el.style.boxShadow = "0 1px 4px rgba(15,23,42,0.35)";
      el.style.cursor = "pointer";

      const marker = new maplibregl.Marker({ element: el })
        .setLngLat([s.stop_lon, s.stop_lat])
        .setPopup(
          new maplibregl.Popup({ offset: 12 }).setHTML(
            `<div style="font-family:Inter,sans-serif">
              <strong style="font-size:12px">${s.stop_name}</strong><br/>
              <span style="font-size:11px;color:#64748b">Stop #${s.stop_sequence}${s.departure_time ? ` • ${s.departure_time}` : ""}</span>
            </div>`
          )
        )
        .addTo(map);
      stopMarkersRef.current.push(marker);
    });
  }, [stops]);

  // Highlighted stop marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (highlightMarkerRef.current) {
      highlightMarkerRef.current.remove();
      highlightMarkerRef.current = null;
    }
    if (highlightedStop) {
      const el = document.createElement("div");
      el.style.width = "18px";
      el.style.height = "18px";
      el.style.borderRadius = "50%";
      el.style.background = "#2563eb";
      el.style.border = "3px solid #ffffff";
      el.style.boxShadow = "0 0 0 6px rgba(37, 99, 235, 0.28)";
      highlightMarkerRef.current = new maplibregl.Marker({ element: el })
        .setLngLat([highlightedStop.stop_lon, highlightedStop.stop_lat])
        .setPopup(
          new maplibregl.Popup({ offset: 14 }).setHTML(
            `<div style="font-family:Inter,sans-serif">
              <strong style="font-size:12px">${highlightedStop.stop_name}</strong>
              ${highlightedStop.state ? `<div style="font-size:11px;color:#2563eb">${highlightedStop.state}</div>` : ""}
              ${highlightedStop.stop_id ? `<div style="font-size:11px;color:#64748b">ID: ${highlightedStop.stop_id}</div>` : ""}
            </div>`
          )
        )
        .addTo(map);
    }
  }, [highlightedStop]);

  // User live location blue GPS dot
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (userMarkerRef.current) {
      userMarkerRef.current.remove();
      userMarkerRef.current = null;
    }
    if (userLocation) {
      const el = document.createElement("div");
      el.className = "relative flex items-center justify-center";
      el.style.width = "26px";
      el.style.height = "26px";
      el.innerHTML = `
        <span class="live-beacon-ring" style="position:absolute;inset:0;border-radius:9999px;background:rgba(37,99,235,0.35);"></span>
        <span style="position:relative;width:14px;height:14px;border-radius:9999px;background:#2563eb;border:2.5px solid #ffffff;box-shadow:0 2px 6px rgba(15,23,42,0.4);"></span>
      `;
      userMarkerRef.current = new maplibregl.Marker({ element: el })
        .setLngLat([userLocation.lon, userLocation.lat])
        .setPopup(new maplibregl.Popup({ offset: 14 }).setText(`Your Location (${userLocation.label})`))
        .addTo(map);
    }
  }, [userLocation]);

  // Pulsing Beacon for Specific Tracked Live Bus
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (trackedMarkerRef.current) {
      trackedMarkerRef.current.remove();
      trackedMarkerRef.current = null;
    }
    if (trackedVehicle) {
      const el = document.createElement("div");
      el.className = "relative flex items-center justify-center";
      el.style.width = "40px";
      el.style.height = "40px";
      el.innerHTML = `
        <span class="live-beacon-ring" style="position:absolute;inset:2px;border-radius:9999px;background:${trackedVehicle.state_color || "#059669"};opacity:0.45;"></span>
        <div style="position:relative;display:flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:9999px;background:${trackedVehicle.state_color || "#059669"};border:3px solid #ffffff;box-shadow:0 4px 12px rgba(15,23,42,0.45);">
          <span style="width:7px;height:7px;border-radius:9999px;background:#ffffff;"></span>
        </div>
      `;
      const speedTxt =
        trackedVehicle.speed && trackedVehicle.speed > 0
          ? ` • ${Math.round(trackedVehicle.speed * 3.6)} km/h`
          : "";
      const popup = new maplibregl.Popup({ offset: 20, closeOnClick: false }).setHTML(
        `<div style="font-family:Inter,sans-serif;padding:2px 4px">
          <strong style="font-size:13px;color:#0f172a">Tracking Bus ${trackedVehicle.vehicle_id}</strong>
          <div style="font-size:11px;color:#475569;margin-top:2px">${trackedVehicle.state} • ${trackedVehicle.network_name}${speedTxt}</div>
          ${trackedVehicle.route_id ? `<div style="font-size:12px;color:#2563eb;font-weight:700;margin-top:2px">Route ${trackedVehicle.route_id}</div>` : ""}
          <div style="font-size:11px;color:#059669;font-weight:600;margin-top:3px">● LIVE GPS at ${trackedVehicle.updated_at_iso}</div>
        </div>`
      );
      trackedMarkerRef.current = new maplibregl.Marker({ element: el })
        .setLngLat([trackedVehicle.lon, trackedVehicle.lat])
        .setPopup(popup)
        .addTo(map);
      trackedMarkerRef.current.togglePopup();
      map.flyTo({ center: [trackedVehicle.lon, trackedVehicle.lat], zoom: 14.8, duration: 850 });
    }
  }, [trackedVehicle]);

  // Update WebGL live buses layer (state-colored)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const src = map.getSource("live-buses") as maplibregl.GeoJSONSource | undefined;
    if (!src) return;

    src.setData({
      type: "FeatureCollection",
      features: liveVehicles.map((v) => ({
        type: "Feature",
        properties: {
          vehicle_id: v.vehicle_id,
          route_id: v.route_id || "",
          state: v.state,
          state_color: v.state_color,
          network_name: v.network_name,
          updated_at_iso: v.updated_at_iso,
          speed: v.speed ?? "",
          distance_km: v.distance_km ?? "",
        },
        geometry: {
          type: "Point",
          coordinates: [v.lon, v.lat],
        },
      })),
    });
  }, [liveVehicles, mapReady]);

  // Update 3D Bus Route Preview marker (bearing-rotated 3D bus SVG)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!previewPoint) {
      if (previewMarkerRef.current) {
        previewMarkerRef.current.remove();
        previewMarkerRef.current = null;
      }
      return;
    }

    if (!previewMarkerRef.current) {
      const el = document.createElement("div");
      el.style.width = "54px";
      el.style.height = "36px";
      el.style.filter = "drop-shadow(0 8px 14px rgba(37, 99, 235, 0.55))";
      el.innerHTML = `
        <div class="preview-bus-rotator" style="width:100%;height:100%;transition:transform 100ms linear;">
          <svg viewBox="0 0 80 48" width="54" height="36" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <linearGradient id="pBusBody" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="#f59e0b"/>
                <stop offset="100%" stop-color="#d97706"/>
              </linearGradient>
            </defs>
            <polygon points="12,8 62,8 68,14 8,14" fill="#fde68a"/>
            <rect x="20" y="5" width="12" height="4" rx="2" fill="#ffffff"/>
            <rect x="42" y="5" width="12" height="4" rx="2" fill="#ffffff"/>
            <rect x="6" y="13" width="66" height="24" rx="7" fill="url(#pBusBody)" stroke="#ffffff" stroke-width="2.5"/>
            <rect x="12" y="17" width="11" height="9" rx="2" fill="#e0f2fe"/>
            <rect x="26" y="17" width="11" height="9" rx="2" fill="#e0f2fe"/>
            <rect x="40" y="17" width="11" height="9" rx="2" fill="#e0f2fe"/>
            <rect x="54" y="17" width="14" height="10" rx="3" fill="#bae6fd"/>
            <rect x="6" y="28" width="66" height="4" fill="#2563eb"/>
            <circle cx="20" cy="39" r="5" fill="#0f172a" stroke="#ffffff" stroke-width="1.8"/>
            <circle cx="58" cy="39" r="5" fill="#0f172a" stroke="#ffffff" stroke-width="1.8"/>
            <circle cx="70" cy="27" r="2.8" fill="#fef08a"/>
          </svg>
        </div>
      `;
      previewMarkerRef.current = new maplibregl.Marker({ element: el })
        .setLngLat(previewPoint)
        .setPopup(new maplibregl.Popup({ offset: 16 }).setText("Schedule-Based 3D Navigation Preview"))
        .addTo(map);
    } else {
      previewMarkerRef.current.setLngLat(previewPoint);
    }

    const rot = previewMarkerRef.current.getElement().querySelector(".preview-bus-rotator") as HTMLElement | null;
    if (rot) {
      const flip = previewBearing > 90 && previewBearing < 270 ? "scaleX(-1)" : "";
      const tilt = flip ? (previewBearing - 180) * 0.25 : previewBearing * 0.25;
      rot.style.transform = `${flip} rotate(${Math.max(-25, Math.min(25, tilt))}deg)`;
    }
  }, [previewPoint, previewBearing]);

  // Fly to focus center
  useEffect(() => {
    if (mapRef.current && focusCenter) {
      mapRef.current.flyTo({ center: focusCenter, zoom: 14.5, duration: 750 });
    }
  }, [focusCenter]);

  // Fly to state/country/nearby viewport
  useEffect(() => {
    if (mapRef.current && viewportTarget) {
      mapRef.current.flyTo({
        center: [viewportTarget[0], viewportTarget[1]],
        zoom: viewportTarget[2],
        duration: 800,
      });
    }
  }, [viewportTarget]);

  const handleZoomIn = () => mapRef.current?.zoomIn({ duration: 250 });
  const handleZoomOut = () => mapRef.current?.zoomOut({ duration: 250 });
  const handleResetView = () =>
    mapRef.current?.flyTo({ center: INDIA_CENTER, zoom: 4.8, duration: 700 });

  return (
    <div className="relative h-full w-full overflow-hidden bg-slate-100">
      <div ref={containerRef} className="h-full w-full" />

      {/* Top-Left Map Legend */}
      <div className="pointer-events-none absolute top-4 left-4 right-16 z-10 flex w-fit max-w-[calc(100%-5rem)] flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-slate-200/90 bg-white/92 px-3 py-1.5 text-[11px] font-semibold text-slate-700 shadow-md backdrop-blur">
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-600 ring-2 ring-emerald-200" />
          State-Colored Live GPS
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full border-2 border-blue-600 bg-white" />
          Bus Stop
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-amber-500 ring-2 ring-amber-200" />
          3D Preview Bus
        </span>
      </div>

      {/* GMap-Style Navigation Trip HUD when Start Journey / Preview is active */}
      {navigationHud && (
        <div className="absolute bottom-4 left-4 right-4 sm:right-auto sm:w-[370px] z-20 rounded-2xl border border-blue-200/90 bg-white/96 p-3.5 shadow-xl backdrop-blur">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2 py-0.5 text-[10px] font-extrabold uppercase text-white">
                  <Navigation size={10} /> {navigationHud.isPreviewing ? "Journey Active" : "Route Overview"}
                </span>
                <span className="text-xs font-extrabold text-slate-900 truncate">
                  {navigationHud.routeName}
                </span>
              </div>
              <div className="mt-1 truncate text-xs font-semibold text-slate-600">
                {navigationHud.corridor}
              </div>
            </div>
            {navigationHud.onStop && (
              <button
                type="button"
                onClick={navigationHud.onStop}
                title="Close navigation preview"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
              >
                <X size={16} />
              </button>
            )}
          </div>

          <div className="mt-2.5 flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2 text-xs">
            <div>
              <span className="text-[10px] font-bold uppercase text-slate-400 block">Distance</span>
              <strong className="font-display text-sm font-extrabold text-slate-900">
                {navigationHud.distanceKm ? `${navigationHud.distanceKm} km` : "—"}
              </strong>
            </div>
            <div className="h-6 w-px bg-slate-200" />
            <div>
              <span className="text-[10px] font-bold uppercase text-slate-400 block">Est. Time</span>
              <strong className="font-display text-sm font-extrabold text-emerald-700">
                {formatDuration(navigationHud.durationMin)}
              </strong>
            </div>
            <div className="h-6 w-px bg-slate-200" />
            <div className="text-right">
              <span className="text-[10px] font-bold uppercase text-slate-400 block">Mode</span>
              <strong className="text-[11px] font-bold text-amber-600">
                {navigationHud.isPreviewing ? `3D Preview ${navigationHud.progressPct ?? 0}%` : "Static Path"}
              </strong>
            </div>
          </div>

          {navigationHud.isPreviewing && (
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
              <div
                className="h-full rounded-full bg-gradient-to-r from-blue-600 to-emerald-500 transition-all duration-100"
                style={{ width: `${navigationHud.progressPct ?? 0}%` }}
              />
            </div>
          )}
        </div>
      )}

      {/* Crisp Floating Zoom & Compass Controls */}
      <div className="absolute top-4 right-4 z-10 flex flex-col gap-2">
        <div className="flex flex-col overflow-hidden rounded-xl border border-slate-200/90 bg-white/95 shadow-lg backdrop-blur">
          <button
            type="button"
            onClick={handleZoomIn}
            title="Zoom in"
            className="flex h-9 w-9 items-center justify-center text-slate-700 transition hover:bg-blue-50 hover:text-blue-600 cursor-pointer"
          >
            <Plus size={18} />
          </button>
          <div className="border-y border-slate-200 py-0.5 text-center text-[10px] font-bold text-slate-500 tabular-nums">
            {zoomLevel}x
          </div>
          <button
            type="button"
            onClick={handleZoomOut}
            title="Zoom out"
            className="flex h-9 w-9 items-center justify-center text-slate-700 transition hover:bg-blue-50 hover:text-blue-600 cursor-pointer"
          >
            <Minus size={18} />
          </button>
        </div>

        <button
          type="button"
          onClick={handleResetView}
          title="Reset to All India View"
          className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200/90 bg-white/95 text-slate-700 shadow-lg backdrop-blur transition hover:bg-blue-50 hover:text-blue-600 cursor-pointer"
        >
          <Compass size={18} />
        </button>
      </div>
    </div>
  );
}
