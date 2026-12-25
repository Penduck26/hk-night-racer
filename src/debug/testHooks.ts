import type { LayoutConfig } from '../core/layoutTypes';
import type { SeededRNG } from '../core/rng';
import type { SimulationClock } from '../core/clock';
import type { InputController } from '../controls/input';
import type { VehiclePhysicsWorld } from '../physics/vehiclePhysics';
import type { ChaseCameraController } from '../camera/chaseCamera';
import type { EngineRenderContext } from '../engine/renderer';
import type { TrackProjection } from '../world/trackSpline';

export type TestActionName = 'drift_burst' | 'hard_brake' | 'smash_bollard';

export interface GameMetricsSnapshot {
  runId: string;
  seed: number;
  backend: 'WebGPU' | 'WebGL2';
  physicsEngine: 'WASM' | 'JS-SAFE';
  physicsFallbackReason: string | null;
  qualityMode: string;
  qualityTier: string;
  vfxDrawCalls: number;
  elapsed: number;
  fps: number;
  drawCalls: number;
  triangles: number;
  pointLightCount: number;
  heroCarTris: number;
  trackTris: number;
  speedKmh: number;
  zone: string;
  inTunnel: boolean;
  lateralOffset: number;
  carPos: [number, number, number];
  drifting: boolean;
}

export interface ThreeGameTestHooks {
  readonly runId: string;
  setSeed: (seed: number) => void;
  stepFrames: (count: number, dt?: number) => void;
  setCameraPose: (
    pos: [number, number, number],
    target: [number, number, number],
    fovDeg?: number
  ) => void;
  clearCameraPose: () => void;
  setQaCamera: (qaId: string) => boolean;
  triggerAction: (action: TestActionName) => void;
  getMetrics: () => GameMetricsSnapshot;
}

declare global {
  interface Window {
    __THREE_GAME_TEST_HOOKS__?: ThreeGameTestHooks;
  }
}

export interface TestHooksContext {
  layout: LayoutConfig;
  rng: SeededRNG;
  clock: SimulationClock;
  input: InputController;
  physics: VehiclePhysicsWorld;
  chaseCamera: ChaseCameraController;
  engine: EngineRenderContext;
  heroCarTris: number;
  trackTris: number;
  getVfxDrawCalls: () => number;
  onDriftBurstVfx?: () => void;
  getProjection: () => TrackProjection;
  getFps: () => number;
  stepManualFrame: (dt: number) => void;
}

export function installTestHooks(ctx: TestHooksContext): ThreeGameTestHooks {
  let currentSeed = 20260852;
  const runId = `hk-night-racer-csp3m-${currentSeed}`;

  const countPointLights = (): number => {
    let count = 0;
    ctx.engine.scene.traverse((obj) => {
      if ((obj as { isPointLight?: boolean }).isPointLight) {
        count++;
      }
    });
    return count;
  };

  const hooks: ThreeGameTestHooks = {
    runId,

    setSeed(seed: number): void {
      currentSeed = seed >>> 0;
      ctx.rng.setSeed(currentSeed);
    },

    stepFrames(count: number, dt = 1 / 60): void {
      const steps = Math.max(0, Math.min(600, Math.floor(count)));
      const stepDt = Number.isFinite(dt) && dt > 0 ? dt : 1 / 60;
      for (let i = 0; i < steps; i++) {
        ctx.stepManualFrame(stepDt);
      }
      ctx.engine.render();
    },

    setCameraPose(
      pos: [number, number, number],
      target: [number, number, number],
      fovDeg?: number
    ): void {
      ctx.chaseCamera.setManualPose(pos, target, fovDeg);
      ctx.engine.render();
    },

    clearCameraPose(): void {
      ctx.chaseCamera.clearManualPose();
    },

    setQaCamera(qaId: string): boolean {
      const found = ctx.layout.qa_cameras.find((c) => c.id === qaId);
      if (!found) return false;
      ctx.chaseCamera.setManualPose(found.position, found.target, found.fov_deg);
      ctx.engine.render();
      return true;
    },

    triggerAction(action: TestActionName): void {
      if (action === 'drift_burst') {
        // Accelerate into a high-speed controlled handbrake slide + dramatic exhaust backfire pop
        const fwd = ctx.physics.telemetry.forward;
        ctx.physics.setLinearVelocity(fwd.x * 36, 0, fwd.z * 36);
        ctx.input.setOverride({ throttle: 1, brake: 0, steer: 0.85, handbrake: true }, 1.2);
        ctx.onDriftBurstVfx?.();
      } else if (action === 'hard_brake') {
        const fwd = ctx.physics.telemetry.forward;
        ctx.physics.setLinearVelocity(fwd.x * 32, 0, fwd.z * 32);
        ctx.input.setOverride({ throttle: 0, brake: 1, steer: 0, handbrake: false }, 1.0);
      } else if (action === 'smash_bollard') {
        ctx.physics.launchTowardNearestCone();
        ctx.input.setOverride({ throttle: 1, brake: 0, steer: 0.08, handbrake: false }, 1.0);
      }
    },

    getMetrics(): GameMetricsSnapshot {
      const info = ctx.engine.renderer.info.render as {
        drawCalls?: number;
        calls: number;
        triangles: number;
      };
      const t = ctx.physics.telemetry;
      const proj = ctx.getProjection();
      return {
        runId,
        seed: currentSeed,
        backend: ctx.engine.backendName,
        physicsEngine: ctx.physics.engineMode,
        physicsFallbackReason: ctx.physics.fallbackReason,
        qualityMode: ctx.engine.getQualityMode(),
        qualityTier: ctx.engine.getQualityPreset().tier,
        vfxDrawCalls: ctx.getVfxDrawCalls(),
        elapsed: Number(ctx.clock.time.toFixed(3)),
        fps: Number(ctx.getFps().toFixed(1)),
        drawCalls: info.drawCalls ?? info.calls,
        triangles: info.triangles,
        pointLightCount: countPointLights(),
        heroCarTris: ctx.heroCarTris,
        trackTris: ctx.trackTris,
        speedKmh: Number(t.speedKmh.toFixed(1)),
        zone: proj.zone,
        inTunnel: proj.inTunnel,
        lateralOffset: Number(proj.lateralOffset.toFixed(2)),
        carPos: [
          Number(t.position.x.toFixed(2)),
          Number(t.position.y.toFixed(2)),
          Number(t.position.z.toFixed(2)),
        ],
        drifting: t.drifting,
      };
    },
  };

  window.__THREE_GAME_TEST_HOOKS__ = hooks;
  return hooks;
}
