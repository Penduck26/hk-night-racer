import * as THREE from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';
import type { VehiclePhysicsWorld, VehicleTelemetry } from '../physics/vehiclePhysics';

export class ChaseCameraController {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly currentPos = new THREE.Vector3();
  private readonly currentLook = new THREE.Vector3();
  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredLook = new THREE.Vector3();
  private readonly rayDir = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);

  private initialized = false;
  private currentFov = 52;
  private baseFollowDist = 4.65;
  private shakeTimer = 0;
  private shakeStrength = 0;

  // Manual override for deterministic QA / testHooks.setCameraPose
  private manualOverride = false;

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
  }

  setBaseFollowDistance(dist: number): void {
    if (Number.isFinite(dist)) {
      this.baseFollowDist = Math.min(7.5, Math.max(3.0, dist));
    }
  }

  triggerImpactShake(intensity: number): void {
    this.shakeStrength = Math.max(this.shakeStrength, Math.min(1, intensity));
    this.shakeTimer = 0.24;
  }

  setManualPose(
    pos: [number, number, number],
    target: [number, number, number],
    fovDeg?: number
  ): void {
    this.manualOverride = true;
    this.camera.position.set(pos[0], pos[1], pos[2]);
    this.camera.lookAt(target[0], target[1], target[2]);
    if (typeof fovDeg === 'number' && Number.isFinite(fovDeg)) {
      this.camera.fov = fovDeg;
      this.camera.updateProjectionMatrix();
    }
  }

  clearManualPose(): void {
    this.manualOverride = false;
    this.initialized = false;
  }

  /**
   * Low-angle widebody rear chase spring camera aligned to refs/06 & refs/07:
   * - FOV smoothly sweeps 52° -> 66° under acceleration
   * - Anti-wall-clipping raycast against Rapier static track colliders
   * - Zero per-frame allocations
   */
  update(
    dt: number,
    telemetry: VehicleTelemetry,
    physics: VehiclePhysicsWorld,
    elapsed: number
  ): void {
    if (this.manualOverride) return;

    const pos = telemetry.position;
    const fwd = telemetry.forward;
    const speedNorm = Math.min(1, telemetry.speedKmh / 205);

    // Portrait mobile framing automatically widens FOV and pulls slightly back so the supercar & 3-lane road never feel cropped
    const aspect = this.camera.aspect || 1.77;
    const isPortrait = aspect < 1.0;
    const portraitDistBoost = isPortrait ? 1.15 : 0.0;
    const portraitHeightBoost = isPortrait ? 0.28 : 0.0;
    const portraitFovBoost = isPortrait ? Math.min(15, (1.0 - aspect) * 26) : 0.0;

    // refs/06 & refs/07 low-angle widebody rear framing (~1.32m height, ~4.65m behind car)
    const followDist = this.baseFollowDist + portraitDistBoost + speedNorm * 0.45;
    const followHeight = 1.32 + portraitHeightBoost + speedNorm * 0.12;

    this.desiredPos.set(
      pos.x - fwd.x * followDist,
      pos.y + followHeight,
      pos.z - fwd.z * followDist
    );

    // Anti-wall-clipping raycast from car roof toward desired camera position
    const rayOriginX = pos.x;
    const rayOriginY = pos.y + 0.95;
    const rayOriginZ = pos.z;
    this.rayDir.set(
      this.desiredPos.x - rayOriginX,
      this.desiredPos.y - rayOriginY,
      this.desiredPos.z - rayOriginZ
    );
    const rayLen = this.rayDir.length();
    if (rayLen > 0.25) {
      this.rayDir.multiplyScalar(1 / rayLen);
      const ray = new RAPIER.Ray(
        { x: rayOriginX, y: rayOriginY, z: rayOriginZ },
        { x: this.rayDir.x, y: this.rayDir.y, z: this.rayDir.z }
      );
      const hit = physics.world.castRay(
        ray,
        rayLen,
        true,
        undefined,
        undefined,
        undefined,
        physics.chassisBody,
        (col) => physics.staticColliderHandles.has(col.handle)
      );
      if (hit && hit.timeOfImpact > 0.5 && hit.timeOfImpact < rayLen) {
        const safeDist = Math.max(1.8, hit.timeOfImpact - 0.35);
        this.desiredPos.set(
          rayOriginX + this.rayDir.x * safeDist,
          rayOriginY + this.rayDir.y * safeDist,
          rayOriginZ + this.rayDir.z * safeDist
        );
      }
    }

    // Look slightly ahead of the car hood so oncoming gantries/skyline frame heroically
    this.desiredLook.set(
      pos.x + fwd.x * 5.2,
      pos.y + 0.85,
      pos.z + fwd.z * 5.2
    );

    if (!this.initialized) {
      this.currentPos.copy(this.desiredPos);
      this.currentLook.copy(this.desiredLook);
      this.initialized = true;
    } else {
      const posStiffness = 1 - Math.exp(-10.5 * dt);
      const lookStiffness = 1 - Math.exp(-14.0 * dt);
      this.currentPos.lerp(this.desiredPos, posStiffness);
      this.currentLook.lerp(this.desiredLook, lookStiffness);
    }

    // Deterministic impact shake driven by shared elapsed clock
    let shakeX = 0;
    let shakeY = 0;
    if (this.shakeTimer > 0) {
      this.shakeTimer = Math.max(0, this.shakeTimer - dt);
      const decay = (this.shakeTimer / 0.24) * this.shakeStrength;
      shakeX = Math.sin(elapsed * 95.0) * 0.14 * decay;
      shakeY = Math.cos(elapsed * 123.0) * 0.11 * decay;
    } else {
      this.shakeStrength = 0;
    }

    this.camera.position.set(
      this.currentPos.x + shakeX,
      this.currentPos.y + shakeY,
      this.currentPos.z
    );
    this.camera.up.copy(this.up);
    this.camera.lookAt(this.currentLook);

    // Acceleration FOV sweep: 52° -> 66° (+ automatic portrait boost)
    const targetFov = 52 + portraitFovBoost + speedNorm * 14;
    const fovLerp = 1 - Math.exp(-6.5 * dt);
    const nextFov = this.currentFov + (targetFov - this.currentFov) * fovLerp;
    if (Math.abs(nextFov - this.currentFov) > 0.01) {
      this.currentFov = nextFov;
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }
  }
}
