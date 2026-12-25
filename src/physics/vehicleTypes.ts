import type * as THREE from 'three/webgpu';

export const FIXED_DT = 1 / 60;

export type PhysicsEngineMode = 'WASM' | 'JS-SAFE';

export interface VehicleTelemetry {
  speedMs: number;
  speedKmh: number;
  signedForwardMs: number;
  lateralSlipMs: number;
  drifting: boolean;
  rpmRatio: number;
  gear: string;
  braking: number;
  throttle: number;
  impactIntensity: number;
  hitstopTriggered: boolean;
  position: THREE.Vector3;
  forward: THREE.Vector3;
  quaternion: THREE.Quaternion;
  yawRad: number;
}

export const WHEEL_SPECS = [
  // Index 0: FL (+X left, +Z front in +Z-forward chassis frame)
  { key: 'fl' as const, x: 0.87, y: 0.25, z: 1.31, radius: 0.335, isFront: true },
  // Index 1: FR (-X right, +Z front)
  { key: 'fr' as const, x: -0.87, y: 0.25, z: 1.31, radius: 0.335, isFront: true },
  // Index 2: RL (+X left, -Z rear)
  { key: 'rl' as const, x: 0.89, y: 0.25, z: -1.31, radius: 0.345, isFront: false },
  // Index 3: RR (-X right, -Z rear)
  { key: 'rr' as const, x: -0.89, y: 0.25, z: -1.31, radius: 0.345, isFront: false },
] as const;
