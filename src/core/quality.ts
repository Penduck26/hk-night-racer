import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import { resolveAssetUrl } from '../world/assets';

export type QualityMode = 'auto' | 'high' | 'med' | 'low';
export type ResolvedQualityTier = 'high' | 'med' | 'low';

export interface QualityPreset {
  tier: ResolvedQualityTier;
  label: string;
  maxPixelRatio: number;
  shadowMapSize: number;
  enableGtao: boolean;
  enablePom: boolean;
  rainDensityScale: number; // 1.0 high, 0.75 med, 0.5 low
  enableGroundSplashes: boolean;
  bloomStrengthScale: number;
}

export interface TuningParams {
  exposure: number;
  uWetness: number;
  bloomThreshold: number;
  bloomStrength: number;
  suspensionStiffness: number;
  frontFrictionSlip: number;
  rearFrictionSlip: number;
  cameraDistance: number;
}

export const DEFAULT_TUNING: TuningParams = {
  exposure: 1.05,
  uWetness: 0.82,
  bloomThreshold: 1.2,
  bloomStrength: 0.28,
  suspensionStiffness: 38.0,
  frontFrictionSlip: 2.4,
  rearFrictionSlip: 1.85,
  cameraDistance: 4.65,
};

/**
 * Shared LookDev & VFX TSL uniforms (updated zero-allocation in main loop).
 * Every shader reads from these singletons to guarantee determinism & zero GC.
 */
export const uWetness = uniform(DEFAULT_TUNING.uWetness);
export const uPomEnabled = uniform(1.0);
export const uCarPos = uniform(new THREE.Vector3());
export const uCarForward = uniform(new THREE.Vector3(0, 0, 1));
export const uCarBraking = uniform(0.0);
export const uRainMask = uniform(1.0); // 1.0 outdoors, 0.0 inside Zone 1 West Tunnel

export function isMobileOrTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse =
    typeof window.matchMedia === 'function' &&
    (window.matchMedia('(pointer: coarse)').matches ||
      window.matchMedia('(hover: none) and (pointer: coarse)').matches);
  const touchCapable = 'ontouchstart' in window || (navigator.maxTouchPoints ?? 0) > 0;
  const minDim = Math.min(window.innerWidth, window.innerHeight);
  const maxDim = Math.max(window.innerWidth, window.innerHeight);
  const smallViewport = minDim <= 520 || maxDim <= 920;
  return coarse || touchCapable || smallViewport;
}

export function resolveQualityPreset(
  mode: QualityMode,
  backendName: 'WebGPU' | 'WebGL2'
): QualityPreset {
  let tier: ResolvedQualityTier;
  if (mode === 'auto') {
    const mobile = isMobileOrTouchDevice();
    if (mobile || backendName === 'WebGL2') {
      tier = mobile ? 'low' : 'med';
    } else {
      tier = 'high';
    }
  } else {
    tier = mode;
  }

  // WebGL2 safely disables heavy MRT GTAO + POM to avoid VRAM spikes / driver stalls
  const allowGtao = tier === 'high' && backendName === 'WebGPU';
  const allowPom = tier === 'high';

  if (tier === 'high') {
    return {
      tier: 'high',
      label: 'HIGH',
      maxPixelRatio: 1.6,
      shadowMapSize: backendName === 'WebGPU' ? 2048 : 1024,
      enableGtao: allowGtao,
      enablePom: allowPom,
      rainDensityScale: 1.0,
      enableGroundSplashes: true,
      bloomStrengthScale: 1.0,
    };
  }

  if (tier === 'med') {
    return {
      tier: 'med',
      label: 'MED',
      maxPixelRatio: 1.4,
      shadowMapSize: 1024,
      enableGtao: false,
      enablePom: false,
      rainDensityScale: 0.75,
      enableGroundSplashes: true,
      bloomStrengthScale: 0.94,
    };
  }

  // Mobile / Low safe configuration (AGENTS & Milestone B spec: DPR <= 1.25, shadow 1024, half rain, <= 100 DC)
  return {
    tier: 'low',
    label: 'LOW',
    maxPixelRatio: 1.25,
    shadowMapSize: 1024,
    enableGtao: false,
    enablePom: false,
    rainDensityScale: 0.5,
    enableGroundSplashes: false,
    bloomStrengthScale: 0.88,
  };
}

export async function loadTuningJson(): Promise<TuningParams> {
  const out: TuningParams = { ...DEFAULT_TUNING };
  try {
    const url = resolveAssetUrl('data/tuning.json');
    const res = await fetch(url);
    if (!res.ok) return out;
    const raw = (await res.json()) as Partial<TuningParams>;
    const pick = (key: keyof TuningParams, min: number, max: number) => {
      const val = raw[key];
      if (typeof val === 'number' && Number.isFinite(val)) {
        out[key] = Math.min(max, Math.max(min, val));
      }
    };
    pick('exposure', 0.5, 2.2);
    pick('uWetness', 0.0, 1.0);
    pick('bloomThreshold', 1.15, 3.0);
    pick('bloomStrength', 0.0, 0.8);
    pick('suspensionStiffness', 18.0, 70.0);
    pick('frontFrictionSlip', 1.0, 4.0);
    pick('rearFrictionSlip', 0.7, 3.5);
    pick('cameraDistance', 3.0, 7.5);
  } catch {
    // Graceful fallback to defaults when tuning.json is absent
  }
  return out;
}
