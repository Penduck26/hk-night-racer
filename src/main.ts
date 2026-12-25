import layoutJson from '../data/layout.json';
import type { LayoutConfig } from './core/layoutTypes';
import { SeededRNG } from './core/rng';
import { SimulationClock } from './core/clock';
import {
  loadTuningJson,
  uCarBraking,
  uCarForward,
  uCarPos,
  uWetness,
  type QualityMode,
  type TuningParams,
} from './core/quality';
import { createWebGPUEngine } from './engine/renderer';
import { TrackSpline, type TrackProjection } from './world/trackSpline';
import { loadAllModels } from './world/assets';
import { buildInstancedCorridor } from './world/instancedProps';
import { buildHongKongDecals } from './world/hkDecals';
import { buildWetAsphaltRibbon } from './lookdev/wetAsphalt';
import { upgradeHeroCarLookDev } from './lookdev/heroCarMaterials';
import { buildZone2StonewallPom } from './lookdev/stonewallPom';
import { buildSoftLightHaze } from './lookdev/lightHaze';
import { NightRacerVfxSystem } from './vfx/vfxSystem';
import { InputController, type DriveInputState } from './controls/input';
import { FIXED_DT, VehiclePhysicsWorld } from './physics/vehiclePhysics';
import { ChaseCameraController } from './camera/chaseCamera';
import { EngineAudioSystem } from './audio/engineAudio';
import { RaceHud, type HudTelemetry } from './ui/hud';
import { installTestHooks } from './debug/testHooks';
import { maybeMountTuningPanel } from './debug/tuningPanel';

const HITSTOP_DURATION_SEC = 0.04; // 40ms collision micro-hitstop
const QUALITY_CYCLE: QualityMode[] = ['auto', 'high', 'med', 'low'];

function showFatalLoadingError(stage: string, err: unknown): void {
  const detail =
    err instanceof Error ? `${err.message}${err.stack ? `\n\n${err.stack}` : ''}` : String(err);
  const statusEl = document.getElementById('loading-status');
  const errEl = document.getElementById('loading-error');
  const overlayEl = document.getElementById('loading-overlay');
  if (overlayEl) {
    overlayEl.classList.remove('fade-out');
  }
  if (statusEl) {
    statusEl.textContent = `載入失敗 (${stage})`;
  }
  if (errEl) {
    errEl.textContent = `[${stage}]\n${detail}`;
    errEl.classList.remove('hidden');
  }
  console.error(`[HK Night Racer] Fatal error during "${stage}":`, err);
}

let activeStage = 'Bootstrap';

async function bootstrap(): Promise<void> {
  activeStage = 'init';
  let gameplayReady = false;

  window.addEventListener('error', (ev) => {
    if (!gameplayReady) {
      showFatalLoadingError(activeStage, ev.error || ev.message || 'Unknown window error');
    }
  });
  window.addEventListener('unhandledrejection', (ev) => {
    if (!gameplayReady) {
      showFatalLoadingError(activeStage, ev.reason || 'Unhandled promise rejection');
    }
  });

  const layout = layoutJson as unknown as LayoutConfig;
  const rng = new SeededRNG(20260852);
  const clock = new SimulationClock();
  const spline = new TrackSpline(layout);
  const hud = new RaceHud(layout, spline);

  activeStage = 'Tuning & Renderer Init';
  hud.setLoading(15, 'Initializing Three.js WebGPU / AgX RenderPipeline...');
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const [engine, tuning] = await Promise.all([
    createWebGPUEngine(canvas, 'auto'),
    loadTuningJson(),
  ]);

  activeStage = 'GLB Models';
  const { track: trackAsset, heroCar: heroCarAsset } = await loadAllModels((pct, msg) => {
    hud.setLoading(pct, msg);
  });
  engine.scene.add(trackAsset.root);
  engine.scene.add(heroCarAsset.root);

  activeStage = 'Instanced Corridor & HK Decals';
  hud.setLoading(64, 'Building GPU InstancedMesh corridor & 4-zone HK decals...');
  const instancedCorridor = buildInstancedCorridor(engine.scene, layout, spline, rng);
  const hkDecals = buildHongKongDecals(engine.scene, layout, spline, rng);
  clock.register(instancedCorridor.skyLasers);
  clock.register(hkDecals.animated);

  activeStage = 'Rainy-Night LookDev & AAA VFX';
  hud.setLoading(74, 'Compiling wet-asphalt TSL, granite POM, hero paint & rain VFX...');
  buildWetAsphaltRibbon(engine.scene, spline);
  upgradeHeroCarLookDev(heroCarAsset);
  buildZone2StonewallPom(engine.scene, layout, spline, rng);
  buildSoftLightHaze(engine.scene, layout, spline);

  const vfx = new NightRacerVfxSystem(engine.scene, rng);
  clock.register(vfx);

  activeStage = 'Rapier3D 60Hz Vehicle Physics';
  hud.setLoading(84, 'Running 60-step Rapier 4-wheel silent pre-settle...');
  const physics = await VehiclePhysicsWorld.create(
    layout,
    spline,
    heroCarAsset,
    instancedCorridor
  );

  const chaseCamera = new ChaseCameraController(engine.camera);
  const audio = new EngineAudioSystem();
  const input = new InputController({
    onUserInteract: () => audio.unlock(),
    onMuteToggle: () => audio.toggleMute(),
  });

  // Apply data/tuning.json parameters cleanly across LookDev, Post, Physics & Camera
  const applyTuningParams = (p: TuningParams): void => {
    engine.setExposure(p.exposure);
    uWetness.value = p.uWetness;
    engine.setBloomParams(p.bloomThreshold, p.bloomStrength);
    physics.applyTuning(p.suspensionStiffness, p.frontFrictionSlip, p.rearFrictionSlip);
    chaseCamera.setBaseFollowDistance(p.cameraDistance);
  };
  applyTuningParams(tuning);

  // Sync adaptive 3-tier quality preset (Desktop High / Balanced / Mobile) to VFX + HUD button
  const syncQualityUi = (): void => {
    const mode = engine.getQualityMode();
    const preset = engine.getQualityPreset();
    vfx.applyQualityPreset(preset);
    const label = mode === 'auto' ? `AUTO · ${preset.label}` : preset.label;
    hud.setQualityLabel(label);
  };
  syncQualityUi();

  hud.bindQualityToggle(() => {
    audio.unlock();
    const curIdx = QUALITY_CYCLE.indexOf(engine.getQualityMode());
    const nextMode = QUALITY_CYCLE[(curIdx + 1) % QUALITY_CYCLE.length];
    engine.setQualityMode(nextMode);
    syncQualityUi();
  });

  // Optional ?debug=1 live Tweakpane panel
  void maybeMountTuningPanel(tuning, {
    onChange: (next) => applyTuningParams(next),
  });

  // Pre-allocated scratch structs for zero-GC per-frame update loop (AGENTS.md §1.3 Law #4)
  const inputScratch: DriveInputState = {
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
    resetRequested: false,
  };
  const projScratch: TrackProjection = {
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
  const hudScratch: HudTelemetry = {
    speedKmh: 0,
    rpmRatio: 0.14,
    gear: 'N',
    drifting: false,
    zone: 'zone1_tunnel',
    zoneLabel: '',
    carX: 0,
    carZ: 0,
    carYaw: 0,
    lapTimeSec: 0,
    bestLapSec: null,
    fps: 60,
    drawCalls: 0,
    backendName: engine.backendName,
  };

  // Lap tracking state across the 1.485 km loop
  let lapTimeSec = 0;
  let bestLapSec: number | null = null;
  let passedMidpoint = false;
  let prevProgress = 0;

  // Timing, FPS & 40ms micro-hitstop state
  let accumulator = 0;
  let hitstopRemaining = 0;
  let smoothedFps = 60;
  let lastNow = performance.now();

  // Initial Frame 0 projection, lighting, shared LookDev uniforms & camera alignment
  spline.project(physics.telemetry.position.x, physics.telemetry.position.z, projScratch);
  prevProgress = projScratch.progress;
  uCarPos.value.copy(physics.telemetry.position);
  uCarForward.value.copy(physics.telemetry.forward);
  uCarBraking.value = 0;
  engine.updateLightingForCar(
    physics.telemetry.position,
    physics.telemetry.forward,
    projScratch.zone,
    0
  );
  chaseCamera.update(FIXED_DT, physics.telemetry, physics, clock.time);
  vfx.update(FIXED_DT, physics.telemetry, projScratch, engine.camera);

  const stepSimulation = (dt: number): void => {
    const clampedDt = Math.min(0.1, Math.max(0, dt));

    if (hitstopRemaining > 0) {
      hitstopRemaining = Math.max(0, hitstopRemaining - clampedDt);
      chaseCamera.update(clampedDt, physics.telemetry, physics, clock.time);
      return;
    }

    accumulator = Math.min(0.1, accumulator + clampedDt);
    let maxImpact = 0;
    let triggerHitstop = false;

    while (accumulator >= FIXED_DT) {
      input.sample(FIXED_DT, inputScratch);
      physics.step(inputScratch);
      clock.advance(FIXED_DT);
      lapTimeSec += FIXED_DT;

      if (physics.telemetry.impactIntensity > maxImpact) {
        maxImpact = physics.telemetry.impactIntensity;
      }
      if (physics.telemetry.hitstopTriggered) {
        triggerHitstop = true;
      }
      accumulator -= FIXED_DT;
    }

    physics.syncVisuals(accumulator / FIXED_DT);

    const t = physics.telemetry;
    spline.project(t.position.x, t.position.z, projScratch);

    // Sync zero-allocation LookDev shader uniforms
    uCarPos.value.copy(t.position);
    uCarForward.value.copy(t.forward);
    uCarBraking.value = t.braking;

    if (projScratch.progress > 0.42 && projScratch.progress < 0.68) {
      passedMidpoint = true;
    }
    if (passedMidpoint && prevProgress > 0.85 && projScratch.progress < 0.15) {
      if (lapTimeSec > 18 && (bestLapSec === null || lapTimeSec < bestLapSec)) {
        bestLapSec = lapTimeSec;
      }
      lapTimeSec = 0;
      passedMidpoint = false;
    }
    prevProgress = projScratch.progress;

    if (maxImpact > 0.12) {
      audio.playImpact(maxImpact);
      chaseCamera.triggerImpactShake(maxImpact);
      if (triggerHitstop) {
        hitstopRemaining = HITSTOP_DURATION_SEC;
      }
    }

    engine.updateLightingForCar(t.position, t.forward, projScratch.zone, t.braking);
    chaseCamera.update(clampedDt, t, physics, clock.time);
    vfx.update(clampedDt, t, projScratch, engine.camera);
    audio.update(
      clampedDt,
      t.rpmRatio,
      t.throttle,
      t.speedKmh,
      t.lateralSlipMs,
      projScratch.inTunnel
    );

    hudScratch.speedKmh = t.speedKmh;
    hudScratch.rpmRatio = t.rpmRatio;
    hudScratch.gear = t.gear;
    hudScratch.drifting = t.drifting;
    hudScratch.zone = projScratch.zone;
    hudScratch.zoneLabel = projScratch.zoneLabel;
    hudScratch.carX = t.position.x;
    hudScratch.carZ = t.position.z;
    hudScratch.carYaw = t.yawRad;
    hudScratch.lapTimeSec = lapTimeSec;
    hudScratch.bestLapSec = bestLapSec;
    hudScratch.fps = smoothedFps;
    const renderInfo = engine.renderer.info.render as { drawCalls?: number; calls: number };
    hudScratch.drawCalls = renderInfo.drawCalls ?? renderInfo.calls;
    hud.update(hudScratch);
  };

  installTestHooks({
    layout,
    rng,
    clock,
    input,
    physics,
    chaseCamera,
    engine,
    heroCarTris: heroCarAsset.triangleCount,
    trackTris: trackAsset.triangleCount,
    getVfxDrawCalls: () => vfx.drawCallCount,
    onDriftBurstVfx: () => vfx.triggerBackfire(),
    getProjection: () => projScratch,
    getFps: () => smoothedFps,
    stepManualFrame: (dt: number) => stepSimulation(dt),
  });

  window.addEventListener('resize', () => {
    engine.resize();
    syncQualityUi();
  });

  activeStage = 'Initial Frame Render';
  hud.setLoading(96, `Compiling ${engine.backendName} shaders for first frame...`);
  engine.render();

  gameplayReady = true;
  hud.setLoading(
    100,
    `Ready (${engine.backendName} · ${physics.engineMode}) — 1.48 km HK Island Corridor`
  );
  hud.showGameplay(engine.backendName, physics.engineMode);

  let paused = false;
  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyP' && !e.repeat) {
      paused = !paused;
      if (!paused) {
        lastNow = performance.now();
        requestAnimationFrame(frameLoop);
      }
    }
  });

  const frameLoop = (now: number): void => {
    if (paused) return;
    const rawDt = (now - lastNow) * 0.001;
    lastNow = now;
    if (rawDt > 0.0005 && rawDt < 0.5) {
      const instFps = 1 / rawDt;
      smoothedFps = smoothedFps * 0.9 + instFps * 0.1;
    }

    stepSimulation(rawDt);
    engine.render();
    requestAnimationFrame(frameLoop);
  };

  requestAnimationFrame(frameLoop);
}

bootstrap().catch((err) => {
  showFatalLoadingError(activeStage, err);
});
