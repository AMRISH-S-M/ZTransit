import * as maplibregl from "maplibre-gl";
import * as THREE from "three";
import type { LiveVehicle } from "../api/client";

const MAX_3D_BUSES = 280;
export const BUS_3D_MIN_ZOOM = 12.6;

interface MotionRecord {
  key: string;
  vehicle: LiveVehicle;
  prevLon: number;
  prevLat: number;
  baseLon: number;
  baseLat: number;
  currLon: number;
  currLat: number;
  bearingDeg: number;
  targetBearingDeg: number;
  speedMps: number;
  receivedAtMs: number;
  fixUpdatedAtMs: number;
}

function keyOf(v: LiveVehicle): string {
  return `${v.feed_id}:${v.vehicle_id}`;
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = 6371000;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = ((lat2 - lat1) * Math.PI) / 180;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(a)));
}

function calcBearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function lerpAngleDeg(current: number, target: number, factor: number): number {
  const diff = ((target - current + 540) % 360) - 180;
  return (current + diff * factor + 360) % 360;
}

function getVisualScale(zoom: number): number {
  if (zoom < BUS_3D_MIN_ZOOM) return 0;
  if (zoom < 13.1) {
    const t = (zoom - BUS_3D_MIN_ZOOM) / (13.1 - BUS_3D_MIN_ZOOM);
    return t * 4.2;
  }
  // Smoothly converges to true 1:1 12m real-world coach size by zoom 18.5+
  const t = Math.min(1, Math.max(0, (zoom - 13.1) / (18.5 - 13.1)));
  return 4.2 * (1 - t) + 1.0 * t;
}

function createSoftShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createRadialGradient(64, 64, 14, 64, 64, 62);
    grad.addColorStop(0, "rgba(10, 15, 30, 0.55)");
    grad.addColorStop(0.55, "rgba(10, 15, 30, 0.28)");
    grad.addColorStop(1, "rgba(10, 15, 30, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Create sculpted aerodynamic coach profile geometry in 1-unit = 1-meter space
 * (centered at X=0 width, Y=0 ground, Z=+forward).
 */
function createSculptedCoachBodyGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  // Trace bus side profile (x_s = Z forward -5.85..+5.95, y_s = Y altitude 0.44..2.92)
  shape.moveTo(-5.85, 0.48);
  shape.lineTo(-5.85, 2.75);
  shape.quadraticCurveTo(-5.85, 2.94, -5.58, 2.94);
  // Roofline leading toward sloped panoramic windshield nose
  shape.lineTo(5.25, 2.94);
  shape.quadraticCurveTo(5.65, 2.94, 5.78, 2.65);
  shape.lineTo(5.96, 1.56);
  shape.quadraticCurveTo(6.02, 1.38, 6.02, 0.58);
  shape.quadraticCurveTo(6.02, 0.46, 5.84, 0.46);
  shape.lineTo(-5.7, 0.46);
  shape.quadraticCurveTo(-5.85, 0.46, -5.85, 0.48);

  const depth = 2.34;
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.13,
    bevelSize: 0.11,
    bevelSegments: 4,
    curveSegments: 8,
  });
  geo.translate(0, 0, -depth / 2);
  // Map extruded profile cleanly so X = left/right (-1.3..+1.3), Y = Up (0.35..3.05), Z = Forward (+6)
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

function createSculptedRoofCrownGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-5.65, 2.88);
  shape.lineTo(-5.55, 3.16);
  shape.quadraticCurveTo(-5.3, 3.24, -4.8, 3.24);
  shape.lineTo(4.85, 3.24);
  shape.quadraticCurveTo(5.38, 3.24, 5.58, 3.04);
  shape.lineTo(5.66, 2.88);
  shape.closePath();

  const depth = 2.18;
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.12,
    bevelSize: 0.08,
    bevelSegments: 3,
    curveSegments: 6,
  });
  geo.translate(0, 0, -depth / 2);
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

const _mTrans = new THREE.Matrix4();
const _mScale = new THREE.Matrix4();
const _mRotZ = new THREE.Matrix4();
const _mRotX = new THREE.Matrix4().makeRotationX(Math.PI / 2);
const _mPart = new THREE.Matrix4();
const _mBusBase = new THREE.Matrix4();
const _mCombined = new THREE.Matrix4();
const _mWorldMat = new THREE.Matrix4();
const _mWorldTrans = new THREE.Matrix4();
const _mWorldScale = new THREE.Matrix4();

function computeBusBaseMatrix(
  posEastMeters: number,
  posNorthMeters: number,
  scaleBus: number,
  bearingRad: number
): THREE.Matrix4 {
  _mTrans.makeTranslation(posEastMeters, posNorthMeters, 0);
  _mRotZ.makeRotationZ(Math.PI - bearingRad);
  _mScale.makeScale(scaleBus, scaleBus, scaleBus);
  return _mBusBase.copy(_mTrans).multiply(_mRotZ).multiply(_mRotX).multiply(_mScale);
}

function setPart(
  mesh: THREE.InstancedMesh,
  idx: number,
  busBase: THREE.Matrix4,
  lx = 0,
  ly = 0,
  lz = 0
) {
  if (lx === 0 && ly === 0 && lz === 0) {
    mesh.setMatrixAt(idx, busBase);
    return;
  }
  _mPart.makeTranslation(lx, ly, lz);
  _mCombined.copy(busBase).multiply(_mPart);
  mesh.setMatrixAt(idx, _mCombined);
}

export class Bus3DLayer implements maplibregl.CustomLayerInterface {
  id = "live-buses-3d";
  type = "custom" as const;
  renderingMode = "3d" as const;

  private map: maplibregl.Map | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.Camera();

  private motionMap = new Map<string, MotionRecord>();
  private trackedKey: string | null = null;

  // Sculpted high-detail instanced bus meshes (RTC 1 unit = 1 meter -> zero pixel breakup at any zoom)
  private shadowMesh!: THREE.InstancedMesh;
  private bodyMesh!: THREE.InstancedMesh;
  private stripeMesh!: THREE.InstancedMesh;
  private roofMesh!: THREE.InstancedMesh;
  private windshieldMesh!: THREE.InstancedMesh;
  private sideWindowMesh!: THREE.InstancedMesh;
  private acMesh!: THREE.InstancedMesh;
  private tireMesh!: THREE.InstancedMesh;
  private rimMesh!: THREE.InstancedMesh;
  private mirrorMesh!: THREE.InstancedMesh;
  private bumperMesh!: THREE.InstancedMesh;
  private grilleMesh!: THREE.InstancedMesh;
  private headlightMesh!: THREE.InstancedMesh;
  private ledMesh!: THREE.InstancedMesh;
  private taillightMesh!: THREE.InstancedMesh;
  private trackedRingMesh!: THREE.Mesh;

  private colorHelper = new THREE.Color();
  private lastTickMs = performance.now();

  constructor() {
    // Rich three-point outdoor daylight illumination
    const hemi = new THREE.HemisphereLight(0xffffff, 0x334155, 1.9);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfffbeb, 1.6);
    sun.position.set(0.45, 0.55, 1.45);
    this.scene.add(sun);

    const rim = new THREE.DirectionalLight(0xdbeafe, 0.8);
    rim.position.set(-0.7, -0.5, 0.85);
    this.scene.add(rim);

    const makeInstanced = (geo: THREE.BufferGeometry, mat: THREE.Material, capacity = MAX_3D_BUSES) => {
      const m = new THREE.InstancedMesh(geo, mat, capacity);
      m.frustumCulled = false;
      m.count = 0;
      this.scene.add(m);
      return m;
    };

    // 1. Soft Gaussian Road Shadow (no blocky black box!)
    const shadowGeo = new THREE.PlaneGeometry(4.1, 14.4);
    shadowGeo.rotateX(-Math.PI / 2);
    this.shadowMesh = makeInstanced(
      shadowGeo,
      new THREE.MeshBasicMaterial({
        map: createSoftShadowTexture(),
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );

    // 2. Sculpted Rounded Coach Livery Body
    this.bodyMesh = makeInstanced(
      createSculptedCoachBodyGeometry(),
      new THREE.MeshPhongMaterial({ color: 0xffffff, specular: 0xf1f5f9, shininess: 48, side: THREE.DoubleSide })
    );

    // 3. Express Livery Trim Belt along sides & rear
    this.stripeMesh = makeInstanced(
      new THREE.BoxGeometry(2.61, 0.17, 11.4),
      new THREE.MeshLambertMaterial({ color: 0xf8fafc, side: THREE.DoubleSide })
    );

    // 4. Sculpted Curved Passenger Roof Crown
    this.roofMesh = makeInstanced(
      createSculptedRoofCrownGeometry(),
      new THREE.MeshPhongMaterial({ color: 0xffffff, specular: 0xffffff, shininess: 65, side: THREE.DoubleSide })
    );

    // 5. Tilted Panoramic Front Windshield (matches coach nose slope cleanly!)
    const wsGeo = new THREE.BoxGeometry(2.38, 1.15, 0.14);
    wsGeo.rotateX(-0.16);
    this.windshieldMesh = makeInstanced(
      wsGeo,
      new THREE.MeshPhongMaterial({ color: 0x0f172a, specular: 0xe0f2fe, shininess: 140, side: THREE.DoubleSide })
    );

    // 6. Individual Side Window Bays (6 crisp panes per side = 12 windows per bus, leaving clean painted pillars!)
    this.sideWindowMesh = makeInstanced(
      new THREE.BoxGeometry(2.62, 0.92, 1.48),
      new THREE.MeshPhongMaterial({ color: 0x111827, specular: 0xbae6fd, shininess: 130, side: THREE.DoubleSide }),
      MAX_3D_BUSES * 6
    );

    // 7. Dual Rooftop HVAC / AC Units
    this.acMesh = makeInstanced(
      new THREE.BoxGeometry(1.74, 0.3, 3.1),
      new THREE.MeshLambertMaterial({ color: 0xe2e8f0, side: THREE.DoubleSide })
    );

    // 8. 4 Separate High-Segment Rubber Tires + Metallic Alloy Rims
    const tireGeo = new THREE.CylinderGeometry(0.5, 0.5, 0.34, 24);
    tireGeo.rotateZ(Math.PI / 2);
    this.tireMesh = makeInstanced(
      tireGeo,
      new THREE.MeshLambertMaterial({ color: 0x111827, side: THREE.DoubleSide }),
      MAX_3D_BUSES * 4
    );

    const rimGeo = new THREE.CylinderGeometry(0.28, 0.28, 0.37, 18);
    rimGeo.rotateZ(Math.PI / 2);
    this.rimMesh = makeInstanced(
      rimGeo,
      new THREE.MeshPhongMaterial({ color: 0xe2e8f0, specular: 0xffffff, shininess: 100, side: THREE.DoubleSide }),
      MAX_3D_BUSES * 4
    );

    // 9. Protruding Left & Right Side-View Mirrors
    this.mirrorMesh = makeInstanced(
      new THREE.BoxGeometry(0.22, 0.38, 0.16),
      new THREE.MeshLambertMaterial({ color: 0x1e293b, side: THREE.DoubleSide }),
      MAX_3D_BUSES * 2
    );

    // 10. Front & Rear Brushed Chrome Bumpers + Front Radiator Grille
    this.bumperMesh = makeInstanced(
      new THREE.BoxGeometry(2.62, 0.24, 0.2),
      new THREE.MeshPhongMaterial({ color: 0xcbd5e1, specular: 0xffffff, shininess: 85, side: THREE.DoubleSide }),
      MAX_3D_BUSES * 2
    );

    this.grilleMesh = makeInstanced(
      new THREE.BoxGeometry(1.45, 0.42, 0.1),
      new THREE.MeshLambertMaterial({ color: 0x1e293b, side: THREE.DoubleSide })
    );

    // 11. Headlights, Glowing Destination Board & Red Taillights
    this.headlightMesh = makeInstanced(
      new THREE.BoxGeometry(0.42, 0.2, 0.14),
      new THREE.MeshBasicMaterial({ color: 0xfef08a }),
      MAX_3D_BUSES * 2
    );

    this.ledMesh = makeInstanced(
      new THREE.BoxGeometry(1.78, 0.24, 0.14),
      new THREE.MeshBasicMaterial({ color: 0xf59e0b })
    );

    this.taillightMesh = makeInstanced(
      new THREE.BoxGeometry(0.44, 0.22, 0.14),
      new THREE.MeshBasicMaterial({ color: 0xef4444 }),
      MAX_3D_BUSES * 2
    );

    // Highlight ring underneath tracked bus
    const ringGeo = new THREE.RingGeometry(4.5, 5.8, 48);
    this.trackedRingMesh = new THREE.Mesh(
      ringGeo,
      new THREE.MeshBasicMaterial({ color: 0x10b981, side: THREE.DoubleSide, transparent: true, opacity: 0.78 })
    );
    this.trackedRingMesh.frustumCulled = false;
    this.trackedRingMesh.visible = false;
    this.scene.add(this.trackedRingMesh);
  }

  onAdd(map: maplibregl.Map, gl: WebGL2RenderingContext): void {
    this.map = map;
    this.renderer = new THREE.WebGLRenderer({
      canvas: map.getCanvas(),
      context: gl,
      antialias: true,
    });
    this.renderer.autoClear = false;
  }

  onRemove(): void {
    this.renderer?.dispose();
    this.renderer = null;
    this.map = null;
  }

  setTrackedVehicle(vehicle: LiveVehicle | null): void {
    this.trackedKey = vehicle ? keyOf(vehicle) : null;
    this.map?.triggerRepaint();
  }

  setVehicles(vehicles: LiveVehicle[]): void {
    const now = performance.now();
    const seen = new Set<string>();

    for (const v of vehicles) {
      const k = keyOf(v);
      seen.add(k);
      const existing = this.motionMap.get(k);

      if (!existing) {
        this.motionMap.set(k, {
          key: k,
          vehicle: v,
          prevLon: v.lon,
          prevLat: v.lat,
          baseLon: v.lon,
          baseLat: v.lat,
          currLon: v.lon,
          currLat: v.lat,
          bearingDeg: v.bearing ?? 0,
          targetBearingDeg: v.bearing ?? 0,
          speedMps: v.speed && v.speed > 0.3 ? Math.min(18, v.speed) : 0,
          receivedAtMs: now,
          fixUpdatedAtMs: now,
        });
      } else {
        const movedM = haversineMeters(existing.baseLat, existing.baseLon, v.lat, v.lon);
        const dtSec = Math.max(1, (now - existing.fixUpdatedAtMs) / 1000);
        let nextBearing = existing.targetBearingDeg;

        if (v.bearing !== undefined && v.bearing !== null) {
          nextBearing = v.bearing;
        } else if (movedM > 8) {
          nextBearing = calcBearingDeg(existing.baseLat, existing.baseLon, v.lat, v.lon);
        }

        let nextSpeed = existing.speedMps;
        if (v.speed !== undefined && v.speed !== null) {
          nextSpeed = v.speed > 0.35 ? Math.min(18, v.speed) : 0;
        } else if (movedM > 8 && dtSec < 120) {
          nextSpeed = Math.min(15, movedM / dtSec);
        }

        const isNewCoords = movedM > 1.5 || v.gps_timestamp !== existing.vehicle.gps_timestamp;
        existing.vehicle = v;
        if (isNewCoords) {
          existing.prevLon = existing.currLon;
          existing.prevLat = existing.currLat;
          existing.baseLon = v.lon;
          existing.baseLat = v.lat;
          existing.receivedAtMs = now;
          existing.fixUpdatedAtMs = now;
        }
        existing.targetBearingDeg = nextBearing;
        existing.speedMps = nextSpeed;
      }
    }

    for (const k of this.motionMap.keys()) {
      if (!seen.has(k)) {
        this.motionMap.delete(k);
      }
    }

    this.map?.triggerRepaint();
  }

  private stepVehicleMotion(rec: MotionRecord, now: number, dtFrameSec: number): void {
    const elapsedSinceFix = Math.max(0, (now - rec.receivedAtMs) / 1000);
    const blendT = Math.min(1, elapsedSinceFix / 1.35);
    const ease = 1 - Math.pow(1 - blendT, 3);

    rec.bearingDeg = lerpAngleDeg(rec.bearingDeg, rec.targetBearingDeg, Math.min(1, dtFrameSec * 4.5));

    const anchorLon = rec.prevLon + (rec.baseLon - rec.prevLon) * ease;
    const anchorLat = rec.prevLat + (rec.baseLat - rec.prevLat) * ease;

    if (rec.speedMps > 0.45) {
      const cappedSec = Math.min(elapsedSinceFix, 10.0);
      const dampedSec = 6.5 * (1 - Math.exp(-cappedSec / 6.5));
      const advanceM = rec.speedMps * dampedSec * 0.78;
      const rad = (rec.bearingDeg * Math.PI) / 180;
      const cosLat = Math.max(0.2, Math.cos((anchorLat * Math.PI) / 180));
      rec.currLat = anchorLat + (advanceM * Math.cos(rad)) / 111320;
      rec.currLon = anchorLon + (advanceM * Math.sin(rad)) / (111320 * cosLat);
    } else {
      rec.currLon = anchorLon;
      rec.currLat = anchorLat;
    }
  }

  pickVehicleAtPoint(point: { x: number; y: number }, maxDistPx = 26): LiveVehicle | null {
    if (!this.map || this.map.getZoom() < BUS_3D_MIN_ZOOM) return null;
    let best: LiveVehicle | null = null;
    let bestDist = maxDistPx * maxDistPx;
    for (const rec of this.motionMap.values()) {
      const proj = this.map.project([rec.currLon, rec.currLat]);
      const dx = proj.x - point.x;
      const dy = proj.y - point.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDist) {
        bestDist = d2;
        best = rec.vehicle;
      }
    }
    return best;
  }

  render(_gl: WebGL2RenderingContext, options: maplibregl.CustomRenderMethodInput): void {
    if (!this.map || !this.renderer) return;

    const zoom = this.map.getZoom();
    const now = performance.now();
    const dtFrameSec = Math.min(0.1, Math.max(0.001, (now - this.lastTickMs) / 1000));
    this.lastTickMs = now;

    if (zoom < BUS_3D_MIN_ZOOM || this.motionMap.size === 0) {
      this.shadowMesh.count = 0;
      this.bodyMesh.count = 0;
      this.stripeMesh.count = 0;
      this.roofMesh.count = 0;
      this.windshieldMesh.count = 0;
      this.sideWindowMesh.count = 0;
      this.acMesh.count = 0;
      this.tireMesh.count = 0;
      this.rimMesh.count = 0;
      this.mirrorMesh.count = 0;
      this.bumperMesh.count = 0;
      this.grilleMesh.count = 0;
      this.headlightMesh.count = 0;
      this.ledMesh.count = 0;
      this.taillightMesh.count = 0;
      this.trackedRingMesh.visible = false;
      return;
    }

    // Float64 Relative-To-Center (RTC) reference anchor so Float32 vertices NEVER lose precision at zoom 17..20+
    const center = this.map.getCenter();
    const originMerc = maplibregl.MercatorCoordinate.fromLngLat(center, 0);
    const originMeterScale = originMerc.meterInMercatorCoordinateUnits();

    const bounds = this.map.getBounds();
    const padLon = (bounds.getEast() - bounds.getWest()) * 0.25 + 0.015;
    const padLat = (bounds.getNorth() - bounds.getSouth()) * 0.25 + 0.015;
    const minLon = bounds.getWest() - padLon;
    const maxLon = bounds.getEast() + padLon;
    const minLat = bounds.getSouth() - padLat;
    const maxLat = bounds.getNorth() + padLat;

    const visFactor = getVisualScale(zoom);
    let busIdx = 0;
    let anyMoving = false;
    let trackedDrawn = false;

    const winZOffsets = [-4.6, -2.75, -0.9, 0.95, 2.8, 4.55];

    for (const rec of this.motionMap.values()) {
      this.stepVehicleMotion(rec, now, dtFrameSec);
      if (rec.speedMps > 0.45) anyMoving = true;

      if (
        rec.currLon < minLon ||
        rec.currLon > maxLon ||
        rec.currLat < minLat ||
        rec.currLat > maxLat
      ) {
        continue;
      }
      if (busIdx >= MAX_3D_BUSES) continue;

      const merc = maplibregl.MercatorCoordinate.fromLngLat([rec.currLon, rec.currLat], 0);
      // Convert delta to local meters relative to camera center in full JS Float64
      const posEastMeters = (merc.x - originMerc.x) / originMeterScale;
      const posNorthMeters = -(merc.y - originMerc.y) / originMeterScale;
      const bearingRad = (rec.bearingDeg * Math.PI) / 180;

      const base = computeBusBaseMatrix(posEastMeters, posNorthMeters, visFactor, bearingRad);

      // 1. Soft blurred road shadow + Sculpted Coach Body + Express White Trim Belt + Roof + AC
      setPart(this.shadowMesh, busIdx, base, 0, 0.03, 0);
      setPart(this.bodyMesh, busIdx, base, 0, 0, 0);
      this.colorHelper.set(rec.vehicle.state_color || "#2563eb");
      this.bodyMesh.setColorAt(busIdx, this.colorHelper);

      setPart(this.stripeMesh, busIdx, base, 0, 1.46, 0.05);
      setPart(this.roofMesh, busIdx, base, 0, 0, 0);
      setPart(this.acMesh, busIdx, base, 0, 3.4, -0.9);

      // 2. Panoramic Sloped Windshield + Front Grille + Route LED Board
      setPart(this.windshieldMesh, busIdx, base, 0, 2.24, 5.84);
      setPart(this.grilleMesh, busIdx, base, 0, 0.95, 6.07);
      setPart(this.ledMesh, busIdx, base, 0, 2.84, 5.88);

      // 3. 6 Separated Multi-Pane Side Window Bays
      const winBase = busIdx * 6;
      for (let w = 0; w < 6; w++) {
        setPart(this.sideWindowMesh, winBase + w, base, 0, 2.28, winZOffsets[w]);
      }

      // 4. Dual Side Mirrors, Front/Rear Bumpers, Headlights & Taillights (x2 slots per bus)
      const pairBase = busIdx * 2;
      setPart(this.mirrorMesh, pairBase, base, 1.44, 2.34, 5.5);
      setPart(this.mirrorMesh, pairBase + 1, base, -1.44, 2.34, 5.5);

      setPart(this.bumperMesh, pairBase, base, 0, 0.56, 6.08);
      setPart(this.bumperMesh, pairBase + 1, base, 0, 0.56, -5.92);

      setPart(this.headlightMesh, pairBase, base, 0.92, 0.88, 6.09);
      setPart(this.headlightMesh, pairBase + 1, base, -0.92, 0.88, 6.09);

      setPart(this.taillightMesh, pairBase, base, 0.92, 0.98, -5.95);
      setPart(this.taillightMesh, pairBase + 1, base, -0.92, 0.98, -5.95);

      // 5. 4 Rounded Tires + Silver Alloy Rims (x4 slots per bus)
      const wheelBase = busIdx * 4;
      setPart(this.tireMesh, wheelBase, base, 1.15, 0.5, 3.6);
      setPart(this.tireMesh, wheelBase + 1, base, -1.15, 0.5, 3.6);
      setPart(this.tireMesh, wheelBase + 2, base, 1.15, 0.5, -3.55);
      setPart(this.tireMesh, wheelBase + 3, base, -1.15, 0.5, -3.55);

      setPart(this.rimMesh, wheelBase, base, 1.16, 0.5, 3.6);
      setPart(this.rimMesh, wheelBase + 1, base, -1.16, 0.5, 3.6);
      setPart(this.rimMesh, wheelBase + 2, base, 1.16, 0.5, -3.55);
      setPart(this.rimMesh, wheelBase + 3, base, -1.16, 0.5, -3.55);

      // 6. Tracked green ring right under tracked bus in RTC meter coordinates
      if (this.trackedKey === rec.key) {
        this.trackedRingMesh.position.set(posEastMeters, posNorthMeters, 0.1 * visFactor);
        this.trackedRingMesh.scale.set(visFactor * 1.55, visFactor * 1.55, visFactor * 1.55);
        this.trackedRingMesh.visible = true;
        trackedDrawn = true;
      }

      busIdx++;
    }

    if (!trackedDrawn) {
      this.trackedRingMesh.visible = false;
    }

    this.shadowMesh.count = busIdx;
    this.bodyMesh.count = busIdx;
    this.stripeMesh.count = busIdx;
    this.roofMesh.count = busIdx;
    this.windshieldMesh.count = busIdx;
    this.acMesh.count = busIdx;
    this.grilleMesh.count = busIdx;
    this.ledMesh.count = busIdx;

    this.sideWindowMesh.count = busIdx * 6;
    this.mirrorMesh.count = busIdx * 2;
    this.bumperMesh.count = busIdx * 2;
    this.headlightMesh.count = busIdx * 2;
    this.taillightMesh.count = busIdx * 2;
    this.tireMesh.count = busIdx * 4;
    this.rimMesh.count = busIdx * 4;

    this.shadowMesh.instanceMatrix.needsUpdate = true;
    this.bodyMesh.instanceMatrix.needsUpdate = true;
    if (this.bodyMesh.instanceColor) this.bodyMesh.instanceColor.needsUpdate = true;
    this.stripeMesh.instanceMatrix.needsUpdate = true;
    this.roofMesh.instanceMatrix.needsUpdate = true;
    this.windshieldMesh.instanceMatrix.needsUpdate = true;
    this.sideWindowMesh.instanceMatrix.needsUpdate = true;
    this.acMesh.instanceMatrix.needsUpdate = true;
    this.tireMesh.instanceMatrix.needsUpdate = true;
    this.rimMesh.instanceMatrix.needsUpdate = true;
    this.mirrorMesh.instanceMatrix.needsUpdate = true;
    this.bumperMesh.instanceMatrix.needsUpdate = true;
    this.grilleMesh.instanceMatrix.needsUpdate = true;
    this.headlightMesh.instanceMatrix.needsUpdate = true;
    this.ledMesh.instanceMatrix.needsUpdate = true;
    this.taillightMesh.instanceMatrix.needsUpdate = true;

    // Combine MapLibre Float64 mainMatrix with Float64 RTC Origin->Mercator transform
    _mWorldTrans.makeTranslation(originMerc.x, originMerc.y, 0);
    _mWorldScale.makeScale(originMeterScale, -originMeterScale, originMeterScale);
    _mWorldMat.copy(_mWorldTrans).multiply(_mWorldScale);

    this.camera.projectionMatrix.fromArray(options.defaultProjectionData.mainMatrix).multiply(_mWorldMat);
    this.renderer.resetState();
    this.renderer.render(this.scene, this.camera);

    if (anyMoving || zoom >= BUS_3D_MIN_ZOOM) {
      this.map.triggerRepaint();
    }
  }
}
