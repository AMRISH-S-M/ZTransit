import { useEffect, useRef } from "react";
import * as maplibregl from "maplibre-gl";
import type { LiveVehicle, OrderedStop } from "../api/client";

interface TransitMapProps {
  shape?: [number, number][];
  stops?: OrderedStop[];
  liveVehicles?: LiveVehicle[];
  previewPoint?: [number, number] | null;
  focusCenter?: [number, number] | null;
}

const CHENNAI_CENTER: [number, number] = [80.2707, 13.0827];

export function TransitMap({
  shape = [],
  stops = [],
  liveVehicles = [],
  previewPoint = null,
  focusCenter = null,
}: TransitMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const stopMarkersRef = useRef<maplibregl.Marker[]>([]);
  const busMarkersRef = useRef<maplibregl.Marker[]>([]);
  const previewMarkerRef = useRef<maplibregl.Marker | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: "https://tiles.openfreemap.org/styles/liberty",
      center: CHENNAI_CENTER,
      zoom: 12,
    });

    map.addControl(new maplibregl.NavigationControl(), "top-right");

    map.on("load", () => {
      map.addSource("route-line", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "route-line-layer",
        type: "line",
        source: "route-line",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "#2563eb",
          "line-width": 5,
          "line-opacity": 0.85,
        },
      });
    });

    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Update route polyline
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const updateSource = () => {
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
        map.fitBounds(bounds, { padding: 60, maxZoom: 14, duration: 700 });
      } else {
        src.setData({ type: "FeatureCollection", features: [] });
      }
    };

    if (map.isStyleLoaded()) {
      updateSource();
    } else {
      map.once("load", updateSource);
    }
  }, [shape]);

  // Update stop markers
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    stopMarkersRef.current.forEach((m) => m.remove());
    stopMarkersRef.current = [];

    stops.forEach((s) => {
      const el = document.createElement("div");
      el.style.width = "10px";
      el.style.height = "10px";
      el.style.borderRadius = "50%";
      el.style.background = "#ffffff";
      el.style.border = "2.5px solid #1d4ed8";
      el.style.boxShadow = "0 1px 4px rgba(0,0,0,0.3)";

      const marker = new maplibregl.Marker({ element: el })
        .setLngLat([s.stop_lon, s.stop_lat])
        .setPopup(
          new maplibregl.Popup({ offset: 12 }).setHTML(
            `<strong>${s.stop_name}</strong><br/><span style="font-size:11px;color:#64748b">Stop #${s.stop_sequence}${s.departure_time ? ` • ${s.departure_time}` : ""}</span>`
          )
        )
        .addTo(map);
      stopMarkersRef.current.push(marker);
    });
  }, [stops]);

  // Update verified live bus markers
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    busMarkersRef.current.forEach((m) => m.remove());
    busMarkersRef.current = [];

    liveVehicles.slice(0, 250).forEach((v) => {
      const el = document.createElement("div");
      el.style.width = "14px";
      el.style.height = "14px";
      el.style.borderRadius = "50%";
      el.style.background = "#10b981";
      el.style.border = "2px solid #ffffff";
      el.style.boxShadow = "0 0 0 3px rgba(16,185,129,0.25)";

      const marker = new maplibregl.Marker({ element: el })
        .setLngLat([v.lon, v.lat])
        .setPopup(
          new maplibregl.Popup({ offset: 12 }).setHTML(
            `<strong>Bus ${v.vehicle_id}</strong><br/>` +
              (v.route_id ? `Route: ${v.route_id}<br/>` : "") +
              `<span style="color:#059669;font-size:11px;font-weight:600">LIVE — Updated at ${v.updated_at_iso}</span>`
          )
        )
        .addTo(map);
      busMarkersRef.current.push(marker);
    });
  }, [liveVehicles]);

  // Update Route Preview marker (clearly labeled schedule-based preview)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (previewMarkerRef.current) {
      previewMarkerRef.current.remove();
      previewMarkerRef.current = null;
    }
    if (previewPoint) {
      const el = document.createElement("div");
      el.style.width = "18px";
      el.style.height = "18px";
      el.style.borderRadius = "50%";
      el.style.background = "#f59e0b";
      el.style.border = "3px solid #ffffff";
      el.style.boxShadow = "0 0 12px rgba(245,158,11,0.7)";
      previewMarkerRef.current = new maplibregl.Marker({ element: el })
        .setLngLat(previewPoint)
        .setPopup(new maplibregl.Popup({ offset: 12 }).setText("Route Preview (Schedule-based)"))
        .addTo(map);
    }
  }, [previewPoint]);

  // Fly to focus center
  useEffect(() => {
    if (mapRef.current && focusCenter) {
      mapRef.current.flyTo({ center: focusCenter, zoom: 14, duration: 700 });
    }
  }, [focusCenter]);

  return (
    <div style={{ position: "relative", width: "100%", height: "100%" }}>
      <div ref={containerRef} style={{ width: "100%", height: "100%" }} />
    </div>
  );
}
