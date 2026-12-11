import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { Compass, Minus, Plus } from "lucide-react";
import type { LiveVehicle, OrderedStop } from "../api/client";

maplibregl.setWorkerUrl(maplibreWorkerUrl);

interface TransitMapProps {
  shape?: [number, number][];
  stops?: OrderedStop[];
  highlightedStop?: { stop_name: string; stop_lat: number; stop_lon: number; stop_id?: string; state?: string } | null;
  liveVehicles?: LiveVehicle[];
  previewPoint?: [number, number] | null;
  previewBearing?: number;
  focusCenter?: [number, number] | null;
  viewportTarget?: [number, number, number] | null; // [lon, lat, zoom]
  refitTrigger?: number;
}

const INDIA_CENTER: [number, number] = [78.9629, 20.5937];
const CARTO_VOYAGER_STYLE = "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json";

export function TransitMap({
  shape = [],
  stops = [],
  highlightedStop = null,
  liveVehicles = [],
  previewPoint = null,
  previewBearing = 0,
  focusCenter = null,
  viewportTarget = null,
  refitTrigger = 0,
}: TransitMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const stopMarkersRef = useRef<maplibregl.Marker[]>([]);
  const highlightMarkerRef = useRef<maplibregl.Marker | null>(null);
  const previewMarkerRef = useRef<maplibregl.Marker | null>(null);
  const [zoomLevel, setZoomLevel] = useState<number>(5.0);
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
          "line-width": 8,
          "line-opacity": 0.92,
        },
      });
      map.addLayer({
        id: "route-line-layer",
        type: "line",
        source: "route-line",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "#2563eb",
          "line-width": 4.5,
          "line-opacity": 0.92,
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
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 4, 8, 6, 12, 9, 16, 13],
          "circle-color": ["coalesce", ["get", "state_color"], "#2563eb"],
          "circle-opacity": 0.22,
        },
      });
      map.addLayer({
        id: "live-buses-core",
        type: "circle",
        source: "live-buses",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 2.8, 8, 4.2, 12, 6, 16, 8.5],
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
        new maplibregl.Popup({ offset: 12 })
          .setLngLat(feat.geometry.coordinates as [number, number])
          .setHTML(
            `<div style="font-family:Inter,sans-serif;padding:2px 4px">
              <div style="display:flex;align-items:center;gap:6px">
                <span style="width:9px;height:9px;border-radius:50%;background:${color};display:inline-block"></span>
                <strong style="font-size:13px;color:#0f172a">Bus ${props.vehicle_id}</strong>
              </div>
              <div style="font-size:11px;color:#475569;margin-top:2px">${props.state} • ${props.network_name}</div>
              ${props.route_id ? `<div style="font-size:12px;color:#2563eb;font-weight:600;margin-top:2px">Route ${props.route_id}</div>` : ""}
              <div style="font-size:11px;color:#059669;font-weight:600;margin-top:4px">● LIVE — Updated at ${props.updated_at_iso}</div>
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
      map.fitBounds(bounds, { padding: 70, maxZoom: 14, duration: 750 });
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
      el.style.width = isEndpoint ? "14px" : "9px";
      el.style.height = isEndpoint ? "14px" : "9px";
      el.style.borderRadius = "50%";
      el.style.background = idx === 0 ? "#10b981" : idx === stops.length - 1 ? "#ef4444" : "#ffffff";
      el.style.border = isEndpoint ? "2.5px solid #ffffff" : "2.5px solid #2563eb";
      el.style.boxShadow = "0 1px 4px rgba(15,23,42,0.3)";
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

  // Update highlighted single stop marker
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
      el.style.width = "50px";
      el.style.height = "34px";
      el.style.filter = "drop-shadow(0 8px 14px rgba(37, 99, 235, 0.55))";
      el.innerHTML = `
        <div class="preview-bus-rotator" style="width:100%;height:100%;transition:transform 120ms linear;">
          <svg viewBox="0 0 80 48" width="50" height="34" xmlns="http://www.w3.org/2000/svg">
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
        .setPopup(new maplibregl.Popup({ offset: 16 }).setText("3D Bus Preview (Schedule-based)"))
        .addTo(map);
    } else {
      previewMarkerRef.current.setLngLat(previewPoint);
    }

    const rot = previewMarkerRef.current.getElement().querySelector(".preview-bus-rotator") as HTMLElement | null;
    if (rot) {
      // Flip horizontally when driving westward so bus stays upright
      const flip = previewBearing > 90 && previewBearing < 270 ? "scaleX(-1)" : "";
      const tilt = flip ? (previewBearing - 180) * 0.25 : previewBearing * 0.25;
      rot.style.transform = `${flip} rotate(${Math.max(-25, Math.min(25, tilt))}deg)`;
    }
  }, [previewPoint, previewBearing]);

  // Fly to focus center (e.g. clicking a stop or bus)
  useEffect(() => {
    if (mapRef.current && focusCenter) {
      mapRef.current.flyTo({ center: focusCenter, zoom: 14.5, duration: 750 });
    }
  }, [focusCenter]);

  // Fly to state/country viewport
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

      {/* Top-Left Map Legend (bounded away from right-side zoom controls) */}
      <div className="pointer-events-none absolute top-4 left-4 right-16 z-10 flex w-fit max-w-[calc(100%-5rem)] flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-slate-200/90 bg-white/92 px-3 py-1.5 text-[11px] font-semibold text-slate-700 shadow-md backdrop-blur">
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-600 ring-2 ring-emerald-200" />
          State-Colored Live Bus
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
