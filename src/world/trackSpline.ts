import * as THREE from 'three';
import type { CenterlinePoint, LayoutConfig } from '../core/layoutTypes';

export type ZoneId =
  | 'zone1_tunnel'
  | 'zone2_central'
  | 'zone3_causeway_bay'
  | 'zone4_harbour_waterfront';

export interface SplineSample {
  index: number;
  point: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  forwardH: THREE.Vector3;
  rightH: THREE.Vector3;
  arcLength: number;
  zone: ZoneId;
  controlIndexFloat: number;
}

export interface TrackProjection {
  sampleIndex: number;
  arcLength: number;
  progress: number;
  zone: ZoneId;
  zoneLabel: string;
  inTunnel: boolean;
  roadY: number;
  lateralOffset: number;
  tangentX: number;
  tangentZ: number;
  nearestX: number;
  nearestZ: number;
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);

function mapZoneId(rawZone: string): ZoneId {
  if (rawZone.startsWith('zone1')) return 'zone1_tunnel';
  if (rawZone.startsWith('zone2')) return 'zone2_central';
  if (rawZone.startsWith('zone3')) return 'zone3_causeway_bay';
  return 'zone4_harbour_waterfront';
}

export function getZoneLabel(zone: ZoneId): string {
  switch (zone) {
    case 'zone1_tunnel':
      return 'ZONE 1 · WESTERN HARBOUR TUNNEL 西隧';
    case 'zone2_central':
      return 'ZONE 2 · CENTRAL STONEWALL & CONNAUGHT RD 中環';
    case 'zone3_causeway_bay':
      return 'ZONE 3 · CAUSEWAY BAY HYSAN NEON S-BEND 銅鑼灣';
    case 'zone4_harbour_waterfront':
      return 'ZONE 4 · VICTORIA HARBOUR WATERFRONT 維港海濱';
  }
}

/**
 * Exact Three.js-space mirror of scripts/blender_prep_assets.py uniform Catmull-Rom closed spline
 * (samples_per_seg = 12) so decals, physics colliders, InstancedMesh props, and minimap align
 * to the millimeter with public/assets/models/track.glb.
 */
export class TrackSpline {
  readonly samplesPerSeg = 12;
  readonly samples: SplineSample[] = [];
  readonly totalLength: number;
  readonly controlCount: number;
  readonly halfWidth: number;
  readonly roadWidth: number;
  readonly tunnelStartIdx: number;
  readonly tunnelEndIdx: number;

  constructor(layout: LayoutConfig) {
    const raw: CenterlinePoint[] = layout.track.centerline_points;
    this.controlCount = raw.length;
    this.halfWidth = layout.track.half_width_m;
    this.roadWidth = layout.track.road_width_m;

    const controlVecs = raw.map((p) => new THREE.Vector3(p.x, p.y, p.z));
    const nCtrl = controlVecs.length;
    const pts: THREE.Vector3[] = [];
    const ctrlFloats: number[] = [];
    const zones: ZoneId[] = [];

    for (let i = 0; i < nCtrl; i++) {
      const p0 = controlVecs[(i - 1 + nCtrl) % nCtrl];
      const p1 = controlVecs[i];
      const p2 = controlVecs[(i + 1) % nCtrl];
      const p3 = controlVecs[(i + 2) % nCtrl];
      const zId = mapZoneId(raw[i].zone);
      for (let s = 0; s < this.samplesPerSeg; s++) {
        const t = s / this.samplesPerSeg;
        const t2 = t * t;
        const t3 = t2 * t;
        const x =
          0.5 *
          (2 * p1.x +
            (-p0.x + p2.x) * t +
            (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
            (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
        const y =
          0.5 *
          (2 * p1.y +
            (-p0.y + p2.y) * t +
            (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
            (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);
        const z =
          0.5 *
          (2 * p1.z +
            (-p0.z + p2.z) * t +
            (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 +
            (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3);
        pts.push(new THREE.Vector3(x, y, z));
        ctrlFloats.push(i + t);
        zones.push(zId);
      }
    }

    const total = pts.length;
    let runningArc = 0;
    for (let i = 0; i < total; i++) {
      const prev = pts[(i - 1 + total) % total];
      const next = pts[(i + 1) % total];
      if (i > 0) {
        runningArc += pts[i].distanceTo(pts[i - 1]);
      }
      const tangent = next.clone().sub(prev).normalize();
      const right = new THREE.Vector3().crossVectors(tangent, WORLD_UP).normalize();
      const forwardH = new THREE.Vector3(tangent.x, 0, tangent.z);
      if (forwardH.lengthSq() < 1e-6) {
        forwardH.set(0, 0, 1);
      } else {
        forwardH.normalize();
      }
      const rightH = new THREE.Vector3().crossVectors(forwardH, WORLD_UP).normalize();

      this.samples.push({
        index: i,
        point: pts[i],
        tangent,
        right,
        forwardH,
        rightH,
        arcLength: runningArc,
        zone: zones[i],
        controlIndexFloat: ctrlFloats[i],
      });
    }

    this.totalLength = runningArc + pts[0].distanceTo(pts[total - 1]);
    const tun = layout.zones.zone1_tunnel.tunnel_shell;
    this.tunnelStartIdx = tun.start_point_index * this.samplesPerSeg;
    this.tunnelEndIdx = Math.round((tun.end_point_index + tun.end_extra_fraction) * this.samplesPerSeg);
  }

  sampleIndexFromControl(pointIndex: number, tFraction = 0): number {
    const total = this.samples.length;
    return ((Math.round((pointIndex + tFraction) * this.samplesPerSeg) % total) + total) % total;
  }

  getSample(index: number): SplineSample {
    const total = this.samples.length;
    return this.samples[((index % total) + total) % total];
  }

  /**
   * Computes a world position & basis matching Blender's add_frame_box:
   * localOffset = (rightX, forwardY, upZ) in Three.js world coordinates.
   */
  composeFrameMatrix(
    sample: SplineSample,
    localRight: number,
    localForward: number,
    localUp: number,
    outMatrix: THREE.Matrix4,
    outPos?: THREE.Vector3
  ): THREE.Matrix4 {
    const rx = sample.rightH.x;
    const rz = sample.rightH.z;
    const fx = sample.forwardH.x;
    const fz = sample.forwardH.z;

    const px = sample.point.x + rx * localRight + fx * localForward;
    const py = sample.point.y + localUp;
    const pz = sample.point.z + rz * localRight + fz * localForward;

    if (outPos) {
      outPos.set(px, py, pz);
    }

    // Basis columns: X = rightH, Y = worldUp, Z = -forwardH (so +Z faces oncoming traffic!)
    outMatrix.set(
      rx, 0, -fx, px,
      0,  1,  0,  py,
      rz, 0, -fz, pz,
      0,  0,  0,  1
    );
    return outMatrix;
  }

  /**
   * Zero-allocation projection of a world (x, z) point onto the 1.5km centerline.
   */
  project(x: number, z: number, out: TrackProjection): TrackProjection {
    let bestIdx = 0;
    let bestDistSq = Infinity;
    const arr = this.samples;
    const len = arr.length;

    for (let i = 0; i < len; i++) {
      const p = arr[i].point;
      const dx = x - p.x;
      const dz = z - p.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }

    const s = arr[bestIdx];
    const dx = x - s.point.x;
    const dz = z - s.point.z;
    const lateral = dx * s.rightH.x + dz * s.rightH.z;

    out.sampleIndex = bestIdx;
    out.arcLength = s.arcLength;
    out.progress = s.arcLength / this.totalLength;
    out.zone = s.zone;
    out.zoneLabel = getZoneLabel(s.zone);
    out.inTunnel = bestIdx >= this.tunnelStartIdx && bestIdx <= this.tunnelEndIdx;
    out.roadY = s.point.y;
    out.lateralOffset = lateral;
    out.tangentX = s.forwardH.x;
    out.tangentZ = s.forwardH.z;
    out.nearestX = s.point.x;
    out.nearestZ = s.point.z;
    return out;
  }
}
