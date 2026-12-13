import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { ArrowRight, Box, Compass, Eye, Layers, Minus, Navigation, Plus, RefreshCw, X } from "lucide-react";
import type { LiveVehicle, OrderedStop, VehicleInsight } from "../api/client";
import { BUS_3D_MIN_ZOOM, Bus3DLayer } from "./Bus3DLayer";
import { enhanceNaturalRoadsAnd3DEnvironment, setHdAerialMode } from "./RoadStyleEnhancer";

maplibregl.setWorkerUrl(maplibreWorkerUrl);

const LEG_COLORS = ["#2563eb", "#059669", "#d97706", "#7c3aed", "#db2777", "#0891b2"];

export interface NavigationHudLeg {
  modeLabel: string;
  routeShortName: string;
  fromStopName: string;
  toStopName: string;
  distanceKm: number;
  durationMin: number;
  fareAmount?: number;
  fareLabel?: string;
  stopsCount?: number;
  feedId?: string;
  shape?: [number, number][];
  boardCoord?: [number, number];
  alightCoord?: [number, number];
}

export interface NavigationHud {
  routeName: string;
  corridor: string;
  distanceKm?: number;
  durationMin?: number;
  fareLabel?: string;
  transfersCount?: number;
  legs?: NavigationHudLeg[];
  activeLegIdx?: number | null;
  onFocusLeg?: (idx: number) => void;
  onResetOverview?: () => void;
  onStop?: () => void;
}

interface TransitMapProps {
  shape?: [number, number][];
  stops?: OrderedStop[];
  accessPath?: [number, number][];
  highlightedStop?: { stop_name: string; stop_lat: number; stop_lon: number; stop_id?: string; state?: string } | null;
  liveVehicles?: LiveVehicle[];
  liveRadiusZone?: { lat: number; lon: number; radiusKm: number } | null;
  roadViewTrigger?: number;
  trackedVehicle?: LiveVehicle | null;
  trackedInsight?: VehicleInsight | null;
  onSelectVehicle?: (v: LiveVehicle) => void;
  userLocation?: { lat: number; lon: number; label: string } | null;
  focusCenter?: [number, number] | null;
  viewportTarget?: [number, number, number] | null;
  navigationHud?: NavigationHud | null;
  refitTrigger?: number;
}

const INDIA_CENTER: [number, number] = [78.9629, 20.5937];
const OPENFREEMAP_3D_STYLE = "https://tiles.openfreemap.org/styles/liberty";
const CARTO_VOYAGER_STYLE = "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json";

function createGeodesicCircle(lat: number, lon: number, radiusKm: number, points = 72): [number, number][] {
  const R = 6371.0;
  const latRad = (lat * Math.PI) / 180;
  const lonRad = (lon * Math.PI) / 180;
  const angDist = radiusKm / R;
  const ring: [number, number][] = [];
  for (let i = 0; i <= points; i++) {
    const brng = (i * 2 * Math.PI) / points;
    const pLat = Math.asin(
      Math.sin(latRad) * Math.cos(angDist) + Math.cos(latRad) * Math.sin(angDist) * Math.cos(brng)
    );
    const pLon =
      lonRad +
      Math.atan2(
        Math.sin(brng) * Math.sin(angDist) * Math.cos(latRad),
        Math.cos(angDist) - Math.sin(latRad) * Math.sin(pLat)
      );
    ring.push([(pLon * 180) / Math.PI, (pLat * 180) / Math.PI]);
  }
  return ring;
}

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
  accessPath = [],
  highlightedStop = null,
  liveVehicles = [],
  liveRadiusZone = null,
  roadViewTrigger = 0,
  trackedVehicle = null,
  trackedInsight = null,
  onSelectVehicle,
  userLocation = null,
  focusCenter = null,
  viewportTarget = null,
  navigationHud = null,
  refitTrigger = 0,
}: TransitMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const onSelectVehicleRef = useRef(onSelectVehicle);
  onSelectVehicleRef.current = onSelectVehicle;
  const stopMarkersRef = useRef<maplibregl.Marker[]>([]);
  const transferMarkersRef = useRef<maplibregl.Marker[]>([]);
  const radiusLabelMarkerRef = useRef<maplibregl.Marker | null>(null);
  const highlightMarkerRef = useRef<maplibregl.Marker | null>(null);
  const trackedMarkerRef = useRef<maplibregl.Marker | null>(null);
  const nearestBusStopMarkerRef = useRef<maplibregl.Marker | null>(null);
  const userMarkerRef = useRef<maplibregl.Marker | null>(null);
  const bus3DLayerRef = useRef<Bus3DLayer | null>(null);
  const is3DModeRef = useRef<boolean>(true);
  const isHdAerialRef = useRef<boolean>(true);
  const autoPitchedStreetRef = useRef<boolean>(false);
  const lastFlownVehicleKeyRef = useRef<string | null>(null);
  const [zoomLevel, setZoomLevel] = useState<number>(4.8);
  const [is3DMode, setIs3DMode] = useState<boolean>(true);
  const [isHdAerial, setIsHdAerial] = useState<boolean>(true);
  const [mapReady, setMapReady] = useState(false);
  is3DModeRef.current = is3DMode;
  isHdAerialRef.current = isHdAerial;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    let fellBackToCarto = false;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: OPENFREEMAP_3D_STYLE,
      center: INDIA_CENTER,
      zoom: 4.8,
      pitch: 24,
      bearing: -6,
      minZoom: 3.5,
      maxZoom: 20.5,
      maxPitch: 78,
      pixelRatio: Math.min(2, Math.max(window.devicePixelRatio || 1, 1.5)),
      canvasContextAttributes: {
        antialias: true,
        powerPreference: "high-performance",
      },
      scrollZoom: true,
      dragPan: true,
      dragRotate: true,
      pitchWithRotate: true,
      doubleClickZoom: true,
      touchZoomRotate: true,
      boxZoom: true,
    });

    map.on("error", (ev) => {
      if (!fellBackToCarto && ev?.error && String(ev.error).toLowerCase().includes("openfreemap")) {
        fellBackToCarto = true;
        map.setStyle(CARTO_VOYAGER_STYLE);
      }
    });

    map.on("zoom", () => {
      const z = Number(map.getZoom().toFixed(1));
      setZoomLevel(z);
      if (z < BUS_3D_MIN_ZOOM) {
        autoPitchedStreetRef.current = false;
      }
    });

    map.on("zoomend", () => {
      const z = map.getZoom();
      if (is3DModeRef.current && z >= 15.6 && map.getPitch() < 60) {
        map.easeTo({ pitch: 65, duration: 520 });
      } else if (is3DModeRef.current && z >= 13.2 && !autoPitchedStreetRef.current) {
        autoPitchedStreetRef.current = true;
        if (map.getPitch() < 46) {
          map.easeTo({ pitch: 56, duration: 520 });
        }
      }
    });

    map.on("load", () => {
      enhanceNaturalRoadsAnd3DEnvironment(map, isHdAerialRef.current);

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

      map.addSource("route-legs", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "route-legs-casing",
        type: "line",
        source: "route-legs",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "#ffffff",
          "line-width": ["case", ["==", ["get", "active"], 1], 10.5, 7.5],
          "line-opacity": 0.95,
        },
      });
      map.addLayer({
        id: "route-legs-layer",
        type: "line",
        source: "route-legs",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": ["get", "color"],
          "line-width": ["case", ["==", ["get", "active"], 1], 6.4, 4.4],
          "line-opacity": ["case", ["==", ["get", "dimmed"], 1], 0.35, 0.96],
        },
      });

      map.addSource("access-path", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "access-path-layer",
        type: "line",
        source: "access-path",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "#0891b2",
          "line-width": 4.5,
          "line-dasharray": [2.2, 2.0],
          "line-opacity": 0.95,
        },
      });

      map.addSource("live-radius-zone", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "live-radius-fill",
        type: "fill",
        source: "live-radius-zone",
        paint: {
          "fill-color": "#0ea5e9",
          "fill-opacity": 0.08,
        },
      });
      map.addLayer({
        id: "live-radius-stroke",
        type: "line",
        source: "live-radius-zone",
        paint: {
          "line-color": "#0284c7",
          "line-width": 2.6,
          "line-dasharray": [3, 2],
          "line-opacity": 0.88,
        },
      });

      // All-India WebGL GeoJSON source: state-colored dots when zoomed out (<12.6),
      // seamlessly fading out as Three.js real moving 3D buses appear at zoom >= 12.6
      map.addSource("live-buses", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "live-buses-halo",
        type: "circle",
        source: "live-buses",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 4.2, 8, 6.5, 12, 9.5, 13.5, 11],
          "circle-color": ["coalesce", ["get", "state_color"], "#2563eb"],
          "circle-opacity": ["interpolate", ["linear"], ["zoom"], 12.3, 0.24, 13.1, 0],
        },
      });
      map.addLayer({
        id: "live-buses-core",
        type: "circle",
        source: "live-buses",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 3, 8, 4.5, 12, 6.5, 13.5, 8],
          "circle-color": ["coalesce", ["get", "state_color"], "#2563eb"],
          "circle-opacity": ["interpolate", ["linear"], ["zoom"], 12.3, 1, 13.1, 0],
          "circle-stroke-width": 1.6,
          "circle-stroke-color": "#ffffff",
          "circle-stroke-opacity": ["interpolate", ["linear"], ["zoom"], 12.3, 1, 13.1, 0],
        },
      });

      // Direction triangles at medium overview zoom, fading out completely when 3D buses take over
      map.addLayer({
        id: "live-buses-direction",
        type: "symbol",
        source: "live-buses",
        minzoom: 10,
        maxzoom: 13.2,
        filter: ["has", "bearing"],
        layout: {
          "text-field": "▲",
          "text-size": ["interpolate", ["linear"], ["zoom"], 10, 9, 12.8, 11.5],
          "text-rotate": ["coalesce", ["get", "bearing"], 0],
          "text-rotation-alignment": "map",
          "text-allow-overlap": true,
          "text-ignore-placement": true,
        },
        paint: {
          "text-color": "#ffffff",
          "text-halo-color": "#0f172a",
          "text-halo-width": 1,
          "text-opacity": ["interpolate", ["linear"], ["zoom"], 12.3, 0.95, 13.0, 0],
        },
      });

      // Native Three.js 3D Moving Bus Models Layer (activates seamlessly at zoom >= 12.6)
      const bus3DLayer = new Bus3DLayer();
      bus3DLayerRef.current = bus3DLayer;
      map.addLayer(bus3DLayer);

      map.on("mousemove", (e) => {
        if (map.getZoom() >= BUS_3D_MIN_ZOOM && bus3DLayerRef.current) {
          const hit = bus3DLayerRef.current.pickVehicleAtPoint(e.point, 26);
          if (hit) {
            map.getCanvas().style.cursor = "pointer";
            return;
          }
        }
        const dotFeats = map.queryRenderedFeatures(e.point, { layers: ["live-buses-core"] });
        map.getCanvas().style.cursor = dotFeats.length > 0 && map.getZoom() < BUS_3D_MIN_ZOOM ? "pointer" : "";
      });

      map.on("click", (e) => {
        // 1. At zoom >= 12.6, hit-test live animated 3D bus meshes directly
        if (map.getZoom() >= BUS_3D_MIN_ZOOM && bus3DLayerRef.current) {
          const hit = bus3DLayerRef.current.pickVehicleAtPoint(e.point, 28);
          if (hit) {
            if (onSelectVehicleRef.current) {
              onSelectVehicleRef.current(hit);
            }
            return;
          }
        }

        // 2. At zoomed-out dot view, pick underlying GeoJSON dot feature
        const feats = map.queryRenderedFeatures(e.point, { layers: ["live-buses-core"] });
        const feat = feats?.[0];
        if (!feat || feat.geometry.type !== "Point") return;
        const props = feat.properties || {};
        const coords = feat.geometry.coordinates as [number, number];
        if (onSelectVehicleRef.current) {
          onSelectVehicleRef.current({
            feed_id: String(props.feed_id || ""),
            state: String(props.state || ""),
            state_color: String(props.state_color || "#2563eb"),
            network_name: String(props.network_name || ""),
            vehicle_id: String(props.vehicle_id || ""),
            route_id: props.route_id ? String(props.route_id) : undefined,
            trip_id: props.trip_id ? String(props.trip_id) : undefined,
            lat: coords[1],
            lon: coords[0],
            bearing: props.bearing !== undefined && props.bearing !== "" ? Number(props.bearing) : undefined,
            speed: props.speed !== undefined && props.speed !== "" ? Number(props.speed) : undefined,
            distance_km: props.distance_km !== undefined && props.distance_km !== "" ? Number(props.distance_km) : undefined,
            gps_timestamp: Number(props.gps_timestamp || 0),
            updated_at_iso: String(props.updated_at_iso || ""),
            status: "LIVE_VERIFIED",
          });
          return;
        }
        const color = props.state_color || "#059669";
        const speedKmh = props.speed && Number(props.speed) > 0 ? ` • ${Math.round(Number(props.speed) * 3.6)} km/h` : "";
        const distTag = props.distance_km !== undefined && props.distance_km !== "" ? `<div style="font-size:11px;color:#0284c7;font-weight:600;margin-top:2px">${props.distance_km} km away</div>` : "";
        new maplibregl.Popup({ offset: 12 })
          .setLngLat(coords)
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

    const handleMapZoomEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<{ direction: "in" | "out" | "reset"; step?: number }>).detail;
      if (!detail) return;
      if (detail.direction === "in") {
        map.zoomTo(map.getZoom() + (detail.step ?? 0.65), { duration: 120 });
      } else if (detail.direction === "out") {
        map.zoomTo(map.getZoom() - (detail.step ?? 0.65), { duration: 120 });
      } else if (detail.direction === "reset") {
        map.flyTo({ center: INDIA_CENTER, zoom: 4.8, pitch: is3DMode ? 24 : 0, bearing: 0, duration: 500 });
      }
    };
    window.addEventListener("ztransit-map-zoom", handleMapZoomEvent);

    mapRef.current = map;
    return () => {
      window.removeEventListener("ztransit-map-zoom", handleMapZoomEvent);
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Update route polyline + multi-leg color segments + numbered transfer hub markers
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const src = map.getSource("route-line") as maplibregl.GeoJSONSource | undefined;
    const legSrc = map.getSource("route-legs") as maplibregl.GeoJSONSource | undefined;
    if (!src) return;

    transferMarkersRef.current.forEach((m) => m.remove());
    transferMarkersRef.current = [];

    const legs = navigationHud?.legs || [];
    const hasMultiLegs = legs.length > 1 && legs.some((l) => (l.shape?.length || 0) > 1);
    const activeLegIdx = navigationHud?.activeLegIdx;

    if (hasMultiLegs && legSrc) {
      src.setData({ type: "FeatureCollection", features: [] });
      legSrc.setData({
        type: "FeatureCollection",
        features: legs
          .filter((l) => (l.shape?.length || 0) > 1)
          .map((l, idx) => ({
            type: "Feature" as const,
            properties: {
              color: LEG_COLORS[idx % LEG_COLORS.length],
              active: activeLegIdx === idx ? 1 : 0,
              dimmed: activeLegIdx != null && activeLegIdx !== idx ? 1 : 0,
            },
            geometry: {
              type: "LineString" as const,
              coordinates: l.shape || [],
            },
          })),
      });

      // Numbered interchange pills on map ("Change 1", "Change 2", ...)
      for (let i = 0; i < legs.length - 1; i++) {
        const curLeg = legs[i];
        const nextLeg = legs[i + 1];
        const coord = curLeg.alightCoord || curLeg.shape?.[curLeg.shape.length - 1] || nextLeg.boardCoord || nextLeg.shape?.[0];
        if (!coord) continue;
        const badgeColor = LEG_COLORS[(i + 1) % LEG_COLORS.length];
        const el = document.createElement("div");
        el.style.display = "flex";
        el.style.alignItems = "center";
        el.style.gap = "4px";
        el.style.padding = "3px 7px";
        el.style.borderRadius = "999px";
        el.style.background = "#ffffff";
        el.style.border = `2px solid ${badgeColor}`;
        el.style.boxShadow = "0 3px 10px rgba(15,23,42,0.32)";
        el.style.fontFamily = "Inter, sans-serif";
        el.style.fontSize = "10px";
        el.style.fontWeight = "800";
        el.style.color = "#0f172a";
        el.style.cursor = "pointer";
        el.innerHTML = `<span style="width:14px;height:14px;border-radius:999px;background:${badgeColor};color:#fff;display:inline-flex;align-items:center;justify-content:center;font-size:9px">${i + 1}</span><span>Change ${i + 1}: ${curLeg.toStopName}</span>`;
        const marker = new maplibregl.Marker({ element: el, anchor: "bottom" })
          .setLngLat(coord)
          .setPopup(
            new maplibregl.Popup({ offset: 16 }).setHTML(
              `<div style="font-family:Inter,sans-serif;max-width:230px">
                <div style="font-size:10px;font-weight:800;text-transform:uppercase;color:${badgeColor}">Bus Change #${i + 1}</div>
                <div style="font-size:12px;font-weight:800;color:#0f172a;margin-top:2px">${curLeg.toStopName}</div>
                <div style="font-size:11px;color:#475569;margin-top:4px">
                  Get down from <strong>${curLeg.routeShortName}</strong> and board <strong>${nextLeg.routeShortName}</strong>${nextLeg.fromStopName !== curLeg.toStopName ? ` at <strong>${nextLeg.fromStopName}</strong>` : ""}.
                </div>
              </div>`
            )
          )
          .addTo(map);
        transferMarkersRef.current.push(marker);
      }

      const focusCoords =
        activeLegIdx != null && legs[activeLegIdx]?.shape && (legs[activeLegIdx].shape?.length || 0) > 1
          ? legs[activeLegIdx].shape!
          : shape;
      if (focusCoords.length > 1) {
        const bounds = focusCoords.reduce(
          (b, coord) => b.extend(coord as [number, number]),
          new maplibregl.LngLatBounds(focusCoords[0], focusCoords[0])
        );
        map.fitBounds(bounds, { padding: 85, maxZoom: activeLegIdx != null ? 14.5 : 13.5, duration: 700 });
      }
    } else {
      if (legSrc) legSrc.setData({ type: "FeatureCollection", features: [] });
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
    }
  }, [shape, mapReady, refitTrigger, navigationHud]);

  // Update Stop Discovery access path polyline (User GPS -> chosen stop)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const accSrc = map.getSource("access-path") as maplibregl.GeoJSONSource | undefined;
    if (!accSrc) return;
    if (accessPath.length > 1) {
      accSrc.setData({
        type: "Feature",
        properties: {},
        geometry: { type: "LineString", coordinates: accessPath },
      });
      const bounds = accessPath.reduce(
        (b, coord) => b.extend(coord as [number, number]),
        new maplibregl.LngLatBounds(accessPath[0], accessPath[0])
      );
      map.fitBounds(bounds, { padding: 90, maxZoom: 16.2, duration: 750 });
    } else {
      accSrc.setData({ type: "FeatureCollection", features: [] });
    }
  }, [accessPath, mapReady]);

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

  // Pulsing Directional Beacon + Nearest Stop Highlight for Clicked / Tracked Live Bus
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    bus3DLayerRef.current?.setTrackedVehicle(trackedVehicle || null);
    if (trackedMarkerRef.current) {
      trackedMarkerRef.current.remove();
      trackedMarkerRef.current = null;
    }
    if (nearestBusStopMarkerRef.current) {
      nearestBusStopMarkerRef.current.remove();
      nearestBusStopMarkerRef.current = null;
    }
    if (trackedVehicle) {
      const show2DBadge = zoomLevel < BUS_3D_MIN_ZOOM;
      const rotDeg = trackedVehicle.bearing ?? 0;
      const el = document.createElement("div");
      el.className = "relative flex items-center justify-center";
      el.style.width = show2DBadge ? "46px" : "12px";
      el.style.height = show2DBadge ? "46px" : "12px";
      el.style.pointerEvents = "none";
      el.innerHTML = show2DBadge
        ? `
        <span class="live-beacon-ring" style="position:absolute;inset:2px;border-radius:9999px;background:${trackedVehicle.state_color || "#059669"};opacity:0.42;"></span>
        <div style="position:relative;display:flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:9999px;background:${trackedVehicle.state_color || "#059669"};border:3px solid #ffffff;box-shadow:0 4px 14px rgba(15,23,42,0.45);transform:rotate(${rotDeg}deg);">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="#ffffff"><path d="M12 2L20 20L12 16L4 20L12 2Z"/></svg>
        </div>
      `
        : `<span style="width:1px;height:1px;opacity:0;"></span>`;
      const speedTxt =
        trackedVehicle.speed && trackedVehicle.speed > 0
          ? ` • ${Math.round(trackedVehicle.speed * 3.6)} km/h`
          : "";
      const routeTitle = trackedInsight?.route_short_name || trackedVehicle.route_id;
      const odLine =
        trackedInsight?.origin_stop && trackedInsight?.destination_stop
          ? `<div style="font-size:11px;color:#0f172a;font-weight:600;margin-top:3px">${trackedInsight.origin_stop} → ${trackedInsight.destination_stop}</div>`
          : "";
      const nextLine = trackedInsight?.next_stop_name
        ? `<div style="font-size:11px;color:#047857;font-weight:700;margin-top:2px">Next Stop: ${trackedInsight.next_stop_name}${trackedInsight.next_stop_distance_km != null ? ` (${trackedInsight.next_stop_distance_km} km)` : ""}</div>`
        : "";
      const nearLine = trackedInsight?.nearest_stop_name
        ? `<div style="font-size:11px;color:#1d4ed8;font-weight:600;margin-top:1px">Nearest Stop: ${trackedInsight.nearest_stop_name}${trackedInsight.nearest_stop_distance_km != null ? ` (${trackedInsight.nearest_stop_distance_km} km)` : ""}</div>`
        : "";
      const dirLine = trackedInsight?.direction_label
        ? `<div style="font-size:11px;color:#64748b;margin-top:1px">Heading: ${trackedInsight.direction_label}</div>`
        : "";

      const popup = new maplibregl.Popup({
        anchor: "bottom",
        offset: show2DBadge ? 22 : 42,
        closeOnClick: false,
      }).setHTML(
        `<div style="font-family:Inter,sans-serif;padding:3px 5px;max-width:250px">
          <strong style="font-size:13px;color:#0f172a">Bus ${trackedVehicle.vehicle_id}</strong>
          <div style="font-size:11px;color:#475569;margin-top:2px">${trackedVehicle.state} • ${trackedVehicle.network_name}${speedTxt}</div>
          ${routeTitle ? `<div style="font-size:12px;color:#2563eb;font-weight:800;margin-top:2px">Route ${routeTitle}</div>` : ""}
          ${odLine}${nextLine}${nearLine}${dirLine}
          <div style="font-size:10px;color:#059669;font-weight:700;margin-top:4px">● LIVE GPS at ${trackedVehicle.updated_at_iso}</div>
        </div>`
      );
      trackedMarkerRef.current = new maplibregl.Marker({ element: el })
        .setLngLat([trackedVehicle.lon, trackedVehicle.lat])
        .setPopup(popup)
        .addTo(map);
      trackedMarkerRef.current.togglePopup();

      if (trackedInsight?.nearest_stop_lat != null && trackedInsight?.nearest_stop_lon != null) {
        const stopEl = document.createElement("div");
        stopEl.style.width = "16px";
        stopEl.style.height = "16px";
        stopEl.style.borderRadius = "50%";
        stopEl.style.background = "#0ea5e9";
        stopEl.style.border = "3px solid #ffffff";
        stopEl.style.boxShadow = "0 0 0 5px rgba(14,165,233,0.32)";
        nearestBusStopMarkerRef.current = new maplibregl.Marker({ element: stopEl })
          .setLngLat([trackedInsight.nearest_stop_lon, trackedInsight.nearest_stop_lat])
          .setPopup(
            new maplibregl.Popup({ offset: 12 }).setText(
              `Nearest Stop: ${trackedInsight.nearest_stop_name}`
            )
          )
          .addTo(map);
      }

      const vKey = `${trackedVehicle.feed_id}:${trackedVehicle.vehicle_id}`;
      if (lastFlownVehicleKeyRef.current !== vKey) {
        lastFlownVehicleKeyRef.current = vKey;
        map.flyTo({
          center: [trackedVehicle.lon, trackedVehicle.lat],
          zoom: 16.4,
          pitch: is3DMode ? 62 : 0,
          duration: 850,
        });
      }
    } else {
      lastFlownVehicleKeyRef.current = null;
    }
  }, [trackedVehicle, trackedInsight, is3DMode, zoomLevel >= BUS_3D_MIN_ZOOM]);

  // Update Geodesic Radius Boundary Ring for Nearby Live Buses (1 km to 250 km)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const src = map.getSource("live-radius-zone") as maplibregl.GeoJSONSource | undefined;
    if (radiusLabelMarkerRef.current) {
      radiusLabelMarkerRef.current.remove();
      radiusLabelMarkerRef.current = null;
    }
    if (!src) return;
    if (!liveRadiusZone) {
      src.setData({ type: "FeatureCollection", features: [] });
      return;
    }

    const ring = createGeodesicCircle(liveRadiusZone.lat, liveRadiusZone.lon, liveRadiusZone.radiusKm);
    src.setData({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [ring] },
    });

    const lblEl = document.createElement("div");
    lblEl.style.padding = "2px 8px";
    lblEl.style.borderRadius = "999px";
    lblEl.style.background = "rgba(2, 132, 199, 0.94)";
    lblEl.style.color = "#ffffff";
    lblEl.style.fontFamily = "Inter, sans-serif";
    lblEl.style.fontSize = "10px";
    lblEl.style.fontWeight = "800";
    lblEl.style.boxShadow = "0 2px 8px rgba(15,23,42,0.28)";
    lblEl.style.pointerEvents = "none";
    lblEl.textContent = `${liveRadiusZone.radiusKm} km Coverage Ring`;
    radiusLabelMarkerRef.current = new maplibregl.Marker({ element: lblEl, anchor: "center" })
      .setLngLat(ring[0])
      .addTo(map);

    const bounds = ring.reduce(
      (b, c) => b.extend(c as [number, number]),
      new maplibregl.LngLatBounds(ring[0], ring[0])
    );
    map.fitBounds(bounds, {
      padding: 60,
      maxZoom: 15.6,
      pitch: is3DModeRef.current ? (liveRadiusZone.radiusKm <= 5 ? 58 : 42) : 0,
      duration: 750,
    });
  }, [liveRadiusZone, mapReady]);

  // Road-Level "From the Road" Street Camera Trigger
  useEffect(() => {
    if (!roadViewTrigger || !mapRef.current || !mapReady) return;
    const map = mapRef.current;
    setIs3DMode(true);
    setIsHdAerial(true);
    setHdAerialMode(map, true);

    const v = trackedVehicle || liveVehicles[0];
    const targetLonLat: [number, number] = v
      ? [v.lon, v.lat]
      : liveRadiusZone
        ? [liveRadiusZone.lon, liveRadiusZone.lat]
        : userLocation
          ? [userLocation.lon, userLocation.lat]
          : (map.getCenter().toArray() as [number, number]);
    const roadBearing = v?.bearing ?? -14;
    map.flyTo({
      center: targetLonLat,
      zoom: 17.1,
      pitch: 70,
      bearing: roadBearing,
      duration: 950,
    });
  }, [roadViewTrigger, mapReady]);

  // Update WebGL live buses layer (both 2D dots & 3D moving Three.js fleet)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    bus3DLayerRef.current?.setVehicles(liveVehicles);
    const src = map.getSource("live-buses") as maplibregl.GeoJSONSource | undefined;
    if (!src) return;

    src.setData({
      type: "FeatureCollection",
      features: liveVehicles.map((v) => ({
        type: "Feature",
        properties: {
          feed_id: v.feed_id,
          vehicle_id: v.vehicle_id,
          route_id: v.route_id || "",
          trip_id: v.trip_id || "",
          state: v.state,
          state_color: v.state_color,
          network_name: v.network_name,
          gps_timestamp: v.gps_timestamp,
          updated_at_iso: v.updated_at_iso,
          ...(v.bearing != null ? { bearing: v.bearing } : {}),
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

  // Fly to focus center
  useEffect(() => {
    if (mapRef.current && focusCenter) {
      mapRef.current.flyTo({
        center: focusCenter,
        zoom: 15.2,
        pitch: is3DMode ? 55 : 0,
        bearing: is3DMode ? -16 : 0,
        duration: 850,
      });
    }
  }, [focusCenter, is3DMode]);

  // Fly to state/country/nearby viewport
  useEffect(() => {
    if (mapRef.current && viewportTarget) {
      mapRef.current.flyTo({
        center: [viewportTarget[0], viewportTarget[1]],
        zoom: viewportTarget[2],
        pitch: is3DMode && viewportTarget[2] >= 13.5 ? 58 : is3DMode && viewportTarget[2] >= 10 ? 48 : is3DMode ? 24 : 0,
        duration: 800,
      });
    }
  }, [viewportTarget, is3DMode]);

  const handleZoomIn = () => mapRef.current?.zoomIn({ duration: 250 });
  const handleZoomOut = () => mapRef.current?.zoomOut({ duration: 250 });
  const handleResetView = () =>
    mapRef.current?.flyTo({
      center: INDIA_CENTER,
      zoom: 4.8,
      pitch: is3DMode ? 24 : 0,
      bearing: 0,
      duration: 700,
    });
  const handleToggle3D = () => {
    const next = !is3DMode;
    setIs3DMode(next);
    mapRef.current?.easeTo({
      pitch: next ? (mapRef.current.getZoom() >= 15.2 ? 65 : mapRef.current.getZoom() >= 10 ? 52 : 30) : 0,
      bearing: next ? -16 : 0,
      duration: 600,
    });
  };
  const handleToggleHdAerial = () => {
    const next = !isHdAerial;
    setIsHdAerial(next);
    if (mapRef.current) {
      setHdAerialMode(mapRef.current, next);
    }
  };
  const handleEnterStreetRoadView = () => {
    const map = mapRef.current;
    if (!map) return;
    setIs3DMode(true);
    setIsHdAerial(true);
    setHdAerialMode(map, true);
    const v = trackedVehicle || liveVehicles[0];
    const centerPos: [number, number] = v
      ? [v.lon, v.lat]
      : liveRadiusZone
        ? [liveRadiusZone.lon, liveRadiusZone.lat]
        : (map.getCenter().toArray() as [number, number]);
    map.flyTo({
      center: centerPos,
      zoom: 17.1,
      pitch: 70,
      bearing: v?.bearing ?? -14,
      duration: 900,
    });
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-slate-100">
      <div ref={containerRef} className="h-full w-full" />

      {/* Top-Left Map Legend (offset cleanly beside sidebar toggle) */}
      <div className="pointer-events-none absolute top-4 left-16 right-16 z-10 flex w-fit max-w-[calc(100%-8.5rem)] flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-slate-200/90 bg-white/92 px-3 py-1.5 text-[11px] font-semibold text-slate-700 shadow-md backdrop-blur">
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-600 ring-2 ring-emerald-200" />
          {liveVehicles.length > 0 && zoomLevel >= BUS_3D_MIN_ZOOM
            ? "3D Moving Buses (Street Mode)"
            : liveVehicles.length > 0
              ? "GPS Dots (Zoom 13x+ for 3D Buses)"
              : "State-Colored Live GPS"}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full border-2 border-blue-600 bg-white" />
          Bus Stop
        </span>
      </div>

      {/* Map-Side Route Overview & Visual Bus-Changing Flow HUD */}
      {navigationHud && (
        <div className="absolute bottom-4 left-4 right-4 sm:right-auto sm:w-[465px] max-w-[calc(100%-2rem)] z-20 rounded-2xl border border-blue-200/90 bg-white/96 p-3.5 shadow-xl backdrop-blur">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2 py-0.5 text-[10px] font-extrabold uppercase text-white">
                  <Navigation size={10} /> Route Overview
                </span>
                {navigationHud.transfersCount !== undefined && (
                  <span
                    className={`rounded-md px-2 py-0.5 text-[10px] font-extrabold uppercase ${
                      navigationHud.transfersCount === 0
                        ? "bg-emerald-100 text-emerald-700"
                        : "bg-amber-100 text-amber-800"
                    }`}
                  >
                    {navigationHud.transfersCount === 0
                      ? "Direct"
                      : `${navigationHud.transfersCount} Bus Change${navigationHud.transfersCount > 1 ? "s" : ""}`}
                  </span>
                )}
                <span className="text-xs font-extrabold text-slate-900 truncate">
                  {navigationHud.routeName}
                </span>
              </div>
              <div className="mt-1 truncate text-xs font-semibold text-slate-600">
                {navigationHud.corridor}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {navigationHud.activeLegIdx != null && navigationHud.onResetOverview && (
                <button
                  type="button"
                  onClick={navigationHud.onResetOverview}
                  title="Show Full Route"
                  className="rounded-lg border border-blue-200 bg-blue-50 px-2 py-1 text-[10px] font-bold text-blue-700 hover:bg-blue-100 cursor-pointer"
                >
                  All Legs
                </button>
              )}
              {navigationHud.onStop && (
                <button
                  type="button"
                  onClick={navigationHud.onStop}
                  title="Close route overview"
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                >
                  <X size={16} />
                </button>
              )}
            </div>
          </div>

          <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs">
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
            {navigationHud.fareLabel && (
              <>
                <div className="h-6 w-px bg-slate-200" />
                <div className="min-w-0 text-right">
                  <span className="text-[10px] font-bold uppercase text-slate-400 block">Est. Fare</span>
                  <strong className="font-display text-xs font-extrabold text-emerald-700 truncate block max-w-[140px]">
                    {navigationHud.fareLabel}
                  </strong>
                </div>
              </>
            )}
          </div>

          {/* Interactive Bus-Changing Visual Flow inside Map Overview */}
          {navigationHud.legs && navigationHud.legs.length > 0 && (
            <div className="mt-2.5 max-h-40 overflow-y-auto space-y-1.5 pr-1">
              <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                {navigationHud.legs.length > 1 ? "Tap Any Leg to Focus Changing Flow on Map" : "Boarding Corridor"}
              </div>
              {navigationHud.legs.map((leg, lIdx) => {
                const legColor = LEG_COLORS[lIdx % LEG_COLORS.length];
                const isFocused = navigationHud.activeLegIdx === lIdx;
                return (
                  <div key={`hud-leg-${lIdx}`} className="space-y-1">
                    {lIdx > 0 && (
                      <div className="flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50/95 px-2.5 py-1 text-[10px] font-extrabold text-amber-800">
                        <RefreshCw size={10} className="shrink-0 text-amber-600" />
                        <span className="truncate">
                          Change #{lIdx} at <span className="underline">{leg.fromStopName}</span> → Board {leg.routeShortName}
                        </span>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => navigationHud.onFocusLeg?.(lIdx)}
                      className={`flex w-full items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-left text-[11px] transition cursor-pointer ${
                        isFocused ? "border-blue-500 bg-blue-50/85 ring-1 ring-blue-300" : "border-slate-200/80 bg-white hover:border-blue-300 hover:bg-slate-50"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className="h-5 w-1.5 shrink-0 rounded-full"
                          style={{ backgroundColor: legColor }}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-extrabold text-slate-900">
                            <span style={{ color: legColor }}>{leg.routeShortName}</span>
                            <span className="text-[10px] font-semibold text-slate-400">({leg.modeLabel})</span>
                          </div>
                          <div className="flex items-center gap-1 truncate text-[10px] text-slate-600">
                            <span className="truncate max-w-[115px]">{leg.fromStopName}</span>
                            <ArrowRight size={10} className="shrink-0 text-slate-400" />
                            <span className="truncate max-w-[115px]">{leg.toStopName}</span>
                          </div>
                        </div>
                      </div>
                      <div className="shrink-0 text-right text-[10px] font-bold tabular-nums">
                        <div className="text-slate-800">
                          {leg.distanceKm} km • {formatDuration(leg.durationMin)}
                        </div>
                        {leg.fareAmount != null && <div className="text-emerald-700">₹{leg.fareAmount}</div>}
                      </div>
                    </button>
                  </div>
                );
              })}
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
          onClick={handleToggle3D}
          title={is3DMode ? "Switch to 2D Top-Down View" : "Switch to 3D Buildings View"}
          className={`flex h-9 w-9 items-center justify-center gap-0.5 rounded-xl border text-[11px] font-black shadow-lg backdrop-blur transition cursor-pointer ${
            is3DMode
              ? "border-blue-500 bg-blue-600 text-white hover:bg-blue-700"
              : "border-slate-200/90 bg-white/95 text-slate-700 hover:bg-blue-50 hover:text-blue-600"
          }`}
        >
          <Box size={14} />
          <span>3D</span>
        </button>

        <button
          type="button"
          onClick={handleToggleHdAerial}
          title={isHdAerial ? "Disable HD Photographic Aerial Blend (Zoom 14x+)" : "Enable HD Photographic Aerial + 3D Blend"}
          className={`flex h-9 w-9 items-center justify-center gap-0.5 rounded-xl border text-[10px] font-black shadow-lg backdrop-blur transition cursor-pointer ${
            isHdAerial
              ? "border-emerald-500 bg-emerald-600 text-white hover:bg-emerald-700"
              : "border-slate-200/90 bg-white/95 text-slate-700 hover:bg-emerald-50 hover:text-emerald-700"
          }`}
        >
          <Layers size={12} />
          <span>HD</span>
        </button>

        <button
          type="button"
          onClick={handleEnterStreetRoadView}
          title="Street-Level From-the-Road View (Zoom 17x+)"
          className="flex h-9 w-9 flex-col items-center justify-center rounded-xl border border-cyan-500/80 bg-white/95 text-[8px] font-black text-cyan-700 shadow-lg backdrop-blur transition hover:bg-cyan-600 hover:text-white cursor-pointer"
        >
          <Eye size={13} />
          <span>ROAD</span>
        </button>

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
