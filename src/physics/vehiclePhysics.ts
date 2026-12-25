import * as THREE from 'three/webgpu';
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import type { LayoutConfig } from '../core/layoutTypes';
import type { DriveInputState } from '../controls/input';
import type { LoadedHeroCar } from '../world/assets';
import type { InstancedCorridorSystem } from '../world/instancedProps';
import type { TrackSpline } from '../world/trackSpline';
import { PureTsVehicleSimulation } from './pureTsPhysics';
import { FIXED_DT, WHEEL_SPECS, type PhysicsEngineMode, type VehicleTelemetry } from './vehicleTypes';

export { FIXED_DT, type PhysicsEngineMode, type VehicleTelemetry } from './vehicleTypes';

type RapierModule = typeof RAPIER_NS;

const MAX_PROP_SPEED = 14.0; // m/s cap to prevent dynamic props tunneling through walls
const RAPIER_INIT_TIMEOUT_MS = 3000;
// Minimal valid 8-byte WebAssembly header (magic \0asm + version 1) for instant <1ms CSP pre-check
const MINIMAL_WASM_PROBE = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

interface DynamicPropBody {
  body: RAPIER_NS.RigidBody;
  spawnPos: [number, number, number];
  spawnYaw: number;
  halfHeight: number;
}

async function raceWithTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timerId = 0;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timerId = window.setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    window.clearTimeout(timerId);
  }
}

async function tryInitRapier(): Promise<{ rapier: RapierModule | null; reason: string | null }> {
  if (typeof WebAssembly !== 'object' || typeof WebAssembly.instantiate !== 'function') {
    return { rapier: null, reason: 'WebAssembly API unavailable' };
  }

  try {
    // Fast guarded WASM capability/CSP probe before downloading the Rapier WASM chunk
    await raceWithTimeout(
      WebAssembly.instantiate(MINIMAL_WASM_PROBE),
      RAPIER_INIT_TIMEOUT_MS,
      'WebAssembly CSP probe'
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { rapier: null, reason: `WASM blocked by CSP/runtime: ${msg}` };
  }

  try {
    const mod = await raceWithTimeout(
      import('@dimforge/rapier3d-compat'),
      RAPIER_INIT_TIMEOUT_MS,
      'Rapier3D module import'
    );
    const rapier = (mod.default ?? mod) as RapierModule;
    await raceWithTimeout(rapier.init(), RAPIER_INIT_TIMEOUT_MS, 'RAPIER.init()');
    return { rapier, reason: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { rapier: null, reason: `Rapier3D init failed: ${msg}` };
  }
}

export class VehiclePhysicsWorld {
  readonly engineMode: PhysicsEngineMode;
  readonly fallbackReason: string | null;

  readonly world: RAPIER_NS.World | null = null;
  readonly chassisBody: RAPIER_NS.RigidBody | null = null;
  readonly vehicle: RAPIER_NS.DynamicRayCastVehicleController | null = null;
  readonly staticColliderHandles = new Set<number>();

  private readonly rapier: RapierModule | null = null;
  private readonly pureTs: PureTsVehicleSimulation | null = null;

  private readonly layout: LayoutConfig;
  private readonly spline: TrackSpline;
  private readonly heroCar: LoadedHeroCar;
  private readonly props: InstancedCorridorSystem;

  private readonly coneBodies: DynamicPropBody[] = [];
  private readonly barrierBodies: DynamicPropBody[] = [];

  private currentSteer = 0;
  private readonly wheelSpin = new Float32Array(4);
  private prevSpeedMs = 0;
  private hitstopCooldown = 0;
  private suspensionStiffness = 38.0;
  private frontFrictionSlip = 2.4;
  private rearFrictionSlip = 1.85;

  // Pre-allocated scratch math objects (AGENTS.md §1.3 Iron Law #4: zero per-frame allocations!)
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpVel = new THREE.Vector3();
  private readonly tmpScale = new THREE.Vector3(1, 1, 1);
  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly tmpWheelQuat = new THREE.Quaternion();
  private readonly tmpSteerQuat = new THREE.Quaternion();
  private readonly tmpSpinQuat = new THREE.Quaternion();
  private readonly axisY = new THREE.Vector3(0, 1, 0);
  private readonly axisX = new THREE.Vector3(1, 0, 0);
  private readonly wheelNodes: THREE.Group[];
  private readonly gearBounds = [0, 44, 78, 112, 146, 176, 200, 235];
  private readonly rayOriginScratch = { x: 0, y: 0, z: 0 };
  private readonly rayDirScratch = { x: 0, y: 0, z: 1 };
  private readonly rapierRayScratch: RAPIER_NS.Ray | null = null;
  private readonly staticColliderFilter: (col: RAPIER_NS.Collider) => boolean;

  readonly telemetry: VehicleTelemetry = {
    speedMs: 0,
    speedKmh: 0,
    signedForwardMs: 0,
    lateralSlipMs: 0,
    drifting: false,
    rpmRatio: 0.14,
    gear: '1',
    braking: 0,
    throttle: 0,
    impactIntensity: 0,
    hitstopTriggered: false,
    position: new THREE.Vector3(),
    forward: new THREE.Vector3(0, 0, 1),
    quaternion: new THREE.Quaternion(),
    yawRad: 0,
  };

  private constructor(
    rapier: RapierModule | null,
    world: RAPIER_NS.World | null,
    fallbackReason: string | null,
    layout: LayoutConfig,
    spline: TrackSpline,
    heroCar: LoadedHeroCar,
    props: InstancedCorridorSystem
  ) {
    this.layout = layout;
    this.spline = spline;
    this.heroCar = heroCar;
    this.props = props;
    this.wheelNodes = [
      heroCar.wheels.fl,
      heroCar.wheels.fr,
      heroCar.wheels.rl,
      heroCar.wheels.rr,
    ];
    this.staticColliderFilter = (col) => this.staticColliderHandles.has(col.handle);

    if (rapier && world) {
      this.engineMode = 'WASM';
      this.fallbackReason = null;
      this.rapier = rapier;
      this.world = world;
      this.rapierRayScratch = new rapier.Ray(this.rayOriginScratch, this.rayDirScratch);

      // 1. Build precision static corridor road + curbs + containment walls trimesh from TrackSpline
      this.buildTrackStaticCollider(rapier, world);

      // 2. Create Huracán dynamic chassis rigidbody with CoM lowered by -0.24m (anti-roll stability)
      const spawn = layout.hero_car.spawn;
      const spawnYaw = Math.atan2(spawn.facing_direction[0], spawn.facing_direction[2]);
      const halfYaw = spawnYaw * 0.5;

      const bodyDesc = rapier.RigidBodyDesc.dynamic()
        .setTranslation(spawn.position[0], spawn.position[1] + 0.44, spawn.position[2])
        .setRotation({ x: 0, y: Math.sin(halfYaw), z: 0, w: Math.cos(halfYaw) })
        .setLinearDamping(0.06)
        .setAngularDamping(1.35)
        .setCanSleep(false);

      this.chassisBody = world.createRigidBody(bodyDesc);

      // Lowered center of mass: chassis box positioned +0.24m above rigidbody origin,
      // while explicit mass properties pin CoM at local y = 0.00 (-0.24m below geometric body center).
      const chassisCollider = rapier.ColliderDesc.cuboid(0.96, 0.30, 2.15)
        .setTranslation(0, 0.24, 0)
        .setFriction(0.18)
        .setRestitution(0.05)
        .setMassProperties(
          1420,
          { x: 0, y: 0.0, z: 0 },
          { x: 460, y: 2150, z: 1850 },
          { x: 0, y: 0, z: 0, w: 1 }
        );
      world.createCollider(chassisCollider, this.chassisBody);

      // 3. Create Rapier 4-wheel Raycast VehicleController with exact Huracán drift tuning
      this.vehicle = world.createVehicleController(this.chassisBody);
      for (let i = 0; i < WHEEL_SPECS.length; i++) {
        const w = WHEEL_SPECS[i];
        this.vehicle.addWheel(
          { x: w.x, y: w.y, z: w.z },
          { x: 0, y: -1, z: 0 },
          { x: -1, y: 0, z: 0 },
          0.35, // restLength: 0.35m
          w.radius
        );
        this.vehicle.setWheelSuspensionStiffness(i, 38.0);
        this.vehicle.setWheelSuspensionCompression(i, 4.5);
        this.vehicle.setWheelSuspensionRelaxation(i, 4.5);
        this.vehicle.setWheelMaxSuspensionTravel(i, 0.24);
        this.vehicle.setWheelMaxSuspensionForce(i, 68000);
        this.vehicle.setWheelFrictionSlip(i, w.isFront ? 2.4 : 1.85);
        this.vehicle.setWheelSideFrictionStiffness(i, w.isFront ? 1.25 : 0.96);
      }

      // 4. Create sleeping dynamic traffic cones & water barriers
      this.buildDynamicProps(rapier, world);

      // 5. Execute 60 silent physics pre-settle steps before Frame 0 (AGENTS.md §1.2)
      this.preSettle(60);
      this.syncVisuals(0);
    } else {
      this.engineMode = 'JS-SAFE';
      this.fallbackReason = fallbackReason;
      this.pureTs = new PureTsVehicleSimulation(layout, spline, heroCar, props, this.telemetry);
    }
  }

  static async create(
    layout: LayoutConfig,
    spline: TrackSpline,
    heroCar: LoadedHeroCar,
    props: InstancedCorridorSystem
  ): Promise<VehiclePhysicsWorld> {
    const { rapier, reason } = await tryInitRapier();
    if (rapier) {
      try {
        const world = new rapier.World({ x: 0, y: -9.81, z: 0 });
        world.timestep = FIXED_DT;
        return new VehiclePhysicsWorld(rapier, world, null, layout, spline, heroCar, props);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.info(`[HK Night Racer] Switching to Pure-TS 60Hz JS-SAFE physics (${msg})`);
        return new VehiclePhysicsWorld(
          null,
          null,
          `Rapier3D world setup failed: ${msg}`,
          layout,
          spline,
          heroCar,
          props
        );
      }
    }

    console.info(
      `[HK Night Racer] WASM physics unavailable; running Pure-TS 60Hz JS-SAFE mode (${reason ?? 'fallback'}).`
    );
    return new VehiclePhysicsWorld(null, null, reason, layout, spline, heroCar, props);
  }

  private buildTrackStaticCollider(rapier: RapierModule, world: RAPIER_NS.World): void {
    const samples = this.spline.samples;
    const n = samples.length;
    const halfW = this.spline.halfWidth; // 6.5m
    const curbW = this.layout.track.curb.width_m; // 0.45m
    const curbH = this.layout.track.curb.height_m; // 0.15m
    const wallX = halfW + curbW + 0.30; // 7.25m smooth corridor barrier
    const wallH = 4.6;

    const profile: Array<[number, number]> = [
      [-wallX, wallH],
      [-wallX, curbH],
      [-(halfW + 0.04), curbH],
      [-halfW, 0.0],
      [halfW, 0.0],
      [halfW + 0.04, curbH],
      [wallX, curbH],
      [wallX, wallH],
    ];
    const pCount = profile.length;

    const vertices = new Float32Array(n * pCount * 3);
    for (let i = 0; i < n; i++) {
      const s = samples[i];
      for (let k = 0; k < pCount; k++) {
        const [lat, dy] = profile[k];
        const base = (i * pCount + k) * 3;
        vertices[base] = s.point.x + s.rightH.x * lat;
        vertices[base + 1] = s.point.y + dy;
        vertices[base + 2] = s.point.z + s.rightH.z * lat;
      }
    }

    const indices = new Uint32Array(n * (pCount - 1) * 6);
    let ptr = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      for (let k = 0; k < pCount - 1; k++) {
        const a = i * pCount + k;
        const b = i * pCount + k + 1;
        const c = j * pCount + k + 1;
        const d = j * pCount + k;
        indices[ptr++] = a;
        indices[ptr++] = b;
        indices[ptr++] = c;
        indices[ptr++] = a;
        indices[ptr++] = c;
        indices[ptr++] = d;
      }
    }

    const staticBody = world.createRigidBody(rapier.RigidBodyDesc.fixed());
    const trimeshDesc = rapier.ColliderDesc.trimesh(vertices, indices)
      .setFriction(1.0)
      .setRestitution(0.04);
    const col = world.createCollider(trimeshDesc, staticBody);
    this.staticColliderHandles.add(col.handle);
  }

  private buildDynamicProps(rapier: RapierModule, world: RAPIER_NS.World): void {
    const coneCfg = this.layout.dynamic_props.traffic_cones;
    const coneHalfH = coneCfg.height_m * 0.5;
    const coneR = coneCfg.base_width_m * 0.45;
    for (const inst of coneCfg.instances) {
      const body = world.createRigidBody(
        rapier.RigidBodyDesc.dynamic()
          .setTranslation(inst.position[0], inst.position[1] + coneHalfH + 0.02, inst.position[2])
          .setLinearDamping(0.45)
          .setAngularDamping(0.6)
          .setCanSleep(true)
      );
      world.createCollider(
        rapier.ColliderDesc.cylinder(coneHalfH, coneR)
          .setMass(coneCfg.mass_kg)
          .setFriction(0.65)
          .setRestitution(0.22),
        body
      );
      this.coneBodies.push({
        body,
        spawnPos: [inst.position[0], inst.position[1] + coneHalfH + 0.01, inst.position[2]],
        spawnYaw: 0,
        halfHeight: coneHalfH,
      });
    }

    const wbCfg = this.layout.dynamic_props.water_barriers;
    const [w, h, d] = wbCfg.size_m;
    for (const inst of wbCfg.instances) {
      const yaw = inst.yaw_rad ?? 0;
      const body = world.createRigidBody(
        rapier.RigidBodyDesc.dynamic()
          .setTranslation(inst.position[0], inst.position[1] + h * 0.5 + 0.02, inst.position[2])
          .setRotation({ x: 0, y: Math.sin(yaw * 0.5), z: 0, w: Math.cos(yaw * 0.5) })
          .setLinearDamping(0.6)
          .setAngularDamping(0.85)
          .setCanSleep(true)
      );
      world.createCollider(
        rapier.ColliderDesc.cuboid(w * 0.5, h * 0.5, d * 0.5)
          .setMass(wbCfg.mass_kg)
          .setFriction(0.75)
          .setRestitution(0.12),
        body
      );
      this.barrierBodies.push({
        body,
        spawnPos: [inst.position[0], inst.position[1] + h * 0.5 + 0.01, inst.position[2]],
        spawnYaw: yaw,
        halfHeight: h * 0.5,
      });
    }
  }

  private preSettle(steps: number): void {
    if (!this.world || !this.vehicle || !this.chassisBody) return;
    for (let i = 0; i < 4; i++) {
      this.vehicle.setWheelEngineForce(i, 0);
      this.vehicle.setWheelBrake(i, 45);
      this.vehicle.setWheelSteering(i, 0);
    }
    for (let s = 0; s < steps; s++) {
      this.vehicle.updateVehicle(FIXED_DT);
      this.world.step();
    }
    this.chassisBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.chassisBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
    for (const p of this.coneBodies) {
      p.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
      p.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
      p.body.sleep();
    }
    for (const p of this.barrierBodies) {
      p.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
      p.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
      p.body.sleep();
    }
    this.prevSpeedMs = 0;

    // Seed Frame 0 telemetry immediately after silent pre-settle
    const p = this.chassisBody.translation();
    const q = this.chassisBody.rotation();
    this.telemetry.position.set(p.x, p.y, p.z);
    this.telemetry.quaternion.set(q.x, q.y, q.z, q.w);
    this.telemetry.forward.set(0, 0, 1).applyQuaternion(this.telemetry.quaternion);
    this.telemetry.yawRad = Math.atan2(this.telemetry.forward.x, this.telemetry.forward.z);
  }

  resetVehicle(toSpawn = true): void {
    if (this.pureTs) {
      this.pureTs.resetVehicle(toSpawn);
      return;
    }
    if (!this.chassisBody) return;

    const spawn = this.layout.hero_car.spawn;
    let tx = spawn.position[0];
    let ty = spawn.position[1] + 0.44;
    let tz = spawn.position[2];
    let yaw = Math.atan2(spawn.facing_direction[0], spawn.facing_direction[2]);

    if (!toSpawn) {
      const cur = this.chassisBody.translation();
      let bestIdx = 0;
      let bestDistSq = Infinity;
      for (let i = 0; i < this.spline.samples.length; i++) {
        const p = this.spline.samples[i].point;
        const dSq = (cur.x - p.x) ** 2 + (cur.z - p.z) ** 2;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = i;
        }
      }
      const s = this.spline.samples[bestIdx];
      tx = s.point.x;
      ty = s.point.y + 0.46;
      tz = s.point.z;
      yaw = Math.atan2(s.forwardH.x, s.forwardH.z);
    }

    const half = yaw * 0.5;
    this.chassisBody.setTranslation({ x: tx, y: ty, z: tz }, true);
    this.chassisBody.setRotation({ x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) }, true);
    this.chassisBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.chassisBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.currentSteer = 0;
    this.prevSpeedMs = 0;

    if (toSpawn) {
      for (const p of this.coneBodies) {
        p.body.setTranslation({ x: p.spawnPos[0], y: p.spawnPos[1], z: p.spawnPos[2] }, false);
        p.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, false);
        p.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
        p.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
        p.body.sleep();
      }
      for (const p of this.barrierBodies) {
        const hy = p.spawnYaw * 0.5;
        p.body.setTranslation({ x: p.spawnPos[0], y: p.spawnPos[1], z: p.spawnPos[2] }, false);
        p.body.setRotation({ x: 0, y: Math.sin(hy), z: 0, w: Math.cos(hy) }, false);
        p.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
        p.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
        p.body.sleep();
      }
    }
  }

  /** Engine-agnostic velocity setter for deterministic testHooks.triggerAction. */
  setLinearVelocity(vx: number, vy: number, vz: number): void {
    if (this.pureTs) {
      this.pureTs.setLinearVelocity(vx, vy, vz);
      return;
    }
    if (this.chassisBody) {
      this.chassisBody.setLinvel({ x: vx, y: vy, z: vz }, true);
    }
  }

  /** Engine-agnostic anti-wall-clipping camera raycast (Rapier trimesh in WASM, spline corridor in JS-SAFE). */
  castCameraRay(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number
  ): number | null {
    if (this.pureTs) {
      return this.pureTs.castCameraRay(ox, oy, oz, dx, dy, dz, maxDist);
    }
    if (!this.world || !this.chassisBody || !this.rapierRayScratch) return null;

    this.rapierRayScratch.origin.x = ox;
    this.rapierRayScratch.origin.y = oy;
    this.rapierRayScratch.origin.z = oz;
    this.rapierRayScratch.dir.x = dx;
    this.rapierRayScratch.dir.y = dy;
    this.rapierRayScratch.dir.z = dz;

    const hit = this.world.castRay(
      this.rapierRayScratch,
      maxDist,
      true,
      undefined,
      undefined,
      undefined,
      this.chassisBody,
      this.staticColliderFilter
    );
    return hit ? hit.timeOfImpact : null;
  }

  /** Helper for deterministic testHooks.triggerAction('smash_bollard') */
  launchTowardNearestCone(): void {
    if (this.pureTs) {
      this.pureTs.launchTowardNearestCone();
      return;
    }
    if (!this.chassisBody) return;
    const cone = this.coneBodies[0];
    if (!cone) return;
    const cp = cone.body.translation();
    this.chassisBody.setTranslation({ x: cp.x - 1.2, y: cp.y + 0.35, z: cp.z - 14.0 }, true);
    this.chassisBody.setRotation({ x: 0, y: 0.04, z: 0, w: 0.9992 }, true);
    this.chassisBody.setLinvel({ x: 1.5, y: 0, z: 28.0 }, true);
    this.chassisBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  /** Live tuning setter for ?debug=1 Tweakpane & data/tuning.json. */
  applyTuning(suspensionStiffness: number, frontFrictionSlip: number, rearFrictionSlip: number): void {
    if (this.pureTs) {
      this.pureTs.applyTuning(suspensionStiffness, frontFrictionSlip, rearFrictionSlip);
      return;
    }
    if (Number.isFinite(suspensionStiffness)) {
      this.suspensionStiffness = Math.min(70, Math.max(18, suspensionStiffness));
      if (this.vehicle) {
        for (let i = 0; i < 4; i++) {
          this.vehicle.setWheelSuspensionStiffness(i, this.suspensionStiffness);
        }
      }
    }
    if (Number.isFinite(frontFrictionSlip)) {
      this.frontFrictionSlip = Math.min(4.0, Math.max(1.0, frontFrictionSlip));
    }
    if (Number.isFinite(rearFrictionSlip)) {
      this.rearFrictionSlip = Math.min(3.5, Math.max(0.7, rearFrictionSlip));
    }
  }

  step(input: DriveInputState): void {
    if (this.pureTs) {
      this.pureTs.step(input);
      return;
    }
    if (!this.world || !this.chassisBody || !this.vehicle) return;

    if (input.resetRequested) {
      this.resetVehicle(false);
    }

    const r = this.chassisBody.rotation();
    this.tmpQuat.set(r.x, r.y, r.z, r.w);
    this.tmpFwd.set(0, 0, 1).applyQuaternion(this.tmpQuat);
    this.tmpRight.set(1, 0, 0).applyQuaternion(this.tmpQuat); // +X = left in +Z-forward frame

    const lv = this.chassisBody.linvel();
    this.tmpVel.set(lv.x, lv.y, lv.z);
    const signedForward = this.tmpVel.dot(this.tmpFwd);
    const lateralVel = this.tmpVel.dot(this.tmpRight);
    const speedMs = Math.hypot(lv.x, lv.z);
    const speedKmh = speedMs * 3.6;

    // Speed-sensitive steering (full 0.44 rad at low speed -> crisp 0.16 rad at 200 km/h)
    const speedNorm = Math.min(1, speedKmh / 205);
    const maxSteer = 0.44 - speedNorm * 0.28;
    const targetSteer = input.steer * maxSteer;
    const steerRate = input.steer !== 0 ? 7.5 : 10.0;
    this.currentSteer += (targetSteer - this.currentSteer) * Math.min(1, steerRate * FIXED_DT);

    // AWD Huracán LP610-4 torque curve calibrated to 192–204 km/h top speed
    const topSpeedMs = 58.5; // ~210 km/h ceiling
    const powerFade = Math.max(0, 1 - Math.pow(Math.max(0, signedForward) / topSpeedMs, 2.4));
    const maxTotalForce = 28000;

    let engineForceF = 0;
    let engineForceR = 0;
    let brakeForceF = 0;
    let brakeForceR = 0;
    let brakingVisual = 0;

    if (input.throttle > 0) {
      const totalF = input.throttle * maxTotalForce * powerFade;
      engineForceF = totalF * 0.18; // 36% front across 2 wheels
      engineForceR = totalF * 0.32; // 64% rear across 2 wheels
    }

    if (input.brake > 0) {
      if (signedForward > 1.5) {
        brakeForceF = 110 * input.brake;
        brakeForceR = 82 * input.brake;
        brakingVisual = input.brake;
      } else {
        const revFade = Math.max(0, 1 - Math.max(0, -signedForward) / 14.0);
        engineForceF = -2600 * input.brake * revFade;
        engineForceR = -3800 * input.brake * revFade;
        brakingVisual = 0.45;
      }
    }

    // Handbrake drift control: lowers rear frictionSlip proportionally for smooth wide drift angles
    const rearFriction = input.handbrake
      ? Math.min(0.90, this.rearFrictionSlip * 0.49)
      : this.rearFrictionSlip;
    const rearSideStiff = input.handbrake ? 0.58 : 0.96;
    if (input.handbrake) {
      brakeForceR = Math.max(brakeForceR, 58);
      brakingVisual = Math.max(brakingVisual, 0.85);
    }

    this.vehicle.setWheelSteering(0, this.currentSteer);
    this.vehicle.setWheelSteering(1, this.currentSteer);
    this.vehicle.setWheelEngineForce(0, engineForceF);
    this.vehicle.setWheelEngineForce(1, engineForceF);
    this.vehicle.setWheelEngineForce(2, engineForceR);
    this.vehicle.setWheelEngineForce(3, engineForceR);

    this.vehicle.setWheelBrake(0, brakeForceF);
    this.vehicle.setWheelBrake(1, brakeForceF);
    this.vehicle.setWheelBrake(2, brakeForceR);
    this.vehicle.setWheelBrake(3, brakeForceR);

    this.vehicle.setWheelFrictionSlip(0, this.frontFrictionSlip);
    this.vehicle.setWheelFrictionSlip(1, this.frontFrictionSlip);
    this.vehicle.setWheelFrictionSlip(2, rearFriction);
    this.vehicle.setWheelFrictionSlip(3, rearFriction);
    this.vehicle.setWheelSideFrictionStiffness(2, rearSideStiff);
    this.vehicle.setWheelSideFrictionStiffness(3, rearSideStiff);

    // Aerodynamic downforce + quadratic drag via single-step impulse
    if (speedMs > 1.0) {
      const dragForce = 0.65 * speedMs * speedMs;
      const downForce = 1.25 * speedMs * speedMs;
      const invSpeed = 1 / speedMs;
      this.chassisBody.applyImpulse(
        {
          x: -lv.x * invSpeed * dragForce * FIXED_DT,
          y: -downForce * FIXED_DT,
          z: -lv.z * invSpeed * dragForce * FIXED_DT,
        },
        true
      );
    }

    // Subtle counter-steer stabilization during high-speed drifts
    const av = this.chassisBody.angvel();
    if (input.handbrake && Math.abs(input.steer) > 0.1 && speedKmh > 35) {
      this.chassisBody.applyTorqueImpulse({ x: 0, y: input.steer * 145 * FIXED_DT, z: 0 }, true);
    } else if (Math.abs(av.y) > 0.05 && speedKmh > 30) {
      this.chassisBody.applyTorqueImpulse({ x: 0, y: -av.y * 280 * FIXED_DT, z: 0 }, true);
    }

    // Step Rapier vehicle & world at fixed 60Hz
    this.vehicle.updateVehicle(FIXED_DT);
    this.world.step();

    // Clamp dynamic prop speeds <= 14 m/s to prevent wall tunneling
    this.clampPropGroup(this.coneBodies);
    this.clampPropGroup(this.barrierBodies);

    // Compute wheel spin + collision speed-delta for 40ms micro-hitstop & Foley
    const lvAfter = this.chassisBody.linvel();
    const speedAfter = Math.hypot(lvAfter.x, lvAfter.z);
    const dv = Math.max(0, this.prevSpeedMs - speedAfter);
    this.prevSpeedMs = speedAfter;

    this.hitstopCooldown = Math.max(0, this.hitstopCooldown - FIXED_DT);
    let impactIntensity = 0;
    let hitstopTriggered = false;
    if (dv > 3.6 && input.brake < 0.5 && this.hitstopCooldown <= 0) {
      impactIntensity = Math.min(1, (dv - 3.0) / 14.0);
      hitstopTriggered = impactIntensity > 0.22;
      this.hitstopCooldown = 0.35;
    }

    for (let i = 0; i < 4; i++) {
      const locked = input.handbrake && i >= 2;
      if (!locked) {
        this.wheelSpin[i] += (signedForward * FIXED_DT) / WHEEL_SPECS[i].radius;
      }
    }

    // Update telemetry (zero allocations)
    const p = this.chassisBody.translation();
    const q = this.chassisBody.rotation();
    this.telemetry.position.set(p.x, p.y, p.z);
    this.telemetry.quaternion.set(q.x, q.y, q.z, q.w);
    this.telemetry.forward.set(0, 0, 1).applyQuaternion(this.telemetry.quaternion);
    this.telemetry.yawRad = Math.atan2(this.telemetry.forward.x, this.telemetry.forward.z);
    this.telemetry.speedMs = speedAfter;
    this.telemetry.speedKmh = speedAfter * 3.6;
    this.telemetry.signedForwardMs = signedForward;
    this.telemetry.lateralSlipMs = lateralVel;
    this.telemetry.drifting = speedKmh > 38 && (Math.abs(lateralVel) > 3.2 || input.handbrake);
    this.telemetry.braking = brakingVisual;
    this.telemetry.throttle = input.throttle;
    this.telemetry.impactIntensity = impactIntensity;
    this.telemetry.hitstopTriggered = hitstopTriggered;

    // 7-speed Huracán DCT gear + RPM mapping
    const kmh = this.telemetry.speedKmh;
    if (signedForward < -0.5) {
      this.telemetry.gear = 'R';
      this.telemetry.rpmRatio = Math.min(0.85, 0.2 + kmh / 45);
    } else if (kmh < 2) {
      this.telemetry.gear = 'N';
      this.telemetry.rpmRatio = 0.14 + input.throttle * 0.25;
    } else {
      const gearBounds = this.gearBounds;
      let g = 1;
      while (g < 7 && kmh > gearBounds[g]) g++;
      const lo = gearBounds[g - 1];
      const hi = gearBounds[g];
      this.telemetry.gear = `${g}`;
      this.telemetry.rpmRatio = Math.min(1.0, 0.28 + ((kmh - lo) / Math.max(1, hi - lo)) * 0.72);
    }
  }

  private clampPropGroup(list: DynamicPropBody[]): void {
    const maxSq = MAX_PROP_SPEED * MAX_PROP_SPEED;
    for (let i = 0; i < list.length; i++) {
      const b = list[i].body;
      if (b.isSleeping()) continue;
      const v = b.linvel();
      const sq = v.x * v.x + v.y * v.y + v.z * v.z;
      if (sq > maxSq) {
        const scale = MAX_PROP_SPEED / Math.sqrt(sq);
        b.setLinvel({ x: v.x * scale, y: v.y * scale, z: v.z * scale }, true);
      }
    }
  }

  /** Synchronizes hero car chassis, 4 wheels, taillight emissive, and dynamic cones/barriers to Three.js. */
  syncVisuals(alpha: number): void {
    if (this.pureTs) {
      this.pureTs.syncVisuals(alpha);
      return;
    }
    if (!this.chassisBody || !this.vehicle) return;

    const p = this.chassisBody.translation();
    const q = this.chassisBody.rotation();

    this.heroCar.root.position.set(p.x, p.y, p.z);
    this.heroCar.root.quaternion.set(q.x, q.y, q.z, q.w);
    this.heroCar.chassisBody.position.set(0, -0.375, 0);

    const wheelNodes = this.wheelNodes;
    for (let i = 0; i < 4; i++) {
      const spec = WHEEL_SPECS[i];
      const suspLen = this.vehicle.wheelSuspensionLength(i) ?? 0.30;
      const localY = spec.y - suspLen;
      const steerAngle = spec.isFront ? this.currentSteer : 0;

      const wn = wheelNodes[i];
      wn.position.set(spec.x, localY, spec.z);
      this.tmpSteerQuat.setFromAxisAngle(this.axisY, steerAngle);
      this.tmpSpinQuat.setFromAxisAngle(this.axisX, this.wheelSpin[i]);
      this.tmpWheelQuat.copy(this.tmpSteerQuat).multiply(this.tmpSpinQuat);
      wn.quaternion.copy(this.tmpWheelQuat);
    }

    if (this.heroCar.taillightMaterial) {
      this.heroCar.taillightMaterial.emissiveIntensity =
        this.heroCar.baseTaillightEmissive + this.telemetry.braking * 2.4;
    }

    let conesDirty = false;
    for (let i = 0; i < this.coneBodies.length; i++) {
      const cb = this.coneBodies[i].body;
      const cp = cb.translation();
      const cq = cb.rotation();
      this.tmpPos.set(cp.x, cp.y, cp.z);
      this.tmpQuat.set(cq.x, cq.y, cq.z, cq.w);
      this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.props.coneMesh.setMatrixAt(i, this.tmpMat4);
      conesDirty = true;
    }
    if (conesDirty) {
      this.props.coneMesh.instanceMatrix.needsUpdate = true;
    }

    let barriersDirty = false;
    for (let i = 0; i < this.barrierBodies.length; i++) {
      const bb = this.barrierBodies[i].body;
      const bp = bb.translation();
      const bq = bb.rotation();
      this.tmpPos.set(bp.x, bp.y, bp.z);
      this.tmpQuat.set(bq.x, bq.y, bq.z, bq.w);
      this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.props.barrierMesh.setMatrixAt(i, this.tmpMat4);
      barriersDirty = true;
    }
    if (barriersDirty) {
      this.props.barrierMesh.instanceMatrix.needsUpdate = true;
    }
  }
}
