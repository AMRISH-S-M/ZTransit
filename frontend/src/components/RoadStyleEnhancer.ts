import * as maplibregl from "maplibre-gl";

/**
 * Transitions OpenFreeMap road layers seamlessly into natural asphalt surfaces,
 * concrete sidewalk curbs, dashed white lane markings, median strips, and rich
 * 3D building shading as the user zooms into street level (zoom >= 12.4).
 */
const ESRI_WORLD_IMAGERY_TILES = [
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
];
const AWS_TERRARIUM_DEM_TILES = [
  "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",
];

export function setHdAerialMode(map: maplibregl.Map, enabled: boolean): void {
  if (map.getLayer("ztransit-aerial-hd")) {
    try {
      map.setPaintProperty(
        "ztransit-aerial-hd",
        "raster-opacity",
        enabled ? ["interpolate", ["linear"], ["zoom"], 13.5, 0, 14.5, 0.72, 15.6, 0.98] : 0
      );
    } catch {
      // ignore cleanly
    }
  }
  const landOpacity = enabled
    ? ["interpolate", ["linear"], ["zoom"], 13.6, 0.92, 15.2, 0.04]
    : 0.92;
  for (const lid of [
    "background",
    "park",
    "landcover_grass",
    "landcover_wood",
    "landuse_residential",
    "landuse_commercial",
    "landuse_industrial",
    "landuse",
    "building",
  ]) {
    if (map.getLayer(lid)) {
      try {
        map.setPaintProperty(lid, lid === "background" ? "background-opacity" : "fill-opacity", landOpacity as never);
      } catch {
        // ignore cleanly
      }
    }
  }

  // Keep road and place labels sharp and crisp over dark HD satellite imagery
  for (const lid of ["road_label", "label_other", "label_village", "label_town", "label_city", "poi_r7", "poi_r20"]) {
    if (map.getLayer(lid)) {
      try {
        map.setPaintProperty(
          lid,
          "text-color",
          enabled
            ? ["interpolate", ["linear"], ["zoom"], 14.2, "#1e293b", 15.5, "#f8fafc"]
            : "#1e293b"
        );
        map.setPaintProperty(
          lid,
          "text-halo-color",
          enabled
            ? ["interpolate", ["linear"], ["zoom"], 14.2, "rgba(255,255,255,0.92)", 15.5, "rgba(15,23,42,0.92)"]
            : "rgba(255,255,255,0.92)"
        );
        map.setPaintProperty(lid, "text-halo-width", enabled ? 2.0 : 1.5);
      } catch {
        // ignore cleanly
      }
    }
  }
}

export function enhanceNaturalRoadsAnd3DEnvironment(map: maplibregl.Map, hdAerialEnabled = true): void {
  const safePaint = (layerId: string, prop: string, value: unknown) => {
    if (map.getLayer(layerId)) {
      try {
        map.setPaintProperty(layerId, prop as never, value as never);
      } catch {
        // Ignore style variations gracefully
      }
    }
  };

  // 0. High-resolution real photographic aerial imagery (sharp contrast + zero cartoon wash at deep zoom)
  if (!map.getSource("ztransit-aerial-src")) {
    try {
      map.addSource("ztransit-aerial-src", {
        type: "raster",
        tiles: ESRI_WORLD_IMAGERY_TILES,
        tileSize: 256,
        maxzoom: 17,
        attribution: "Imagery © Esri World Imagery",
      });
    } catch {
      // ignore if style fails
    }
  }
  if (map.getSource("ztransit-aerial-src") && !map.getLayer("ztransit-aerial-hd")) {
    const firstOverlay =
      ["water", "road_minor_casing", "road_trunk_primary_casing", "building-3d"].find((id) => map.getLayer(id)) || undefined;
    try {
      map.addLayer(
        {
          id: "ztransit-aerial-hd",
          type: "raster",
          source: "ztransit-aerial-src",
          minzoom: 13.4,
          paint: {
            "raster-opacity": hdAerialEnabled
              ? ["interpolate", ["linear"], ["zoom"], 13.5, 0, 14.5, 0.72, 15.6, 0.98]
              : 0,
            "raster-saturation": 0.28,
            "raster-contrast": 0.22,
            "raster-brightness-min": 0.03,
            "raster-brightness-max": 0.98,
            "raster-resampling": "linear",
            "raster-fade-duration": 180,
          },
        },
        firstOverlay
      );
    } catch {
      // ignore cleanly
    }
  }

  // 0b. Real 3D Elevation Terrain & Relief Hillshade for Hills/Ghats (AWS Open Data Terrarium)
  if (!map.getSource("ztransit-terrain-src")) {
    try {
      map.addSource("ztransit-terrain-src", {
        type: "raster-dem",
        tiles: AWS_TERRARIUM_DEM_TILES,
        tileSize: 256,
        encoding: "terrarium",
        maxzoom: 15,
      });
      map.setTerrain({ source: "ztransit-terrain-src", exaggeration: 1.35 });
    } catch {
      // ignore if WebGL terrain fails cleanly
    }
  }

  // 1. Concrete Sidewalk / Curb Shoulders around asphalt roads
  const curbZoomColor = [
    "interpolate",
    ["linear"],
    ["zoom"],
    12.2,
    "#e9ac77",
    13.4,
    "#cbd5e1",
    16.0,
    "#94a3b8",
  ];
  const curbLayers = [
    "road_motorway_casing",
    "road_trunk_primary_casing",
    "road_secondary_tertiary_casing",
    "road_minor_casing",
    "road_link_casing",
    "road_motorway_link_casing",
    "road_service_track_casing",
    "bridge_motorway_casing",
    "bridge_trunk_primary_casing",
    "bridge_secondary_tertiary_casing",
    "bridge_street_casing",
    "bridge_link_casing",
    "bridge_motorway_link_casing",
    "bridge_service_track_casing",
  ];
  for (const lid of curbLayers) {
    safePaint(lid, "line-color", curbZoomColor);
  }

  // Wide natural road shoulders & highway widths when zoomed close
  safePaint("road_motorway_casing", "line-width", [
    "interpolate",
    ["exponential", 1.25],
    ["zoom"],
    5,
    0.4,
    7,
    1.8,
    13,
    9,
    16,
    22,
    19,
    46,
  ]);
  safePaint("road_trunk_primary_casing", "line-width", [
    "interpolate",
    ["exponential", 1.25],
    ["zoom"],
    5,
    0.4,
    7,
    1.75,
    13,
    8.5,
    16,
    21,
    19,
    42,
  ]);
  safePaint("road_secondary_tertiary_casing", "line-width", [
    "interpolate",
    ["exponential", 1.25],
    ["zoom"],
    8,
    1.5,
    13,
    6.5,
    16,
    17,
    19,
    34,
  ]);
  safePaint("road_minor_casing", "line-width", [
    "interpolate",
    ["exponential", 1.25],
    ["zoom"],
    13,
    4.5,
    16,
    12,
    19,
    24,
  ]);

  // 2. Smooth Asphalt Road Surfaces (zoomed-out readable palette -> zoomed-in charcoal tarmac)
  const motorwayAsphalt = [
    "interpolate",
    ["linear"],
    ["zoom"],
    5,
    "hsl(26,87%,62%)",
    12.2,
    "#ffca80",
    13.3,
    "#2a3444",
    16.5,
    "#1e293b",
  ];
  const trunkPrimaryAsphalt = [
    "interpolate",
    ["linear"],
    ["zoom"],
    12.2,
    "#ffe599",
    13.3,
    "#374151",
    16.5,
    "#283241",
  ];
  const secondaryAsphalt = [
    "interpolate",
    ["linear"],
    ["zoom"],
    12.2,
    "#fef0b8",
    13.3,
    "#475569",
    16.5,
    "#334155",
  ];
  const minorAsphalt = [
    "interpolate",
    ["linear"],
    ["zoom"],
    12.4,
    "#ffffff",
    13.5,
    "#64748b",
    16.5,
    "#4b5563",
  ];

  for (const lid of ["road_motorway", "bridge_motorway"]) {
    safePaint(lid, "line-color", motorwayAsphalt);
    safePaint(lid, "line-width", [
      "interpolate",
      ["exponential", 1.25],
      ["zoom"],
      5,
      0,
      7,
      1,
      13,
      6.5,
      16,
      18,
      19,
      38,
    ]);
  }
  for (const lid of ["road_trunk_primary", "bridge_trunk_primary"]) {
    safePaint(lid, "line-color", trunkPrimaryAsphalt);
    safePaint(lid, "line-width", [
      "interpolate",
      ["exponential", 1.25],
      ["zoom"],
      5,
      0,
      7,
      1,
      13,
      6.0,
      16,
      17,
      19,
      34,
    ]);
  }
  for (const lid of ["road_secondary_tertiary", "bridge_secondary_tertiary", "road_link", "road_motorway_link", "bridge_link", "bridge_motorway_link"]) {
    safePaint(lid, "line-color", secondaryAsphalt);
    safePaint(lid, "line-width", [
      "interpolate",
      ["exponential", 1.25],
      ["zoom"],
      8,
      0.5,
      13,
      4.8,
      16,
      13.5,
      19,
      27,
    ]);
  }
  for (const lid of ["road_minor", "road_service_track", "bridge_street", "bridge_service_track"]) {
    safePaint(lid, "line-color", minorAsphalt);
    safePaint(lid, "line-width", [
      "interpolate",
      ["exponential", 1.25],
      ["zoom"],
      13,
      3.0,
      16,
      9.5,
      19,
      19,
    ]);
  }

  // 3. Vibrant Architectural 3D Buildings (Multi-Tone Sandstone, Terracotta, Coral, Teal & Cobalt Glass)
  safePaint("park", "fill-color", "#bde8ab");
  safePaint("landcover_grass", "fill-color", "#cdeec0");
  safePaint("landcover_wood", "fill-color", "#9fd99b");
  safePaint("water", "fill-color", "#5bb8f5");
  safePaint("building", "fill-color", "#e2d6c8");
  if (map.getLayer("building-3d")) {
    try {
      map.setLayerZoomRange("building-3d", 12.2, 24);
    } catch {
      // Ignore style lock cleanly
    }
  }
  safePaint("building-3d", "fill-extrusion-height", [
    "max",
    ["coalesce", ["get", "render_height"], 12],
    10,
  ]);
  const buildingMod = [
    "%",
    ["abs", ["round", ["+", ["to-number", ["coalesce", ["id"], 3], 3], ["coalesce", ["get", "render_height"], 10]]]],
    8,
  ];
  safePaint("building-3d", "fill-extrusion-color", [
    "case",
    [">=", ["coalesce", ["get", "render_height"], 10], 55],
    "#2563eb",
    [">=", ["coalesce", ["get", "render_height"], 10], 28],
    [
      "match",
      ["%", ["abs", ["round", ["coalesce", ["get", "render_height"], 30]]], 3],
      0,
      "#38bdf8",
      1,
      "#60a5fa",
      "#818cf8",
    ],
    [
      "match",
      buildingMod,
      0,
      "#f59e0b",
      1,
      "#e07a5f",
      2,
      "#f2c17d",
      3,
      "#4ea898",
      4,
      "#cbd5e1",
      5,
      "#e28c6b",
      6,
      "#6ca2d8",
      "#e8cfa0",
    ],
  ]);
  safePaint("building-3d", "fill-extrusion-vertical-gradient", true);
  safePaint("building-3d", "fill-extrusion-opacity", [
    "interpolate",
    ["linear"],
    ["zoom"],
    12.2,
    0,
    13.0,
    0.94,
    16.5,
    0.91,
  ]);

  // Gently blend street fills slightly translucent at aerial HD zoom (>=16.2) so real road markings & curbs shine through
  for (const lid of ["road_motorway", "road_trunk_primary", "road_secondary_tertiary", "road_minor", "road_service_track"]) {
    safePaint(lid, "line-opacity", ["interpolate", ["linear"], ["zoom"], 14.5, 0.96, 16.5, 0.54]);
  }
  setHdAerialMode(map, hdAerialEnabled);

  try {
    map.setLight({
      anchor: "map",
      color: "#fffbeb",
      intensity: 0.72,
      position: [1.45, 220, 52],
    });
    map.setSky({
      "sky-color": "#0ea5e9",
      "sky-horizon-blend": 0.42,
      "horizon-color": "#e0f2fe",
      "horizon-fog-blend": 0.55,
      "fog-color": "#e2e8f0",
      "fog-ground-blend": 0.25,
      "atmosphere-blend": 0.85,
    });
  } catch {
    // ignore if unsupported
  }

  // 4. Crisp Dashed White Highway Lane Markings & Amber Center Median on Street Asphalt
  if (map.getSource("openmaptiles")) {
    const beforeId = map.getLayer("building-3d")
      ? "building-3d"
      : map.getLayer("route-line-casing")
        ? "route-line-casing"
        : undefined;

    if (!map.getLayer("ztransit-lane-dashes")) {
      map.addLayer(
        {
          id: "ztransit-lane-dashes",
          type: "line",
          source: "openmaptiles",
          "source-layer": "transportation",
          minzoom: 13.6,
          filter: [
            "all",
            ["match", ["get", "brunnel"], ["tunnel"], false, true],
            ["match", ["get", "class"], ["motorway", "trunk", "primary", "secondary", "tertiary"], true, false],
          ],
          layout: { "line-cap": "butt", "line-join": "round" },
          paint: {
            "line-color": "#f8fafc",
            "line-dasharray": [3.2, 4.2],
            "line-width": ["interpolate", ["linear"], ["zoom"], 13.6, 0.6, 16, 1.3, 19, 2.2],
            "line-opacity": ["interpolate", ["linear"], ["zoom"], 13.6, 0, 14.8, 0.85],
          },
        },
        beforeId
      );
    }

    if (!map.getLayer("ztransit-highway-median")) {
      map.addLayer(
        {
          id: "ztransit-highway-median",
          type: "line",
          source: "openmaptiles",
          "source-layer": "transportation",
          minzoom: 14.0,
          filter: [
            "all",
            ["match", ["get", "brunnel"], ["tunnel"], false, true],
            ["match", ["get", "class"], ["motorway", "trunk"], true, false],
            ["!=", ["get", "ramp"], 1],
          ],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#fbbf24",
            "line-width": ["interpolate", ["linear"], ["zoom"], 14, 0.6, 16.5, 1.4, 19, 2.4],
            "line-opacity": ["interpolate", ["linear"], ["zoom"], 14, 0, 15.2, 0.78],
          },
        },
        beforeId
      );
    }
  }
}
