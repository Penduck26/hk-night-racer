import * as THREE from 'three/webgpu';
import {
  Fn,
  abs,
  attribute,
  cameraPosition,
  clamp,
  cos,
  dot,
  exp,
  float,
  floor,
  fract,
  length,
  max,
  mix,
  normalize,
  positionWorld,
  pow,
  sin,
  smoothstep,
  transformNormalToView,
  uv,
  vec2,
  vec3,
} from 'three/tsl';
import { uElapsed } from '../core/clock';
import { uCarBraking, uCarForward, uCarPos, uWetness } from '../core/quality';
import type { TrackSpline } from '../world/trackSpline';

/**
 * Deterministic 2D hash & value noise in pure TSL (WebGPU + WebGL2 dual-compatible, NaN-safe).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const hash21 = Fn(([p]: [any]) => {
  const h = fract(sin(dot(vec2(p), vec2(127.1, 311.7))).mul(43758.5453123));
  return h;
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const valueNoise2D = Fn(([p]: [any]) => {
  const v = vec2(p);
  const i = floor(v);
  const f = fract(v);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  const a = hash21(i);
  const b = hash21(i.add(vec2(1.0, 0.0)));
  const c = hash21(i.add(vec2(0.0, 1.0)));
  const d = hash21(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

/**
 * Dual-scale FBM for natural Hong Kong rainy-night road puddles (macro tire-rut pools + micro asphalt relief).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fbm2D = Fn(([p]: [any]) => {
  const v = vec2(p);
  const n1 = valueNoise2D(v).mul(0.54);
  const n2 = valueNoise2D(v.mul(2.13).add(vec2(17.3, 9.1))).mul(0.28);
  const n3 = valueNoise2D(v.mul(4.37).add(vec2(5.7, 23.4))).mul(0.18);
  return clamp(n1.add(n2).add(n3), float(0.0), float(1.0));
});

/**
 * Procedural raindrop expanding concentric ripples driven strictly by unified uElapsed.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rainRippleRing = Fn(([wp, timeOffset, freq]: [any, any, any]) => {
  const scaled = vec2(wp).mul(float(freq));
  const cell = floor(scaled);
  const local = fract(scaled).sub(0.5);
  const rnd = hash21(cell);
  const phase = fract(uElapsed.mul(1.15).add(rnd).add(float(timeOffset)));
  const dist = length(local);
  const ringRadius = phase.mul(0.46);
  const ringBand = exp(pow(max(abs(dist.sub(ringRadius)), float(0.0001)), float(2.0)).mul(-240.0));
  const fade = float(1.0).sub(phase);
  const rippleMask = smoothstep(float(0.48), float(0.22), dist);
  return ringBand.mul(fade).mul(fade).mul(rippleMask);
});

/**
 * Builds the 1-draw-call 1.5 km Wet Asphalt TSL Road Ribbon aligned millimeter-exact to TrackSpline.
 * - Dual-scale FBM puddle mask controlled by uWetness & shared uElapsed
 * - Puddles: albedo darkened 0.55x, roughness 0.04-0.10, flattened normals + rain ripples (masked in Zone 1 tunnel)
 * - Dry asphalt: roughness 0.80-0.90 for dramatic matte vs wet mirror contrast
 * - Analytical wet reflections of West Tunnel dual white ceiling LEDs, red/blue HK neon signs & hero red taillights
 */
export function buildWetAsphaltRibbon(scene: THREE.Scene, spline: TrackSpline): THREE.Mesh {
  const samples = spline.samples;
  const n = samples.length;
  const halfW = spline.halfWidth; // 6.5m
  const roadW = spline.roadWidth; // 13.0m

  const positions = new Float32Array((n + 1) * 2 * 3);
  const normals = new Float32Array((n + 1) * 2 * 3);
  const uvs = new Float32Array((n + 1) * 2 * 2);
  // Per-vertex zone/tunnel attribute: x = inTunnel (0..1), y = zoneCode (0=Z1, 1=Z2, 2=Z3, 3=Z4)
  const zoneAttr = new Float32Array((n + 1) * 2 * 2);

  for (let i = 0; i <= n; i++) {
    const idx = i % n;
    const s = samples[idx];
    const vCoord = (i === n ? spline.totalLength : s.arcLength) / roadW;

    // Smooth 4-sample feather at tunnel entrance & exit portals
    const dStart = idx - spline.tunnelStartIdx;
    const dEnd = spline.tunnelEndIdx - idx;
    let inTun = 0.0;
    if (dStart >= 0 && dEnd >= 0) {
      inTun = Math.min(1.0, Math.min(dStart / 4.0, dEnd / 4.0));
    }
    const zoneNum =
      s.zone === 'zone1_tunnel'
        ? 0.0
        : s.zone === 'zone2_central'
          ? 1.0
          : s.zone === 'zone3_causeway_bay'
            ? 2.0
            : 3.0;

    // Slight +0.011m elevation + polygonOffset sits cleanly over track.glb road ribbon without z-fighting
    const yLift = 0.011;

    // Left vertex
    const li = i * 2;
    positions[li * 3] = s.point.x - s.rightH.x * halfW;
    positions[li * 3 + 1] = s.point.y + yLift;
    positions[li * 3 + 2] = s.point.z - s.rightH.z * halfW;
    normals[li * 3] = 0;
    normals[li * 3 + 1] = 1;
    normals[li * 3 + 2] = 0;
    uvs[li * 2] = 0.0;
    uvs[li * 2 + 1] = vCoord;
    zoneAttr[li * 2] = inTun;
    zoneAttr[li * 2 + 1] = zoneNum;

    // Right vertex
    const ri = li + 1;
    positions[ri * 3] = s.point.x + s.rightH.x * halfW;
    positions[ri * 3 + 1] = s.point.y + yLift;
    positions[ri * 3 + 2] = s.point.z + s.rightH.z * halfW;
    normals[ri * 3] = 0;
    normals[ri * 3 + 1] = 1;
    normals[ri * 3 + 2] = 0;
    uvs[ri * 2] = 1.0;
    uvs[ri * 2 + 1] = vCoord;
    zoneAttr[ri * 2] = inTun;
    zoneAttr[ri * 2 + 1] = zoneNum;
  }

  const indices = new Uint32Array(n * 6);
  let ptr = 0;
  for (let i = 0; i < n; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = (i + 1) * 2 + 1;
    const d = (i + 1) * 2;
    // Counter-clockwise upward (+Y) winding
    indices[ptr++] = a;
    indices[ptr++] = d;
    indices[ptr++] = c;
    indices[ptr++] = a;
    indices[ptr++] = c;
    indices[ptr++] = b;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aZoneInfo', new THREE.BufferAttribute(zoneAttr, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));

  // =========================================================================
  // Rainy-Night Wet Asphalt TSL Node Material (MeshPhysicalNodeMaterial)
  // =========================================================================
  const mat = new THREE.MeshPhysicalNodeMaterial({
    metalness: 0.06,
    clearcoat: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    shadowSide: THREE.DoubleSide,
  });

  const roadUv = uv();
  const wp = positionWorld;
  const zoneInfo = attribute<'vec2'>('aZoneInfo', 'vec2');
  const inTunnelMask = clamp(zoneInfo.x, float(0.0), float(1.0));
  const outdoorRain = float(1.0).sub(inTunnelMask);

  // Dual-scale FBM puddle mask (macro 14m pools + micro 3.5m puddles + tire-track wetness bias)
  const macroFbm = fbm2D(wp.xz.mul(0.085));
  const microFbm = fbm2D(wp.xz.mul(0.36).add(vec2(31.4, 14.2)));
  const aggregateGrain = valueNoise2D(wp.xz.mul(6.5));

  // Subtle rainwater pooling near curbs and wheel ruts
  const laneEdgeBias = abs(roadUv.x.sub(0.5)).mul(0.28);
  const combinedFbm = macroFbm.mul(0.68).add(microFbm.mul(0.32)).add(laneEdgeBias);

  // Inside tunnel: damp glossy tracks but slightly less standing rainwater
  const effectiveWetness = clamp(
    uWetness.mul(mix(float(1.0), float(0.72), inTunnelMask)),
    float(0.0),
    float(1.0)
  );
  const puddleThreshold = float(0.95).sub(effectiveWetness.mul(0.56));
  const puddleMask = smoothstep(puddleThreshold.sub(0.11), puddleThreshold.add(0.11), combinedFbm)
    .mul(smoothstep(float(0.05), float(0.25), effectiveWetness));

  // Albedo: dark HK aggregate asphalt (#1d2027), puddles darkened 0.55x
  const dryBase = mix(vec3(0.042, 0.046, 0.055), vec3(0.072, 0.078, 0.092), aggregateGrain);
  // Subtle wheel-rut wear streaks along the 3 lanes
  const tireTrack = sin(roadUv.x.mul(18.8495)).mul(0.5).add(0.5);
  const asphaltAlbedo = dryBase.mul(mix(float(0.88), float(1.06), tireTrack));
  const wetAlbedo = mix(asphaltAlbedo, asphaltAlbedo.mul(0.55), puddleMask);

  // Roughness: strong contrast — dry asphalt 0.80–0.90 vs puddle mirror 0.04–0.10!
  const dryRough = mix(float(0.80), float(0.90), aggregateGrain);
  const puddleRough = mix(float(0.04), float(0.10), microFbm);
  const finalRough = clamp(mix(dryRough, puddleRough, puddleMask), float(0.04), float(0.92));

  // Clearcoat wet film in puddles for crisp grazing reflections
  const wetClearcoat = clamp(puddleMask.mul(0.92), float(0.0), float(1.0));
  const wetClearcoatRough = mix(float(0.35), float(0.05), puddleMask);

  // Fine raindrop ripples in outdoor puddles (uElapsed-driven, zero ripples inside Zone 1 tunnel)
  const ripA = rainRippleRing(wp.xz, float(0.0), float(1.35));
  const ripB = rainRippleRing(wp.xz.add(vec2(3.7, 7.1)), float(0.47), float(1.85));
  const rippleHeight = ripA.add(ripB).mul(puddleMask).mul(outdoorRain);

  // Micro-normal perturbation: dry asphalt has grainy roughness; puddles flatten + carry fine rain ripples
  const dryBumpX = valueNoise2D(wp.xz.mul(11.0).add(vec2(1.0, 0.0))).sub(0.5).mul(0.14);
  const dryBumpZ = valueNoise2D(wp.xz.mul(11.0).add(vec2(0.0, 1.0))).sub(0.5).mul(0.14);
  const ripGradX = sin(wp.x.mul(18.0).add(uElapsed.mul(6.0))).mul(rippleHeight).mul(0.18);
  const ripGradZ = cos(wp.z.mul(18.0).sub(uElapsed.mul(6.0))).mul(rippleHeight).mul(0.18);

  const pertX = mix(dryBumpX, ripGradX, puddleMask);
  const pertZ = mix(dryBumpZ, ripGradZ, puddleMask);
  const safeNormal = normalize(vec3(pertX, float(1.0), pertZ));

  // =========================================================================
  // Grazing Rainy-Night Reflections (West Tunnel Dual LEDs + HK Neons + Hero Taillights)
  // =========================================================================
  const viewVec = cameraPosition.sub(wp);
  const viewDist = max(length(viewVec), float(0.0001));
  const viewDir = viewVec.div(viewDist);
  const ndotv = clamp(dot(safeNormal, viewDir), float(0.0001), float(1.0));
  const fresnel = pow(max(float(1.0).sub(ndotv), float(0.0001)), float(3.4));
  const reflStrength = puddleMask.mul(mix(float(0.38), float(1.0), fresnel));

  // 1) Zone 1 West Tunnel: dual parallel white ceiling LED strips reflecting down wet lanes
  const ledRowLeft = exp(pow(max(abs(roadUv.x.sub(0.30).add(pertX.mul(0.25))), float(0.0001)), float(2.0)).mul(-110.0));
  const ledRowRight = exp(pow(max(abs(roadUv.x.sub(0.70).add(pertX.mul(0.25))), float(0.0001)), float(2.0)).mul(-110.0));
  const tunnelLedStreak = ledRowLeft.add(ledRowRight)
    .mul(inTunnelMask)
    .mul(mix(float(0.22), float(1.0), puddleMask))
    .mul(mix(float(0.45), float(1.0), fresnel));
  const tunnelReflection = vec3(0.84, 0.92, 1.0).mul(tunnelLedStreak).mul(0.85);

  // 2) Outdoor HK Urban Neon & Sodium Streetlamp Streaks (Zone 2 Central / Zone 3 CWB / Zone 4 Harbour)
  const isZone2 = smoothstep(float(0.5), float(1.0), zoneInfo.y).mul(smoothstep(float(1.5), float(1.0), zoneInfo.y));
  const isZone3 = smoothstep(float(1.5), float(2.0), zoneInfo.y).mul(smoothstep(float(2.5), float(2.0), zoneInfo.y));
  const isZone4 = smoothstep(float(2.5), float(3.0), zoneInfo.y);

  // Repeating rhythmic sodium lamp & neon reflection columns along road longitude
  const streakWaveA = pow(max(sin(roadUv.y.mul(2.8).add(pertZ.mul(3.5))).mul(0.5).add(0.5), float(0.0001)), float(3.0));
  const streakWaveB = pow(max(cos(roadUv.y.mul(4.6).sub(pertX.mul(4.0))).mul(0.5).add(0.5), float(0.0001)), float(3.5));
  const leftEdgeBand = smoothstep(float(0.55), float(0.06), roadUv.x);
  const rightEdgeBand = smoothstep(float(0.45), float(0.94), roadUv.x);

  // Warm sodium streetlamps across all outdoor zones
  const amberRefl = vec3(1.0, 0.56, 0.16).mul(streakWaveA).mul(0.32).mul(outdoorRain);
  // Zone 2 Central: cyan architectural LEDs + warm amber
  const z2CyanRefl = vec3(0.12, 0.72, 1.0).mul(streakWaveB).mul(leftEdgeBand.add(rightEdgeBand.mul(0.5))).mul(isZone2).mul(0.36);
  // Zone 3 Causeway Bay: vibrant electric blue Hysan + crimson/magenta HK vertical neons
  const z3BlueRefl = vec3(0.10, 0.48, 1.0).mul(streakWaveA).mul(leftEdgeBand).mul(isZone3).mul(0.58);
  const z3RedRefl = vec3(1.0, 0.14, 0.28).mul(streakWaveB).mul(rightEdgeBand.add(leftEdgeBand.mul(0.4))).mul(isZone3).mul(0.52);
  // Zone 4 Victoria Harbour: emerald/cobalt harbour shimmer along open north waterfront
  const z4HarbourRefl = vec3(0.14, 0.85, 0.72).mul(streakWaveB).mul(leftEdgeBand).mul(isZone4).mul(0.34);

  // Zone 1 outdoor approach: blue gantry + warm sodium reflection
  const z1Outdoor = float(1.0).sub(isZone2).sub(isZone3).sub(isZone4).mul(outdoorRain);
  const z1BlueRefl = vec3(0.14, 0.45, 0.96).mul(streakWaveB).mul(z1Outdoor).mul(0.30);

  const cityNeonReflection = amberRefl
    .add(z2CyanRefl)
    .add(z3BlueRefl)
    .add(z3RedRefl)
    .add(z4HarbourRefl)
    .add(z1BlueRefl)
    .mul(reflStrength);

  // 3) Hero Supercar Red LED Taillight Reflection Streak directly behind rear bumper (refs/06 & refs/07)
  const toFrag = wp.sub(uCarPos);
  const fwdXZ = normalize(vec2(uCarForward.x, uCarForward.z).add(vec2(0.00001, 0.0)));
  const rgtXZ = vec2(fwdXZ.y.negate(), fwdXZ.x);
  const alongCar = dot(toFrag.xz, fwdXZ); // negative = behind car
  const acrossCar = dot(toFrag.xz, rgtXZ);

  // Rear taillight bar sits ~2.25m behind car center, twin blades at ±0.65m stretching ~12m behind on wet asphalt
  const behindDist = max(float(-1.4).sub(alongCar), float(0.0));
  const behindMask = smoothstep(float(-1.2), float(-2.3), alongCar).mul(exp(behindDist.mul(-0.26)));
  const leftBlade = exp(pow(max(abs(acrossCar.add(0.62).add(pertX.mul(0.6))), float(0.0001)), float(2.0)).mul(-4.2));
  const rightBlade = exp(pow(max(abs(acrossCar.sub(0.62).add(pertX.mul(0.6))), float(0.0001)), float(2.0)).mul(-4.2));
  const centerBar = exp(pow(max(abs(acrossCar), float(0.0001)), float(2.0)).mul(-1.6)).mul(0.55);
  const tailPattern = leftBlade.add(rightBlade).add(centerBar);
  const tailIntensity = float(0.75).add(uCarBraking.mul(0.85));
  const tailWetBoost = mix(float(0.32), float(1.15), puddleMask);
  const taillightReflection = vec3(1.0, 0.06, 0.10).mul(behindMask).mul(tailPattern).mul(tailIntensity).mul(tailWetBoost);

  // 4) Hero Headlight Cool-White Forward Wet Pool (+2m..+24m ahead of nose)
  const aheadDist = max(alongCar.sub(1.8), float(0.0));
  const aheadMask = smoothstep(float(1.6), float(3.4), alongCar).mul(exp(aheadDist.mul(-0.085)));
  const beamWidth = exp(pow(max(abs(acrossCar), float(0.0001)), float(2.0)).mul(-0.14));
  const headlightWetPool = vec3(0.72, 0.84, 1.0)
    .mul(aheadMask)
    .mul(beamWidth)
    .mul(mix(float(0.14), float(0.38), puddleMask));

  // Subtle bright highlight on outdoor raindrop ripple crests
  const rippleGlint = vec3(0.65, 0.78, 0.96).mul(rippleHeight).mul(0.45);

  const totalEmissive = clamp(
    tunnelReflection
      .add(cityNeonReflection)
      .add(taillightReflection)
      .add(headlightWetPool)
      .add(rippleGlint),
    vec3(0.0),
    vec3(4.5)
  );

  mat.colorNode = clamp(wetAlbedo, vec3(0.0), vec3(1.0));
  mat.roughnessNode = finalRough;
  mat.clearcoatNode = wetClearcoat;
  mat.clearcoatRoughnessNode = wetClearcoatRough;
  mat.normalNode = transformNormalToView(safeNormal).normalize();
  mat.emissiveNode = totalEmissive;

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'lookdev_wet_asphalt_ribbon';
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  scene.add(mesh);
  return mesh;
}
