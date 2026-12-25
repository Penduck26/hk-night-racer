import * as THREE from 'three/webgpu';
import type { LayoutConfig } from '../core/layoutTypes';
import type { DriveInputState } from '../controls/input';
import type { LoadedHeroCar } from '../world/assets';
import type { InstancedCorridorSystem } from '../world/instancedProps';
import type { TrackProjection, TrackSpline } from '../world/trackSpline';
import { FIXED_DT, WHEEL_SPECS, type VehicleTelemetry } from './vehicleTypes';

const MAX_PROP_SPEED = 14.0; // m/s cap to prevent dynamic props tunneling through walls
const CAR_HALF_WIDTH = 0.98;
const CAR_HALF_LENGTH = 2.15;
const REST_CHASSIS_HEIGHT = 0.376;
const REST_SUSPENSION_LEN = 0.285;
const GRAVITY = 9.81;

interface PureTsPropState {
  posX: number;
  posY: number;
  posZ: number;
  velX: number;
  velY: number;
  velZ: number;
  yaw: number;
  pitch: number;
  roll: number;
  angVelX: number;
  angVelY: number;
  angVelZ: number;
  spawnPos: [number, number, number];
  spawnYaw: number;
  radius: number;
  halfHeight: number;
  mass: number;
  sleeping: boolean;
}

/**
 * Pure-TypeScript 60Hz 4-Wheel Sports Car Physics Engine (Zero-WASM Safe Mode).
 * Activated automatically whenever Rapier3D WASM is blocked by strict CSP (e.g. preview sandboxes)
 * or fails/times out during initialization. Implements the exact same telemetry, visual sync,
 * drift physics, spline curb/wall containment, and dynamic cone/barrier collision contract.
 */
export class PureTsVehicleSimulation {
  private readonly layout: LayoutConfig;
  private readonly spline: TrackSpline;
  private readonly heroCar: LoadedHeroCar;
  private readonly props: InstancedCorridorSystem;
  private readonly telemetry: VehicleTelemetry;

  private readonly cones: PureTsPropState[] = [];
  private readonly barriers: PureTsPropState[] = [];

  // Chassis kinematic & dynamic state
  private posX = 0;
  private posY = REST_CHASSIS_HEIGHT;
  private posZ = 0;
  private velX = 0;
  private velY = 0;
  private velZ = 0;
  private yaw = 0;
  private yawRate = 0;

  // Spring-damper suspension & body attitude (pitch, roll, heave)
  private pitch = 0;
  private pitchVel = 0;
  private roll = 0;
  private rollVel = 0;
  private heave = 0;
  private heaveVel = 0;
  private prevSignedFwd = 0;
  private prevLatVel = 0;

  private currentSteer = 0;
  private readonly wheelSpin = new Float32Array(4);
  private readonly wheelSuspLen = new Float32Array(4);
  private prevSpeedMs = 0;
  private hitstopCooldown = 0;

  // Tunable vehicle parameters (synced with data/tuning.json & ?debug=1 Tweakpane)
  private suspensionStiffness = 38.0;
  private frontFrictionSlip = 2.4;
  private rearFrictionSlip = 1.85;

  private readonly wallX: number;
  private readonly curbW: number;
  private readonly curbH: number;
  private readonly maxCarLat: number;

  // Pre-allocated scratch objects (AGENTS.md §1.3 Iron Law #4: zero per-frame allocations!)
  private readonly projScratch: TrackProjection = {
    sampleIndex: 0,
    arcLength: 0,
    progress: 0,
    zone: 'zone1_tunnel',
    zoneLabel: '',
    inTunnel: false,
    roadY: 0,
    lateralOffset: 0,
    tangentX: 0,
    tangentZ: 1,
    nearestX: 0,
    nearestZ: 0,
  };
  private readonly propProjScratch: TrackProjection = {
    sampleIndex: 0,
    arcLength: 0,
    progress: 0,
    zone: 'zone1_tunnel',
    zoneLabel: '',
    inTunnel: false,
    roadY: 0,
    lateralOffset: 0,
    tangentX: 0,
    tangentZ: 1,
    nearestX: 0,
    nearestZ: 0,
  };
  private readonly camProjScratch: TrackProjection = {
    sampleIndex: 0,
    arcLength: 0,
    progress: 0,
    zone: 'zone1_tunnel',
    zoneLabel: '',
    inTunnel: false,
    roadY: 0,
    lateralOffset: 0,
    tangentX: 0,
    tangentZ: 1,
    nearestX: 0,
    nearestZ: 0,
  };

  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpScale = new THREE.Vector3(1, 1, 1);
  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly tmpWheelQuat = new THREE.Quaternion();
  private readonly tmpSteerQuat = new THREE.Quaternion();
  private readonly tmpSpinQuat = new THREE.Quaternion();
  private readonly axisY = new THREE.Vector3(0, 1, 0);
  private readonly axisX = new THREE.Vector3(1, 0, 0);
  private readonly wheelNodes: THREE.Group[];
  private readonly gearBounds = [0, 44, 78, 112, 146, 176, 200, 235];

  constructor(
    layout: LayoutConfig,
    spline: TrackSpline,
    heroCar: LoadedHeroCar,
    props: InstancedCorridorSystem,
    telemetry: VehicleTelemetry
  ) {
    this.layout = layout;
    this.spline = spline;
    this.heroCar = heroCar;
    this.props = props;
    this.telemetry = telemetry;
    this.wheelNodes = [
      heroCar.wheels.fl,
      heroCar.wheels.fr,
      heroCar.wheels.rl,
      heroCar.wheels.rr,
    ];

    this.curbW = layout.track.curb.width_m;
    this.curbH = layout.track.curb.height_m;
    this.wallX = spline.halfWidth + this.curbW + 0.3;
    this.maxCarLat = this.wallX - CAR_HALF_WIDTH;

    for (let i = 0; i < 4; i++) {
      this.wheelSuspLen[i] = REST_SUSPENSION_LEN;
    }

    this.initDynamicProps();
    this.resetVehicle(true);

    // Execute 60 silent physics pre-settle steps before Frame 0 (AGENTS.md §1.2)
    const neutralInput: DriveInputState = {
      throttle: 0,
      brake: 0.4,
      steer: 0,
      handbrake: false,
      resetRequested: false,
    };
    for (let s = 0; s < 60; s++) {
      this.step(neutralInput);
    }
    this.velX = 0;
    this.velY = 0;
    this.velZ = 0;
    this.yawRate = 0;
    this.prevSpeedMs = 0;
    this.prevSignedFwd = 0;
    this.prevLatVel = 0;
    this.telemetry.speedMs = 0;
    this.telemetry.speedKmh = 0;
    this.telemetry.braking = 0;
    this.telemetry.impactIntensity = 0;
    this.telemetry.hitstopTriggered = false;
    this.syncVisuals(0);
  }

  private initDynamicProps(): void {
    const coneCfg = this.layout.dynamic_props.traffic_cones;
    const coneHalfH = coneCfg.height_m * 0.5;
    const coneRadius = coneCfg.base_width_m * 0.5;
    for (const inst of coneCfg.instances) {
      const sy = inst.position[1] + coneHalfH + 0.01;
      this.cones.push({
        posX: inst.position[0],
        posY: sy,
        posZ: inst.position[2],
        velX: 0,
        velY: 0,
        velZ: 0,
        yaw: 0,
        pitch: 0,
        roll: 0,
        angVelX: 0,
        angVelY: 0,
        angVelZ: 0,
        spawnPos: [inst.position[0], sy, inst.position[2]],
        spawnYaw: 0,
        radius: Math.max(0.28, coneRadius),
        halfHeight: coneHalfH,
        mass: Math.max(1.0, coneCfg.mass_kg),
        sleeping: true,
      });
    }

    const wbCfg = this.layout.dynamic_props.water_barriers;
    const [w, h, d] = wbCfg.size_m;
    const wbRadius = Math.hypot(w * 0.42, d * 0.42);
    for (const inst of wbCfg.instances) {
      const yaw = inst.yaw_rad ?? 0;
      const sy = inst.position[1] + h * 0.5 + 0.01;
      this.barriers.push({
        posX: inst.position[0],
        posY: sy,
        posZ: inst.position[2],
        velX: 0,
        velY: 0,
        velZ: 0,
        yaw,
        pitch: 0,
        roll: 0,
        angVelX: 0,
        angVelY: 0,
        angVelZ: 0,
        spawnPos: [inst.position[0], sy, inst.position[2]],
        spawnYaw: yaw,
        radius: wbRadius,
        halfHeight: h * 0.5,
        mass: Math.max(20.0, wbCfg.mass_kg),
        sleeping: true,
      });
    }
  }

  private sampleInterpolatedRoadY(x: number, z: number, proj: TrackProjection): number {
    this.spline.project(x, z, proj);
    const samples = this.spline.samples;
    const n = samples.length;
    const cur = samples[proj.sampleIndex];
    const dx = x - cur.point.x;
    const dz = z - cur.point.z;
    const along = dx * cur.forwardH.x + dz * cur.forwardH.z;
    if (along >= 0) {
      const next = samples[(proj.sampleIndex + 1) % n];
      const segLen = Math.max(0.01, Math.hypot(next.point.x - cur.point.x, next.point.z - cur.point.z));
      const t = Math.min(1, Math.max(0, along / segLen));
      return cur.point.y + (next.point.y - cur.point.y) * t;
    } else {
      const prev = samples[(proj.sampleIndex - 1 + n) % n];
      const segLen = Math.max(0.01, Math.hypot(cur.point.x - prev.point.x, cur.point.z - prev.point.z));
      const t = Math.min(1, Math.max(0, -along / segLen));
      return cur.point.y + (prev.point.y - cur.point.y) * t;
    }
  }

  resetVehicle(toSpawn = true): void {
    const spawn = this.layout.hero_car.spawn;
    let tx = spawn.position[0];
    let ty = spawn.position[1] + REST_CHASSIS_HEIGHT;
    let tz = spawn.position[2];
    let nextYaw = Math.atan2(spawn.facing_direction[0], spawn.facing_direction[2]);

    if (!toSpawn) {
      this.spline.project(this.posX, this.posZ, this.projScratch);
      const s = this.spline.samples[this.projScratch.sampleIndex];
      tx = s.point.x;
      ty = s.point.y + REST_CHASSIS_HEIGHT;
      tz = s.point.z;
      nextYaw = Math.atan2(s.forwardH.x, s.forwardH.z);
    }

    this.posX = tx;
    this.posY = ty;
    this.posZ = tz;
    this.velX = 0;
    this.velY = 0;
    this.velZ = 0;
    this.yaw = nextYaw;
    this.yawRate = 0;
    this.pitch = 0;
    this.pitchVel = 0;
    this.roll = 0;
    this.rollVel = 0;
    this.heave = 0;
    this.heaveVel = 0;
    this.currentSteer = 0;
    this.prevSpeedMs = 0;
    this.prevSignedFwd = 0;
    this.prevLatVel = 0;

    if (toSpawn) {
      for (let i = 0; i < this.cones.length; i++) {
        this.resetProp(this.cones[i]);
      }
      for (let i = 0; i < this.barriers.length; i++) {
        this.resetProp(this.barriers[i]);
      }
    }
  }

  private resetProp(p: PureTsPropState): void {
    p.posX = p.spawnPos[0];
    p.posY = p.spawnPos[1];
    p.posZ = p.spawnPos[2];
    p.velX = 0;
    p.velY = 0;
    p.velZ = 0;
    p.yaw = p.spawnYaw;
    p.pitch = 0;
    p.roll = 0;
    p.angVelX = 0;
    p.angVelY = 0;
    p.angVelZ = 0;
    p.sleeping = true;
  }

  setLinearVelocity(vx: number, vy: number, vz: number): void {
    this.velX = Number.isFinite(vx) ? vx : 0;
    this.velY = Number.isFinite(vy) ? vy : 0;
    this.velZ = Number.isFinite(vz) ? vz : 0;
    this.prevSpeedMs = Math.hypot(this.velX, this.velZ);
  }

  launchTowardNearestCone(): void {
    const cone = this.cones[0];
    if (!cone) return;
    this.posX = cone.posX - 1.2;
    this.posY = cone.posY - cone.halfHeight + REST_CHASSIS_HEIGHT;
    this.posZ = cone.posZ - 14.0;
    this.yaw = 0.08;
    this.yawRate = 0;
    this.velX = 1.5;
    this.velY = 0;
    this.velZ = 28.0;
    this.prevSpeedMs = Math.hypot(this.velX, this.velZ);
  }

  applyTuning(suspensionStiffness: number, frontFrictionSlip: number, rearFrictionSlip: number): void {
    if (Number.isFinite(suspensionStiffness)) {
      this.suspensionStiffness = Math.min(70, Math.max(18, suspensionStiffness));
    }
    if (Number.isFinite(frontFrictionSlip)) {
      this.frontFrictionSlip = Math.min(4.0, Math.max(1.0, frontFrictionSlip));
    }
    if (Number.isFinite(rearFrictionSlip)) {
      this.rearFrictionSlip = Math.min(3.5, Math.max(0.7, rearFrictionSlip));
    }
  }

  /**
   * Analytic spline corridor wall & tunnel ceiling raycast for anti-wall-clipping camera.
   * Zero allocations, zero WASM dependencies.
   */
  castCameraRay(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number
  ): number | null {
    const steps = 8;
    const safeWallLat = this.wallX - 0.35;
    for (let i = 1; i <= steps; i++) {
      const dist = (maxDist * i) / steps;
      const px = ox + dx * dist;
      const py = oy + dy * dist;
      const pz = oz + dz * dist;
      this.spline.project(px, pz, this.camProjScratch);
      if (Math.abs(this.camProjScratch.lateralOffset) > safeWallLat) {
        return Math.max(0.6, dist - maxDist / steps);
      }
      if (py < this.camProjScratch.roadY + 0.35) {
        return Math.max(0.6, dist - maxDist / steps);
      }
      if (this.camProjScratch.inTunnel && py > this.camProjScratch.roadY + 5.8) {
        return Math.max(0.6, dist - maxDist / steps);
      }
    }
    return null;
  }

  step(input: DriveInputState): void {
    if (input.resetRequested) {
      this.resetVehicle(false);
    }

    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    // +Z forward = (sinY, 0, cosY); +X left = (cosY, 0, -sinY)
    const fwdX = sinY;
    const fwdZ = cosY;
    const leftX = cosY;
    const leftZ = -sinY;

    let vFwd = this.velX * fwdX + this.velZ * fwdZ;
    let vLat = this.velX * leftX + this.velZ * leftZ;
    const speedBefore = Math.hypot(this.velX, this.velZ);
    const speedKmh = speedBefore * 3.6;

    // Speed-sensitive steering (0.44 rad low speed -> 0.16 rad at 205 km/h)
    const speedNorm = Math.min(1, speedKmh / 205);
    const maxSteer = 0.44 - speedNorm * 0.28;
    const targetSteer = input.steer * maxSteer;
    const steerRate = input.steer !== 0 ? 7.5 : 10.0;
    this.currentSteer += (targetSteer - this.currentSteer) * Math.min(1, steerRate * FIXED_DT);

    // AWD Huracán LP610-4 longitudinal dynamics (~196 km/h top speed)
    const topSpeedMs = 55.6; // ~200 km/h ceiling (~195 km/h steady equilibrium with aero drag)
    const powerFade = Math.max(0, 1 - Math.pow(Math.max(0, vFwd) / topSpeedMs, 2.35));
    const maxAccel = 17.8; // ~0-100 km/h in ~3.0s, brisk responsive launch

    let accelFwd = 0;
    let brakingVisual = 0;

    if (input.throttle > 0) {
      accelFwd += input.throttle * maxAccel * powerFade;
    }

    if (input.brake > 0) {
      if (vFwd > 1.5) {
        accelFwd -= 24.0 * input.brake;
        brakingVisual = input.brake;
      } else {
        const revFade = Math.max(0, 1 - Math.max(0, -vFwd) / 14.0);
        accelFwd -= 7.2 * input.brake * revFade;
        brakingVisual = 0.45;
      }
    }

    if (input.handbrake) {
      brakingVisual = Math.max(brakingVisual, 0.85);
      if (vFwd > 1.0) {
        accelFwd -= 5.8;
      } else if (vFwd < -1.0) {
        accelFwd += 5.8;
      }
    }

    // Rolling resistance + aerodynamic quadratic drag
    const rollingDrag = vFwd * 0.08;
    const aeroDrag = 0.00052 * vFwd * Math.abs(vFwd);
    vFwd += (accelFwd - rollingDrag - aeroDrag) * FIXED_DT;

    // Stop creeping near zero when no input
    if (input.throttle === 0 && input.brake === 0 && Math.abs(vFwd) < 0.18 && Math.abs(vLat) < 0.18) {
      vFwd *= 0.82;
      vLat *= 0.82;
    }

    // Lateral slip & drift dynamics with handbrake Space slip + self-aligning restoring torque
    const wheelbase = 2.62;
    const rearGripScale = Math.max(0.7, this.rearFrictionSlip) / 1.85;
    const frontGripScale = Math.max(1.0, this.frontFrictionSlip) / 2.4;

    const absFwd = Math.abs(vFwd);
    const steerSign = vFwd >= -0.25 ? 1 : -1;
    const kinematicYawRate =
      absFwd > 0.4
        ? (Math.tan(this.currentSteer) * Math.min(absFwd, 46.0) / wheelbase) * steerSign * (0.72 + 0.28 * frontGripScale)
        : 0;

    const driftingInput = input.handbrake && speedBefore > 8.0;
    let targetYawRate = kinematicYawRate;
    if (driftingInput && Math.abs(input.steer) > 0.08) {
      // Handbrake kicks tail out for authentic wide 35°-55° drift slip angles
      targetYawRate = kinematicYawRate * 1.42 + input.steer * 0.72;
    }

    // Self-aligning counter-steer stabilizing torque prevents uncontrollable 360 spinouts
    const slipAngle = absFwd > 1.5 ? Math.atan2(vLat, Math.max(2.0, absFwd)) : 0;
    const restoringYaw = -slipAngle * (driftingInput ? 1.15 : 2.35);
    const yawResp = driftingInput ? 6.2 : 9.8;
    this.yawRate += ((targetYawRate + restoringYaw) - this.yawRate) * Math.min(1, yawResp * FIXED_DT);
    this.yawRate = Math.max(-2.65, Math.min(2.65, this.yawRate));

    // Rotate velocity into new heading frame -> creates natural lateral drift velocity!
    const dYaw = this.yawRate * FIXED_DT;
    this.yaw += dYaw;
    const cosD = Math.cos(dYaw);
    const sinD = Math.sin(dYaw);
    const nextFwd = vFwd * cosD + vLat * sinD;
    const nextLat = -vFwd * sinD + vLat * cosD;
    vFwd = nextFwd;
    vLat = nextLat;

    // Apply Pacejka-lite lateral tire friction (low rear grip under handbrake allows sustained drift)
    const latDamping = driftingInput
      ? 1.55 * rearGripScale
      : (5.6 * rearGripScale + 2.2 * frontGripScale) * 0.78;
    const latDecay = Math.exp(-latDamping * FIXED_DT);
    vLat *= latDecay;

    // Gentle drift bleed of forward energy when sliding sideways
    if (Math.abs(vLat) > 2.0) {
      vFwd *= Math.exp(-Math.min(0.45, Math.abs(vLat) * 0.024) * FIXED_DT);
    }

    // Reconstruct world velocity
    const nSinY = Math.sin(this.yaw);
    const nCosY = Math.cos(this.yaw);
    this.velX = vFwd * nSinY + vLat * nCosY;
    this.velZ = vFwd * nCosY - vLat * nSinY;

    // Integrate world XZ position
    this.posX += this.velX * FIXED_DT;
    this.posZ += this.velZ * FIXED_DT;

    // TrackSpline road elevation, beveled curbs & containment wall collision
    const roadY = this.sampleInterpolatedRoadY(this.posX, this.posZ, this.projScratch);
    const sample = this.spline.samples[this.projScratch.sampleIndex];
    const latOff = this.projScratch.lateralOffset;
    const absLat = Math.abs(latOff);

    // Beveled curb lift feedback when tires ride up onto 0.15m HK curb
    let curbLift = 0;
    if (absLat > this.spline.halfWidth - 0.65) {
      const curbT = Math.min(1, Math.max(0, (absLat - (this.spline.halfWidth - 0.65)) / (this.curbW + 0.4)));
      curbLift = this.curbH * curbT * 0.65;
    }

    // Precise corridor wall constraint & tangential bounce (zero wall penetration / zero out-of-bounds)
    let wallImpactDv = 0;
    if (absLat > this.maxCarLat) {
      const sign = latOff >= 0 ? 1 : -1;
      const penetration = absLat - this.maxCarLat;
      // Outward wall normal points along sign * rightH
      const outNX = sample.rightH.x * sign;
      const outNZ = sample.rightH.z * sign;

      this.posX -= outNX * penetration;
      this.posZ -= outNZ * penetration;

      const vIntoWall = this.velX * outNX + this.velZ * outNZ;
      if (vIntoWall > 0) {
        // Tangential vector along track
        const tanX = sample.forwardH.x;
        const tanZ = sample.forwardH.z;
        const vTan = this.velX * tanX + this.velZ * tanZ;

        // Low restitution bounce + smooth tangential wall scrape
        const bounceOut = -vIntoWall * 0.16;
        const scrapeTan = vTan * 0.90;
        this.velX = tanX * scrapeTan + outNX * bounceOut;
        this.velZ = tanZ * scrapeTan + outNZ * bounceOut;

        wallImpactDv = vIntoWall * 0.92;
        // Gently align yaw toward wall tangent so car slides out cleanly instead of sticking nose-first
        const trackYaw = Math.atan2(tanX, tanZ);
        let yawDiff = trackYaw - this.yaw;
        while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
        while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
        this.yaw += yawDiff * 0.14;
        this.yawRate *= 0.45;
      }
    }

    // Dynamic cones & water barriers simplified rigid-body collisions
    const propImpactDv = this.stepDynamicProps();

    // Spring-damper body pitch, roll, and heave driven by longitudinal/lateral acceleration & curbs
    const newVFwd = this.velX * nSinY + this.velZ * nCosY;
    const newVLat = this.velX * nCosY - this.velZ * nSinY;
    const aFwd = Math.max(-28, Math.min(28, (newVFwd - this.prevSignedFwd) / FIXED_DT));
    const aLat = Math.max(-28, Math.min(28, (newVLat - this.prevLatVel) / FIXED_DT));
    this.prevSignedFwd = newVFwd;
    this.prevLatVel = newVLat;

    const stiffScale = this.suspensionStiffness / 38.0;
    const targetPitch = Math.max(-0.045, Math.min(0.055, -aFwd * 0.0022 / stiffScale));
    const targetRoll = Math.max(-0.075, Math.min(0.075, -aLat * 0.0030 / stiffScale));
    const targetHeave = curbLift;

    const kSpring = 52.0 * stiffScale;
    const cDamp = 10.5 * Math.sqrt(stiffScale);
    this.pitchVel += ((targetPitch - this.pitch) * kSpring - this.pitchVel * cDamp) * FIXED_DT;
    this.pitch += this.pitchVel * FIXED_DT;

    this.rollVel += ((targetRoll - this.roll) * kSpring - this.rollVel * cDamp) * FIXED_DT;
    this.roll += this.rollVel * FIXED_DT;

    this.heaveVel += ((targetHeave - this.heave) * (kSpring * 1.4) - this.heaveVel * (cDamp * 1.15)) * FIXED_DT;
    this.heave += this.heaveVel * FIXED_DT;

    this.posY = roadY + REST_CHASSIS_HEIGHT + this.heave;

    // Independent 4-wheel suspension lengths & rolling spins
    for (let i = 0; i < 4; i++) {
      const w = WHEEL_SPECS[i];
      const pitchOff = w.z * this.pitch;
      const rollOff = -w.x * this.roll;
      const curbSide = (latOff > 0 && w.x < 0) || (latOff < 0 && w.x > 0) ? curbLift * 0.45 : 0;
      const len = REST_SUSPENSION_LEN - this.heave * 0.35 + pitchOff + rollOff - curbSide;
      this.wheelSuspLen[i] = Math.max(0.14, Math.min(0.36, len));

      const locked = input.handbrake && i >= 2;
      if (!locked) {
        this.wheelSpin[i] += (newVFwd * FIXED_DT) / w.radius;
      }
    }

    // Impact intensity & 40ms micro-hitstop trigger (matching Rapier thresholds)
    const speedAfter = Math.hypot(this.velX, this.velZ);
    const speedDelta = Math.max(0, this.prevSpeedMs - speedAfter);
    const combinedDv = Math.max(speedDelta, wallImpactDv, propImpactDv);
    this.prevSpeedMs = speedAfter;

    this.hitstopCooldown = Math.max(0, this.hitstopCooldown - FIXED_DT);
    let impactIntensity = 0;
    let hitstopTriggered = false;
    if (combinedDv > 3.6 && input.brake < 0.5 && this.hitstopCooldown <= 0) {
      impactIntensity = Math.min(1, (combinedDv - 3.0) / 14.0);
      hitstopTriggered = impactIntensity > 0.22;
      this.hitstopCooldown = 0.35;
    }

    // Compose chassis orientation quaternion (YXZ: Yaw -> Pitch -> Roll, zero allocations)
    this.tmpEuler.set(this.pitch, this.yaw, this.roll, 'YXZ');
    this.tmpQuat.setFromEuler(this.tmpEuler);

    // Update shared VehicleTelemetry struct (zero allocations)
    this.telemetry.position.set(this.posX, this.posY, this.posZ);
    this.telemetry.quaternion.copy(this.tmpQuat);
    this.telemetry.forward.set(0, 0, 1).applyQuaternion(this.tmpQuat);
    this.telemetry.yawRad = Math.atan2(this.telemetry.forward.x, this.telemetry.forward.z);
    this.telemetry.speedMs = speedAfter;
    this.telemetry.speedKmh = speedAfter * 3.6;
    this.telemetry.signedForwardMs = newVFwd;
    this.telemetry.lateralSlipMs = newVLat;
    this.telemetry.drifting =
      this.telemetry.speedKmh > 38 && (Math.abs(newVLat) > 3.2 || input.handbrake);
    this.telemetry.braking = brakingVisual;
    this.telemetry.throttle = input.throttle;
    this.telemetry.impactIntensity = impactIntensity;
    this.telemetry.hitstopTriggered = hitstopTriggered;

    // 7-speed Huracán DCT gear + RPM mapping (identical to Rapier path)
    const kmh = this.telemetry.speedKmh;
    if (newVFwd < -0.5) {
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

  private stepDynamicProps(): number {
    let maxImpact = 0;
    const imp1 = this.stepPropList(this.cones, 0.04);
    const imp2 = this.stepPropList(this.barriers, 0.28);
    if (imp1 > maxImpact) maxImpact = imp1;
    if (imp2 > maxImpact) maxImpact = imp2;
    return maxImpact;
  }

  private stepPropList(list: PureTsPropState[], carMassRatio: number): number {
    let maxImpact = 0;
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const carSpeed = Math.hypot(this.velX, this.velZ);

    for (let i = 0; i < list.length; i++) {
      const p = list[i];

      // Car vs prop oriented-box proximity check
      const rx = p.posX - this.posX;
      const rz = p.posZ - this.posZ;
      const distSq = rx * rx + rz * rz;
      const boundR = CAR_HALF_LENGTH + p.radius + 0.35;

      if (distSq < boundR * boundR) {
        // Transform prop center into car local XZ frame
        const localZ = rx * sinY + rz * cosY;
        const localX = rx * cosY - rz * sinY;
        const clampedX = Math.max(-CAR_HALF_WIDTH, Math.min(CAR_HALF_WIDTH, localX));
        const clampedZ = Math.max(-CAR_HALF_LENGTH, Math.min(CAR_HALF_LENGTH, localZ));
        const diffX = localX - clampedX;
        const diffZ = localZ - clampedZ;
        const hitDistSq = diffX * diffX + diffZ * diffZ;

        if (hitDistSq < p.radius * p.radius) {
          p.sleeping = false;
          const hitDist = Math.sqrt(Math.max(1e-6, hitDistSq));
          let pushLocalX = diffX / hitDist;
          let pushLocalZ = diffZ / hitDist;
          if (hitDist < 0.01) {
            pushLocalX = localX >= 0 ? 1 : -1;
            pushLocalZ = 0.4;
          }
          const overlap = p.radius - hitDist + 0.06;
          const pushWorldX = pushLocalX * cosY + pushLocalZ * sinY;
          const pushWorldZ = -pushLocalX * sinY + pushLocalZ * cosY;

          p.posX += pushWorldX * overlap;
          p.posZ += pushWorldZ * overlap;

          // Launch velocity proportional to car velocity + outward kick, capped at MAX_PROP_SPEED
          const launchBoost = Math.max(3.5, carSpeed * 1.15);
          p.velX = this.velX * 0.78 + pushWorldX * launchBoost * 0.48;
          p.velZ = this.velZ * 0.78 + pushWorldZ * launchBoost * 0.48;
          p.velY = Math.min(5.2, 1.4 + carSpeed * 0.14);

          p.angVelX = (pushWorldZ >= 0 ? 1 : -1) * Math.min(9.5, 2.5 + carSpeed * 0.28);
          p.angVelY = (localX >= 0 ? 1 : -1) * Math.min(8.5, 2.0 + carSpeed * 0.22);
          p.angVelZ = (pushWorldX >= 0 ? -1 : 1) * Math.min(9.5, 2.5 + carSpeed * 0.28);

          // Heavy water barriers slow the car slightly and trigger collision feedback
          if (carMassRatio > 0.1 && carSpeed > 3.0) {
            const slowdown = Math.min(0.22, carMassRatio * 0.55);
            this.velX *= 1 - slowdown;
            this.velZ *= 1 - slowdown;
            const impactDv = carSpeed * slowdown * 2.2;
            if (impactDv > maxImpact) maxImpact = impactDv;
          }
        }
      }

      if (p.sleeping) continue;

      // Clamp prop speed <= MAX_PROP_SPEED (14 m/s) to prevent wall tunneling
      const spdSq = p.velX * p.velX + p.velY * p.velY + p.velZ * p.velZ;
      if (spdSq > MAX_PROP_SPEED * MAX_PROP_SPEED) {
        const s = MAX_PROP_SPEED / Math.sqrt(spdSq);
        p.velX *= s;
        p.velY *= s;
        p.velZ *= s;
      }

      // Gravity + integration
      p.velY -= GRAVITY * FIXED_DT;
      p.posX += p.velX * FIXED_DT;
      p.posY += p.velY * FIXED_DT;
      p.posZ += p.velZ * FIXED_DT;

      p.pitch += p.angVelX * FIXED_DT;
      p.yaw += p.angVelY * FIXED_DT;
      p.roll += p.angVelZ * FIXED_DT;

      // Ground bounce + corridor wall containment
      this.spline.project(p.posX, p.posZ, this.propProjScratch);
      const floorY = this.propProjScratch.roadY + p.halfHeight * 0.72;
      if (p.posY < floorY) {
        p.posY = floorY;
        if (p.velY < -1.0) {
          p.velY = -p.velY * 0.26;
        } else {
          p.velY = 0;
        }
        // Road sliding friction
        p.velX *= 0.91;
        p.velZ *= 0.91;
        p.angVelX *= 0.88;
        p.angVelY *= 0.88;
        p.angVelZ *= 0.88;
      } else {
        p.velX *= 0.985;
        p.velZ *= 0.985;
        p.angVelX *= 0.97;
        p.angVelY *= 0.97;
        p.angVelZ *= 0.97;
      }

      // Corridor wall bounce for props
      const maxPropLat = this.wallX - p.radius;
      if (Math.abs(this.propProjScratch.lateralOffset) > maxPropLat) {
        const sign = this.propProjScratch.lateralOffset >= 0 ? 1 : -1;
        const s = this.spline.samples[this.propProjScratch.sampleIndex];
        const pen = Math.abs(this.propProjScratch.lateralOffset) - maxPropLat;
        p.posX -= s.rightH.x * sign * pen;
        p.posZ -= s.rightH.z * sign * pen;
        const vn = p.velX * s.rightH.x * sign + p.velZ * s.rightH.z * sign;
        if (vn > 0) {
          p.velX -= s.rightH.x * sign * vn * 1.35;
          p.velZ -= s.rightH.z * sign * vn * 1.35;
        }
      }

      // Put settled prop back to sleep
      const linE = p.velX * p.velX + p.velY * p.velY + p.velZ * p.velZ;
      const angE = p.angVelX * p.angVelX + p.angVelY * p.angVelY + p.angVelZ * p.angVelZ;
      if (p.posY <= floorY + 0.02 && linE < 0.015 && angE < 0.04) {
        p.velX = 0;
        p.velY = 0;
        p.velZ = 0;
        p.angVelX = 0;
        p.angVelY = 0;
        p.angVelZ = 0;
        p.sleeping = true;
      }
    }

    return maxImpact;
  }

  syncVisuals(_alpha: number): void {
    this.heroCar.root.position.set(this.posX, this.posY, this.posZ);
    this.heroCar.root.quaternion.copy(this.telemetry.quaternion);
    this.heroCar.chassisBody.position.set(0, -0.375, 0);

    const wheelNodes = this.wheelNodes;
    for (let i = 0; i < 4; i++) {
      const spec = WHEEL_SPECS[i];
      const localY = spec.y - this.wheelSuspLen[i];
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

    // Sync instanced traffic cones
    if (this.cones.length > 0) {
      for (let i = 0; i < this.cones.length; i++) {
        const p = this.cones[i];
        this.tmpPos.set(p.posX, p.posY, p.posZ);
        this.tmpEuler.set(p.pitch, p.yaw, p.roll, 'YXZ');
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.props.coneMesh.setMatrixAt(i, this.tmpMat4);
      }
      this.props.coneMesh.instanceMatrix.needsUpdate = true;
    }

    // Sync instanced water barriers
    if (this.barriers.length > 0) {
      for (let i = 0; i < this.barriers.length; i++) {
        const p = this.barriers[i];
        this.tmpPos.set(p.posX, p.posY, p.posZ);
        this.tmpEuler.set(p.pitch, p.yaw, p.roll, 'YXZ');
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.props.barrierMesh.setMatrixAt(i, this.tmpMat4);
      }
      this.props.barrierMesh.instanceMatrix.needsUpdate = true;
    }
  }
}
