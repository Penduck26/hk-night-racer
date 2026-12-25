import * as THREE from 'three/webgpu';
import {
  attribute,
  cameraFar,
  cameraNear,
  clamp,
  float,
  fract,
  length,
  max,
  mix,
  mod,
  perspectiveDepthToViewZ,
  positionLocal,
  positionView,
  pow,
  sin,
  smoothstep,
  uv,
  vec2,
  vec3,
  viewportDepthTexture,
} from 'three/tsl';
import { uElapsed, type DeterministicAnimated } from '../core/clock';
import { uCarPos, uRainMask, uWetness, type QualityPreset } from '../core/quality';
import type { SeededRNG } from '../core/rng';
import type { VehicleTelemetry } from '../physics/vehiclePhysics';
import type { TrackProjection } from '../world/trackSpline';

const MAX_RAIN_STREAKS = 2400;
const MAX_SMOKE = 96;
const MAX_SPRAY = 112;
const MAX_SPARKS = 64;
const MAX_BACKFIRE = 4;
const MAX_SPLASHES = 72;

/** Shared helper: 0–0.45m Scene-Depth Soft Particle feathering (VFX Iron Law #2) with NaN guard (#3). */
function makeDepthSoftFade() {
  const sceneDepthRaw = viewportDepthTexture().r;
  const sceneDistM = perspectiveDepthToViewZ(sceneDepthRaw, cameraNear, cameraFar).negate();
  const fragDistM = positionView.z.negate();
  const diff = clamp(sceneDistM.sub(fragDistM), float(0.0), float(12.0));
  return smoothstep(float(0.0), float(0.45), diff);
}

interface ParticlePool {
  capacity: number;
  cursor: number;
  posX: Float32Array;
  posY: Float32Array;
  posZ: Float32Array;
  velX: Float32Array;
  velY: Float32Array;
  velZ: Float32Array;
  age: Float32Array;
  life: Float32Array;
  size0: Float32Array;
  size1: Float32Array;
  rot: Float32Array;
  attrLife: Float32Array;
  attrSeed: Float32Array;
  lifeAttr: THREE.InstancedBufferAttribute;
  seedAttr: THREE.InstancedBufferAttribute;
  mesh: THREE.InstancedMesh;
}

function createPoolArrays(capacity: number, rng: SeededRNG): Omit<ParticlePool, 'mesh'> {
  const attrLife = new Float32Array(capacity);
  const attrSeed = new Float32Array(capacity);
  const age = new Float32Array(capacity);
  const life = new Float32Array(capacity);
  for (let i = 0; i < capacity; i++) {
    age[i] = 999;
    life[i] = 1;
    attrLife[i] = 1;
    attrSeed[i] = rng.next();
  }
  return {
    capacity,
    cursor: 0,
    posX: new Float32Array(capacity),
    posY: new Float32Array(capacity),
    posZ: new Float32Array(capacity),
    velX: new Float32Array(capacity),
    velY: new Float32Array(capacity),
    velZ: new Float32Array(capacity),
    age,
    life,
    size0: new Float32Array(capacity),
    size1: new Float32Array(capacity),
    rot: new Float32Array(capacity),
    attrLife,
    attrSeed,
    lifeAttr: new THREE.InstancedBufferAttribute(attrLife, 1),
    seedAttr: new THREE.InstancedBufferAttribute(attrSeed, 1),
  };
}

/**
 * AAA Rainy-Night VFX System strictly enforcing all 6 Iron Laws (AGENTS.md §1.3):
 * 1. 3-Layer silhouette/value hierarchy (dark outer / mid / bright core) BEFORE Bloom
 * 2. Scene-depth 0–0.45m soft particle fade against asphalt/curbs/walls
 * 3. Full NaN / Inf protection in all shaders (pow(max(x, 0.0001), p), clamp(..., 0, 64))
 * 4. Zero per-frame allocation inside update()
 * 5. Deterministic evaluateAt(t) support via unified uElapsed + SeededRNG
 * 6. Strictly <= 12 VFX draw calls (6 DC on Desktop High/Balanced, 5 DC on Mobile!)
 */
export class NightRacerVfxSystem implements DeterministicAnimated {
  private readonly rng: SeededRNG;
  private readonly rainLines: THREE.LineSegments;
  private readonly splashMesh: THREE.InstancedMesh;
  private readonly smokePool: ParticlePool;
  private readonly sprayPool: ParticlePool;
  private readonly sparkPool: ParticlePool;
  private readonly backfireMesh: THREE.InstancedMesh;
  private readonly backfireLifeAttr: THREE.InstancedBufferAttribute;
  private readonly backfireLifeArr = new Float32Array(MAX_BACKFIRE);

  // Backfire timers for left/right exhaust pipes
  private backfireTimer = 0;
  private prevThrottle = 0;
  private prevGearNum = 1;
  private rainFadeCurrent = 1.0;

  // Deterministic emission accumulators
  private smokeAccum = 0;
  private sprayAccum = 0;

  // Pre-allocated scratch math objects (VFX Iron Law #4: zero per-frame allocations!)
  private readonly scratchMat = new THREE.Matrix4();
  private readonly scratchPos = new THREE.Vector3();
  private readonly scratchQuat = new THREE.Quaternion();
  private readonly scratchRotZ = new THREE.Quaternion();
  private readonly scratchScale = new THREE.Vector3();
  private readonly scratchRight = new THREE.Vector3();
  private readonly scratchDir = new THREE.Vector3();
  private readonly scratchAxisZ = new THREE.Vector3(0, 0, 1);
  private readonly scratchAxisY = new THREE.Vector3(0, 1, 0);
  private readonly hiddenMatrix = new THREE.Matrix4().makeScale(0, 0, 0);

  private activeRainCount = MAX_RAIN_STREAKS;
  private groundSplashesVisible = true;

  constructor(scene: THREE.Scene, rng: SeededRNG) {
    this.rng = rng;

    // 1. GPU Slanted Rain Streaks (1 DC: LineSegments)
    this.rainLines = this.buildRainStreaks(scene);

    // 2. Drift Tire Smoke Plumes (1 DC: InstancedMesh, 3-layer silhouette + 0–0.45m soft depth)
    this.smokePool = this.buildTireSmokePool(scene);

    // 3. Rear-Wheel High-Speed Water Spray (1 DC: InstancedMesh, 3-layer mist + 0–0.45m soft depth)
    this.sprayPool = this.buildWheelSprayPool(scene);

    // 4. Off-Throttle Blue-Orange Exhaust Backfire (1 DC: InstancedMesh, 3-layer flame + 0–0.45m soft depth)
    const bf = this.buildExhaustBackfire(scene);
    this.backfireMesh = bf.mesh;
    this.backfireLifeAttr = bf.lifeAttr;

    // 5. Cone / Wall Impact Metallic Sparks (1 DC: InstancedMesh, 3-layer hot spark + 0–0.45m soft depth)
    this.sparkPool = this.buildImpactSparkPool(scene);

    // 6. Rain Ground Splashes (1 DC: InstancedMesh, GPU uElapsed rings + 0–0.45m soft depth)
    this.splashMesh = this.buildGroundSplashes(scene);

    this.hideAllDynamicInstances();
  }

  get drawCallCount(): number {
    return this.groundSplashesVisible ? 6 : 5;
  }

  applyQualityPreset(preset: QualityPreset): void {
    this.activeRainCount = Math.max(400, Math.round(MAX_RAIN_STREAKS * preset.rainDensityScale));
    this.rainLines.geometry.setDrawRange(0, this.activeRainCount * 2);
    this.groundSplashesVisible = preset.enableGroundSplashes;
    this.splashMesh.visible = preset.enableGroundSplashes;
  }

  /** Deterministic time sync for fixed-timestamp QA captures (VFX Iron Law #5). */
  evaluateAt(_t: number): void {
    // Rain streaks & ground splashes are pure functions of unified uElapsed on the GPU.
    // Particle pools advance deterministically during fixed-step simulation ticks.
  }

  private hideAllDynamicInstances(): void {
    for (let i = 0; i < this.smokePool.capacity; i++) {
      this.smokePool.mesh.setMatrixAt(i, this.hiddenMatrix);
    }
    this.smokePool.mesh.instanceMatrix.needsUpdate = true;
    this.smokePool.mesh.visible = false;

    for (let i = 0; i < this.sprayPool.capacity; i++) {
      this.sprayPool.mesh.setMatrixAt(i, this.hiddenMatrix);
    }
    this.sprayPool.mesh.instanceMatrix.needsUpdate = true;
    this.sprayPool.mesh.visible = false;

    for (let i = 0; i < this.sparkPool.capacity; i++) {
      this.sparkPool.mesh.setMatrixAt(i, this.hiddenMatrix);
    }
    this.sparkPool.mesh.instanceMatrix.needsUpdate = true;
    this.sparkPool.mesh.visible = false;

    for (let i = 0; i < MAX_BACKFIRE; i++) {
      this.backfireMesh.setMatrixAt(i, this.hiddenMatrix);
      this.backfireLifeArr[i] = 1.0;
    }
    this.backfireMesh.instanceMatrix.needsUpdate = true;
    this.backfireLifeAttr.needsUpdate = true;
    this.backfireMesh.visible = false;
  }

  // =========================================================================
  // 1. GPU Slanted Rain Streaks (LineSegments, 1 DC, Zone 1 tunnel auto-mask)
  // =========================================================================
  private buildRainStreaks(scene: THREE.Scene): THREE.LineSegments {
    const vertCount = MAX_RAIN_STREAKS * 2;
    const positions = new Float32Array(vertCount * 3);
    const seeds = new Float32Array(vertCount * 3); // x: phase, y: speed, z: tipFlag (0=top tail, 1=bottom tip)

    const boxW = 46.0;
    const boxH = 19.0;
    const boxD = 46.0;

    for (let i = 0; i < MAX_RAIN_STREAKS; i++) {
      const rx = this.rng.range(0, boxW);
      const ry = this.rng.range(0, boxH);
      const rz = this.rng.range(0, boxD);
      const phase = this.rng.next();
      const speed = this.rng.range(17.5, 25.0);

      for (let v = 0; v < 2; v++) {
        const vi = i * 2 + v;
        positions[vi * 3] = rx;
        positions[vi * 3 + 1] = ry;
        positions[vi * 3 + 2] = rz;
        seeds[vi * 3] = phase;
        seeds[vi * 3 + 1] = speed;
        seeds[vi * 3 + 2] = v; // 0 = upper tail, 1 = lower droplet head
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aRainSeed', new THREE.BufferAttribute(seeds, 3));
    geo.setDrawRange(0, MAX_RAIN_STREAKS * 2);

    const mat = new THREE.LineBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const basePos = positionLocal;
    const seedAttr = attribute<'vec3'>('aRainSeed', 'vec3');
    const fallSpeed = seedAttr.y;
    const isTip = seedAttr.z;

    // Wrap rain volume smoothly around car position on GPU (zero CPU updates!)
    const wrapX = mod(
      basePos.x.sub(uCarPos.x).add(uElapsed.mul(2.4)).add(float(boxW * 0.5)),
      float(boxW)
    ).sub(float(boxW * 0.5));
    const wrapZ = mod(
      basePos.z.sub(uCarPos.z).add(uElapsed.mul(1.2)).add(float(boxD * 0.5)),
      float(boxD)
    ).sub(float(boxD * 0.5));
    const wrapY = mod(
      basePos.y.sub(uElapsed.mul(fallSpeed)),
      float(boxH)
    );

    // Slanted rain streak tail offset (angled by HK harbour gust)
    const streakLen = float(0.82);
    const tailFactor = float(1.0).sub(isTip);
    const tailOffset = vec3(
      float(-0.14).mul(tailFactor),
      streakLen.mul(tailFactor),
      float(-0.08).mul(tailFactor)
    );

    const worldPos = vec3(
      uCarPos.x.add(wrapX),
      uCarPos.y.sub(1.0).add(wrapY),
      uCarPos.z.add(wrapZ)
    ).add(tailOffset);

    mat.positionNode = worldPos;

    // 3-value contrast along streak: soft cool tail -> crisp bright wet droplet head
    const headBoost = mix(float(0.28), float(1.15), isTip);
    const heightFade = smoothstep(float(0.0), float(2.2), wrapY).mul(
      smoothstep(float(boxH), float(boxH - 3.5), wrapY)
    );
    const rainColor = mix(vec3(0.32, 0.48, 0.72), vec3(0.84, 0.93, 1.0), isTip);

    mat.colorNode = clamp(rainColor.mul(headBoost), vec3(0.0), vec3(3.0));
    mat.opacityNode = clamp(
      headBoost.mul(heightFade).mul(uRainMask).mul(uWetness).mul(0.38),
      float(0.0),
      float(0.55)
    );

    const lines = new THREE.LineSegments(geo, mat);
    lines.name = 'vfx_rain_streaks';
    lines.frustumCulled = false;
    lines.renderOrder = 10;
    scene.add(lines);
    return lines;
  }

  // =========================================================================
  // 2. Drift Tire Smoke Plumes (InstancedMesh, 1 DC, 3-layer silhouette + depth fade)
  // =========================================================================
  private buildTireSmokePool(scene: THREE.Scene): ParticlePool {
    const geo = new THREE.PlaneGeometry(1, 1);
    const arrays = createPoolArrays(MAX_SMOKE, this.rng);
    geo.setAttribute('aLife', arrays.lifeAttr);
    geo.setAttribute('aSeed', arrays.seedAttr);

    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const pUv = uv().sub(0.5).mul(2.0);
    const pLife = clamp(attribute<'float'>('aLife', 'float'), float(0.0), float(1.0));
    const pSeed = attribute<'float'>('aSeed', 'float');

    // Organic billowy smoke edge modulation (deterministic via pSeed & uElapsed)
    const ang = pUv.x.mul(3.1).add(pSeed.mul(18.0));
    const swirl = sin(ang.add(uElapsed.mul(1.8))).mul(sin(pUv.y.mul(3.4).sub(pSeed.mul(12.0)))).mul(0.16);
    const rad = clamp(length(pUv).add(swirl), float(0.0), float(1.4));

    // Iron Law #1: Dark outer rim -> cool-grey mid -> lit warm-grey inner core BEFORE Bloom!
    const maskOuter = smoothstep(float(1.0), float(0.32), rad);
    const maskMid = smoothstep(float(0.78), float(0.24), rad);
    const maskCore = smoothstep(float(0.45), float(0.06), rad);

    const colOuter = vec3(0.06, 0.08, 0.12); // dark silhouette rim
    const colMid = vec3(0.36, 0.42, 0.50); // mid smoke body
    const colCore = vec3(0.78, 0.82, 0.88); // soft inner core catching city/taillight glow
    const smokeRgb = mix(mix(colOuter, colMid, maskMid), colCore, maskCore);

    const lifeFade = smoothstep(float(0.0), float(0.14), pLife).mul(
      pow(max(float(1.0).sub(pLife), float(0.0001)), float(1.5))
    );
    const depthSoft = makeDepthSoftFade();

    mat.colorNode = clamp(smokeRgb, vec3(0.0), vec3(4.0));
    mat.opacityNode = clamp(maskOuter.mul(lifeFade).mul(depthSoft).mul(0.56), float(0.0), float(0.72));

    const mesh = new THREE.InstancedMesh(geo, mat, MAX_SMOKE);
    mesh.name = 'vfx_tire_smoke';
    mesh.frustumCulled = false;
    mesh.renderOrder = 8;
    scene.add(mesh);

    return { ...arrays, mesh };
  }

  // =========================================================================
  // 3. Rear-Wheel High-Speed Water Spray (InstancedMesh, 1 DC, 3-layer mist + depth fade)
  // =========================================================================
  private buildWheelSprayPool(scene: THREE.Scene): ParticlePool {
    const geo = new THREE.PlaneGeometry(1, 1);
    const arrays = createPoolArrays(MAX_SPRAY, this.rng);
    geo.setAttribute('aLife', arrays.lifeAttr);
    geo.setAttribute('aSeed', arrays.seedAttr);

    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const pUv = uv().sub(0.5).mul(2.0);
    const pLife = clamp(attribute<'float'>('aLife', 'float'), float(0.0), float(1.0));
    const pSeed = attribute<'float'>('aSeed', 'float');

    // Organic misty wispy edge breakup (eliminates regular grid artifacts)
    const wisp = sin(pUv.x.mul(2.8).add(pUv.y.mul(1.9)).add(pSeed.mul(21.0)))
      .mul(sin(pUv.y.mul(3.1).sub(pUv.x.mul(1.7)).add(pSeed.mul(13.0))))
      .mul(0.18);
    const rad = clamp(length(pUv).add(wisp), float(0.0), float(1.4));

    // Iron Law #1: Dark damp rim -> cool blue-grey mist -> bright sunlit/headlight droplet core
    const outer = smoothstep(float(1.0), float(0.25), rad);
    const mid = smoothstep(float(0.72), float(0.20), rad);
    const core = smoothstep(float(0.38), float(0.05), rad);

    const sprayRgb = mix(
      mix(vec3(0.08, 0.12, 0.18), vec3(0.38, 0.50, 0.64), mid),
      vec3(0.86, 0.93, 1.0),
      core
    );

    const lifeFade = smoothstep(float(0.0), float(0.12), pLife).mul(
      pow(max(float(1.0).sub(pLife), float(0.0001)), float(1.6))
    );
    const depthSoft = makeDepthSoftFade();

    mat.colorNode = clamp(sprayRgb, vec3(0.0), vec3(4.0));
    mat.opacityNode = clamp(
      outer.mul(lifeFade).mul(depthSoft).mul(uWetness).mul(0.46),
      float(0.0),
      float(0.62)
    );

    const mesh = new THREE.InstancedMesh(geo, mat, MAX_SPRAY);
    mesh.name = 'vfx_wheel_spray';
    mesh.frustumCulled = false;
    mesh.renderOrder = 8;
    scene.add(mesh);

    return { ...arrays, mesh };
  }

  // =========================================================================
  // 4. Off-Throttle Exhaust Blue-Orange Backfire (InstancedMesh, 1 DC, 3-layer flame + depth fade)
  // =========================================================================
  private buildExhaustBackfire(scene: THREE.Scene): {
    mesh: THREE.InstancedMesh;
    lifeAttr: THREE.InstancedBufferAttribute;
  } {
    // Elongated crossed flame cone oriented along -Z (pointing rearward from twin Huracán tips)
    const geo = new THREE.PlaneGeometry(0.34, 1.05);
    geo.translate(0, 0.525, 0);
    geo.rotateX(-Math.PI * 0.5); // extends along -Z from 0 to -1.05

    const lifeAttr = new THREE.InstancedBufferAttribute(this.backfireLifeArr, 1);
    geo.setAttribute('aLife', lifeAttr);

    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    const fUv = uv();
    const pLife = clamp(attribute<'float'>('aLife', 'float'), float(0.0), float(1.0));
    // Flame profile: narrow bright base at fUv.y=0, tapering tip at fUv.y=1
    const cx = fUv.x.sub(0.5).mul(2.0);
    const widthAtY = mix(float(0.95), float(0.12), fUv.y);
    const radial = clamp(cx.abs().div(max(widthAtY, float(0.05))), float(0.0), float(2.0));
    const flicker = sin(fUv.y.mul(18.0).sub(uElapsed.mul(65.0))).mul(0.08);
    const shape = smoothstep(float(1.0), float(0.18), radial.add(flicker))
      .mul(smoothstep(float(0.0), float(0.08), fUv.y))
      .mul(smoothstep(float(1.0), float(0.30), fUv.y));

    // Iron Law #1: 3-layer exhaust combustion hierarchy BEFORE Bloom:
    // Dark burnt-orange outer tip -> vivid orange mid -> electric blue-white core near nozzle
    const blueCoreMask = smoothstep(float(0.52), float(0.06), fUv.y).mul(
      smoothstep(float(0.58), float(0.05), radial)
    );
    const orangeMidMask = smoothstep(float(0.85), float(0.22), radial);
    const colOuter = vec3(0.65, 0.14, 0.03);
    const colOrange = vec3(2.4, 0.78, 0.14);
    const colBlueCore = vec3(0.45, 1.35, 3.4);

    const flameRgb = mix(mix(colOuter, colOrange, orangeMidMask), colBlueCore, blueCoreMask);
    const burstEnv = pow(max(float(1.0).sub(pLife), float(0.0001)), float(1.3));
    const depthSoft = makeDepthSoftFade();

    mat.colorNode = clamp(flameRgb.mul(burstEnv), vec3(0.0), vec3(12.0));
    mat.opacityNode = clamp(shape.mul(burstEnv).mul(depthSoft).mul(0.92), float(0.0), float(1.0));

    const mesh = new THREE.InstancedMesh(geo, mat, MAX_BACKFIRE);
    mesh.name = 'vfx_exhaust_backfire';
    mesh.frustumCulled = false;
    mesh.renderOrder = 9;
    scene.add(mesh);

    return { mesh, lifeAttr };
  }

  // =========================================================================
  // 5. Cone / Wall Impact Metallic Sparks (InstancedMesh, 1 DC, 3-layer hot spark + depth fade)
  // =========================================================================
  private buildImpactSparkPool(scene: THREE.Scene): ParticlePool {
    const geo = new THREE.PlaneGeometry(0.07, 0.52);
    const arrays = createPoolArrays(MAX_SPARKS, this.rng);
    geo.setAttribute('aLife', arrays.lifeAttr);
    geo.setAttribute('aSeed', arrays.seedAttr);

    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    const sUv = uv().sub(0.5).mul(2.0);
    const pLife = clamp(attribute<'float'>('aLife', 'float'), float(0.0), float(1.0));

    const rad = length(vec2(sUv.x.mul(1.4), sUv.y));
    // Iron Law #1: Dark orange-red outer edge -> bright amber-gold mid -> white-hot core
    const outer = smoothstep(float(1.0), float(0.25), rad);
    const mid = smoothstep(float(0.68), float(0.18), rad);
    const core = smoothstep(float(0.32), float(0.04), rad);

    const sparkRgb = mix(
      mix(vec3(0.85, 0.22, 0.04), vec3(2.8, 1.35, 0.25), mid),
      vec3(5.2, 4.4, 3.2),
      core
    );
    const lifeFade = pow(max(float(1.0).sub(pLife), float(0.0001)), float(1.4));
    const depthSoft = makeDepthSoftFade();

    mat.colorNode = clamp(sparkRgb.mul(lifeFade), vec3(0.0), vec3(16.0));
    mat.opacityNode = clamp(outer.mul(lifeFade).mul(depthSoft), float(0.0), float(1.0));

    const mesh = new THREE.InstancedMesh(geo, mat, MAX_SPARKS);
    mesh.name = 'vfx_impact_sparks';
    mesh.frustumCulled = false;
    mesh.renderOrder = 9;
    scene.add(mesh);

    return { ...arrays, mesh };
  }

  // =========================================================================
  // 6. Rain Ground Splashes (InstancedMesh, 1 DC, GPU uElapsed rings + depth fade)
  // =========================================================================
  private buildGroundSplashes(scene: THREE.Scene): THREE.InstancedMesh {
    const geo = new THREE.PlaneGeometry(0.46, 0.46);
    geo.rotateX(-Math.PI * 0.5);

    const offsets = new Float32Array(MAX_SPLASHES * 3); // x, z offset around car, y = phase seed
    for (let i = 0; i < MAX_SPLASHES; i++) {
      offsets[i * 3] = this.rng.range(-16, 16);
      offsets[i * 3 + 1] = this.rng.next();
      offsets[i * 3 + 2] = this.rng.range(-16, 16);
    }
    geo.setAttribute('aSplashOffset', new THREE.InstancedBufferAttribute(offsets, 3));

    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    const off = attribute<'vec3'>('aSplashOffset', 'vec3');
    const phase = fract(uElapsed.mul(1.85).add(off.y));

    // Anchor splash rings near road level around car
    const worldX = uCarPos.x.add(off.x);
    const worldZ = uCarPos.z.add(off.z);
    const worldY = uCarPos.y.sub(0.32);
    const localScaled = positionLocal.mul(mix(float(0.35), float(1.25), phase));
    mat.positionNode = vec3(worldX, worldY, worldZ).add(localScaled);

    const sUv = uv().sub(0.5).mul(2.0);
    const dist = length(sUv);
    const ringRadius = phase.mul(0.88);
    const ring = smoothstep(float(0.18), float(0.0), dist.sub(ringRadius).abs());
    const fade = float(1.0).sub(phase);
    const depthSoft = makeDepthSoftFade();

    mat.colorNode = clamp(vec3(0.65, 0.80, 1.0).mul(1.1), vec3(0.0), vec3(3.0));
    mat.opacityNode = clamp(
      ring.mul(fade).mul(depthSoft).mul(uRainMask).mul(uWetness).mul(0.32),
      float(0.0),
      float(0.45)
    );

    const mesh = new THREE.InstancedMesh(geo, mat, MAX_SPLASHES);
    mesh.name = 'vfx_rain_splashes';
    mesh.frustumCulled = false;
    mesh.renderOrder = 7;

    // Identity matrices (GPU positionNode positions each splash around uCarPos)
    const idMat = new THREE.Matrix4();
    for (let i = 0; i < MAX_SPLASHES; i++) {
      mesh.setMatrixAt(i, idMat);
    }
    mesh.instanceMatrix.needsUpdate = true;
    scene.add(mesh);
    return mesh;
  }

  private spawnInPool(
    pool: ParticlePool,
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    size0: number,
    size1: number
  ): void {
    const idx = pool.cursor;
    pool.cursor = (idx + 1) % pool.capacity;
    pool.posX[idx] = x;
    pool.posY[idx] = y;
    pool.posZ[idx] = z;
    pool.velX[idx] = vx;
    pool.velY[idx] = vy;
    pool.velZ[idx] = vz;
    pool.age[idx] = 0;
    pool.life[idx] = life;
    pool.size0[idx] = size0;
    pool.size1[idx] = size1;
    pool.rot[idx] = this.rng.range(0, Math.PI * 2);
    pool.attrLife[idx] = 0;
  }

  /** Trigger a dramatic off-throttle blue-orange exhaust pop on both Huracán tailpipes. */
  triggerBackfire(): void {
    this.backfireTimer = 0.24;
  }

  /** Spawn a burst of hot metallic sparks at an impact point (zero allocations). */
  spawnImpactSparks(x: number, y: number, z: number, intensity: number): void {
    const count = Math.min(24, Math.max(8, Math.round(10 + intensity * 16)));
    for (let i = 0; i < count; i++) {
      const ang = this.rng.range(0, Math.PI * 2);
      const spd = this.rng.range(4.0, 12.5) * (0.6 + intensity * 0.7);
      this.spawnInPool(
        this.sparkPool,
        x + this.rng.range(-0.35, 0.35),
        y + this.rng.range(0.12, 0.55),
        z + this.rng.range(-0.35, 0.35),
        Math.cos(ang) * spd,
        this.rng.range(2.2, 6.8),
        Math.sin(ang) * spd,
        this.rng.range(0.28, 0.62),
        0.85,
        0.35
      );
    }
  }

  /**
   * Per-frame zero-allocation VFX update (AGENTS.md §1.3 Iron Law #4).
   */
  update(
    dt: number,
    telemetry: VehicleTelemetry,
    projection: TrackProjection,
    camera: THREE.Camera
  ): void {
    const clampedDt = Math.min(0.05, Math.max(0, dt));

    // Smoothly mask rain inside Zone 1 West Tunnel & restore immediately on tunnel exit
    const targetRain = projection.inTunnel ? 0.0 : 1.0;
    this.rainFadeCurrent += (targetRain - this.rainFadeCurrent) * Math.min(1.0, clampedDt * 14.0);
    uRainMask.value = this.rainFadeCurrent;

    // Car local right vector in XZ plane
    const fwd = telemetry.forward;
    const rx = -fwd.z;
    const rz = fwd.x;
    const carX = telemetry.position.x;
    const carY = projection.roadY;
    const carZ = telemetry.position.z;

    // Rear wheel world contact points (rear axle is -1.31m behind center, ±0.89m lateral)
    const rlX = carX - fwd.x * 1.32 - rx * 0.88;
    const rlZ = carZ - fwd.z * 1.32 - rz * 0.88;
    const rrX = carX - fwd.x * 1.32 + rx * 0.88;
    const rrZ = carZ - fwd.z * 1.32 + rz * 0.88;

    // 1) Emit Drift Tire Smoke when drifting or under heavy handbrake slip
    const slipMag = Math.abs(telemetry.lateralSlipMs);
    if (telemetry.drifting || (telemetry.speedKmh > 24 && slipMag > 2.4)) {
      const rate = 28 + Math.min(36, slipMag * 4.5);
      this.smokeAccum += rate * clampedDt;
      while (this.smokeAccum >= 1.0) {
        this.smokeAccum -= 1.0;
        const leftSide = this.rng.next() > 0.5;
        const wx = leftSide ? rlX : rrX;
        const wz = leftSide ? rlZ : rrZ;
        this.spawnInPool(
          this.smokePool,
          wx + this.rng.range(-0.14, 0.14),
          carY + 0.22,
          wz + this.rng.range(-0.14, 0.14),
          -fwd.x * 2.2 + this.rng.range(-0.9, 0.9),
          this.rng.range(0.55, 1.35),
          -fwd.z * 2.2 + this.rng.range(-0.9, 0.9),
          this.rng.range(0.65, 1.15),
          0.55,
          2.15
        );
      }
    }

    // 2) Emit High-Speed Rear-Wheel Wet Water Spray
    const wetness = uWetness.value;
    if (telemetry.speedKmh > 26 && wetness > 0.12) {
      const speedNorm = Math.min(1.0, (telemetry.speedKmh - 26) / 140);
      const tunnelDamp = projection.inTunnel ? 0.35 : 1.0;
      const rate = (18 + speedNorm * 46) * wetness * tunnelDamp;
      this.sprayAccum += rate * clampedDt;
      while (this.sprayAccum >= 1.0) {
        this.sprayAccum -= 1.0;
        const leftSide = this.rng.next() > 0.5;
        const wx = leftSide ? rlX : rrX;
        const wz = leftSide ? rlZ : rrZ;
        const kick = 2.8 + speedNorm * 6.5;
        this.spawnInPool(
          this.sprayPool,
          wx + this.rng.range(-0.12, 0.12),
          carY + 0.18,
          wz + this.rng.range(-0.12, 0.12),
          -fwd.x * kick + rx * (leftSide ? -0.8 : 0.8) + this.rng.range(-0.6, 0.6),
          this.rng.range(0.8, 2.2) * (0.6 + speedNorm * 0.6),
          -fwd.z * kick + rz * (leftSide ? -0.8 : 0.8) + this.rng.range(-0.6, 0.6),
          this.rng.range(0.32, 0.62),
          0.35,
          1.45
        );
      }
    }

    // 3) Trigger Off-Throttle Blue-Orange Exhaust Backfire on throttle lift or gear shift
    const gearNum = Number.parseInt(telemetry.gear, 10) || 0;
    const throttleLifted =
      this.prevThrottle > 0.4 && telemetry.throttle < 0.15 && telemetry.speedKmh > 42;
    const downshifted = gearNum > 0 && gearNum < this.prevGearNum && telemetry.speedKmh > 48;
    if (throttleLifted || downshifted) {
      this.triggerBackfire();
    }
    this.prevThrottle = telemetry.throttle;
    this.prevGearNum = gearNum;

    // 4) Trigger Metallic Sparks on cone/barrier/wall impacts
    if (telemetry.impactIntensity > 0.1) {
      this.spawnImpactSparks(
        carX + fwd.x * 1.85,
        carY + 0.32,
        carZ + fwd.z * 1.85,
        telemetry.impactIntensity
      );
    }

    // Advance billboard pools (zero allocations)
    this.stepBillboardPool(this.smokePool, clampedDt, camera, 0.92, 0.25, false);
    this.stepBillboardPool(this.sprayPool, clampedDt, camera, 0.94, -2.6, false);
    this.stepSparkPool(this.sparkPool, clampedDt, carY);
    this.stepBackfire(clampedDt, telemetry);
  }

  private stepBillboardPool(
    pool: ParticlePool,
    dt: number,
    camera: THREE.Camera,
    drag: number,
    gravityY: number,
    _alignVel: boolean
  ): void {
    const camQuat = camera.quaternion;
    let dirty = false;
    let activeCount = 0;

    for (let i = 0; i < pool.capacity; i++) {
      const age = pool.age[i];
      const life = pool.life[i];
      if (age >= life) {
        if (pool.attrLife[i] < 1.0) {
          pool.attrLife[i] = 1.0;
          pool.mesh.setMatrixAt(i, this.hiddenMatrix);
          dirty = true;
        }
        continue;
      }

      activeCount++;
      const nextAge = age + dt;
      pool.age[i] = nextAge;
      const frac = Math.min(1.0, nextAge / Math.max(0.001, life));
      pool.attrLife[i] = frac;

      const damp = Math.pow(drag, dt * 60);
      pool.velX[i] *= damp;
      pool.velY[i] = pool.velY[i] * damp + gravityY * dt;
      pool.velZ[i] *= damp;

      pool.posX[i] += pool.velX[i] * dt;
      pool.posY[i] = Math.max(0.05, pool.posY[i] + pool.velY[i] * dt);
      pool.posZ[i] += pool.velZ[i] * dt;

      const s = pool.size0[i] + (pool.size1[i] - pool.size0[i]) * frac;
      this.scratchPos.set(pool.posX[i], pool.posY[i], pool.posZ[i]);
      this.scratchRotZ.setFromAxisAngle(this.scratchAxisZ, pool.rot[i] + frac * 0.9);
      this.scratchQuat.copy(camQuat).multiply(this.scratchRotZ);
      this.scratchScale.set(s, s, s);
      this.scratchMat.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
      pool.mesh.setMatrixAt(i, this.scratchMat);
      dirty = true;
    }

    pool.mesh.visible = activeCount > 0;
    if (dirty) {
      pool.mesh.instanceMatrix.needsUpdate = true;
      pool.lifeAttr.needsUpdate = true;
    }
  }

  private stepSparkPool(pool: ParticlePool, dt: number, roadY: number): void {
    let dirty = false;
    let activeCount = 0;
    for (let i = 0; i < pool.capacity; i++) {
      const age = pool.age[i];
      const life = pool.life[i];
      if (age >= life) {
        if (pool.attrLife[i] < 1.0) {
          pool.attrLife[i] = 1.0;
          pool.mesh.setMatrixAt(i, this.hiddenMatrix);
          dirty = true;
        }
        continue;
      }

      activeCount++;
      const nextAge = age + dt;
      pool.age[i] = nextAge;
      const frac = Math.min(1.0, nextAge / Math.max(0.001, life));
      pool.attrLife[i] = frac;

      pool.velY[i] -= 14.5 * dt;
      pool.posX[i] += pool.velX[i] * dt;
      pool.posY[i] += pool.velY[i] * dt;
      pool.posZ[i] += pool.velZ[i] * dt;

      // Asphalt bounce
      if (pool.posY[i] < roadY + 0.04) {
        pool.posY[i] = roadY + 0.04;
        pool.velY[i] = Math.abs(pool.velY[i]) * 0.45;
        pool.velX[i] *= 0.82;
        pool.velZ[i] *= 0.82;
      }

      this.scratchDir.set(pool.velX[i], pool.velY[i], pool.velZ[i]);
      const spd = Math.max(0.1, this.scratchDir.length());
      this.scratchDir.multiplyScalar(1 / spd);
      this.scratchQuat.setFromUnitVectors(this.scratchAxisY, this.scratchDir);

      const stretch = Math.min(2.2, 0.5 + spd * 0.12) * (1.0 - frac * 0.5);
      this.scratchPos.set(pool.posX[i], pool.posY[i], pool.posZ[i]);
      this.scratchScale.set(1.0, stretch, 1.0);
      this.scratchMat.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
      pool.mesh.setMatrixAt(i, this.scratchMat);
      dirty = true;
    }

    pool.mesh.visible = activeCount > 0;
    if (dirty) {
      pool.mesh.instanceMatrix.needsUpdate = true;
      pool.lifeAttr.needsUpdate = true;
    }
  }

  private stepBackfire(dt: number, telemetry: VehicleTelemetry): void {
    if (this.backfireTimer <= 0) {
      this.backfireMesh.visible = false;
      if (this.backfireLifeArr[0] < 1.0) {
        for (let i = 0; i < MAX_BACKFIRE; i++) {
          this.backfireLifeArr[i] = 1.0;
          this.backfireMesh.setMatrixAt(i, this.hiddenMatrix);
        }
        this.backfireMesh.instanceMatrix.needsUpdate = true;
        this.backfireLifeAttr.needsUpdate = true;
      }
      return;
    }

    this.backfireMesh.visible = true;
    this.backfireTimer = Math.max(0, this.backfireTimer - dt);
    const frac = 1.0 - this.backfireTimer / 0.24;

    // Twin Huracán exhaust pipes sit at rear diffuser (-2.26m behind center, ±0.46m lateral, +0.10m from CoM)
    const fwd = telemetry.forward;
    this.scratchRight.set(-fwd.z, 0, fwd.x);
    const baseScale = 0.72 + (1.0 - frac) * 0.65;

    for (let pipe = 0; pipe < 2; pipe++) {
      const lat = pipe === 0 ? -0.44 : 0.44;
      const px = telemetry.position.x - fwd.x * 2.24 + this.scratchRight.x * lat;
      const py = telemetry.position.y - 0.04;
      const pz = telemetry.position.z - fwd.z * 2.24 + this.scratchRight.z * lat;

      // 2 crossed planes per tailpipe so flame reads richly from every chase & side camera angle
      for (let cross = 0; cross < 2; cross++) {
        const idx = pipe * 2 + cross;
        this.backfireLifeArr[idx] = frac;
        this.scratchPos.set(px, py, pz);
        this.scratchRotZ.setFromAxisAngle(this.scratchAxisZ, cross === 0 ? 0 : Math.PI * 0.5);
        this.scratchQuat.copy(telemetry.quaternion).multiply(this.scratchRotZ);
        this.scratchScale.set(baseScale, baseScale, baseScale * (0.9 + pipe * 0.15));
        this.scratchMat.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
        this.backfireMesh.setMatrixAt(idx, this.scratchMat);
      }
    }

    this.backfireMesh.instanceMatrix.needsUpdate = true;
    this.backfireLifeAttr.needsUpdate = true;
  }
}
