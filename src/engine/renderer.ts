import * as THREE from 'three/webgpu';
import {
  clamp,
  float,
  mix,
  mrt,
  normalView,
  output,
  pass,
  vec3,
  vec4,
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';
import type { ZoneId } from '../world/trackSpline';
import {
  DEFAULT_TUNING,
  resolveQualityPreset,
  uPomEnabled,
  type QualityMode,
  type QualityPreset,
} from '../core/quality';

export interface EngineRenderContext {
  renderer: THREE.WebGPURenderer;
  renderPipeline: THREE.RenderPipeline;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  backendName: 'WebGPU' | 'WebGL2';
  sunLight: THREE.DirectionalLight;
  dynamicLights: THREE.PointLight[];
  getQualityMode: () => QualityMode;
  getQualityPreset: () => QualityPreset;
  setQualityMode: (mode: QualityMode) => QualityPreset;
  setExposure: (exposure: number) => void;
  setBloomParams: (threshold: number, strength: number) => void;
  updateLightingForCar: (
    carPos: THREE.Vector3,
    carForward: THREE.Vector3,
    zone: ZoneId,
    braking: number
  ) => void;
  resize: () => void;
  render: () => void;
}

/**
 * Creates a procedural Hong Kong rainy-night equirectangular PMREM environment map
 * so metallic car clearcoat, wet asphalt, and glass towers have authentic midnight indigo & neon IBL.
 */
function buildNightSkyEnvironment(renderer: THREE.WebGPURenderer, scene: THREE.Scene): void {
  const width = 512;
  const height = 256;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, 0, height);
  grad.addColorStop(0.0, '#040814');
  grad.addColorStop(0.4, '#09152b');
  grad.addColorStop(0.51, '#14274a');
  grad.addColorStop(0.62, '#0a1222');
  grad.addColorStop(1.0, '#04060b');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Urban Hong Kong skyline ambient glow domes (cyan, amber, magenta, electric blue)
  const glows: Array<[number, number, number, string]> = [
    [width * 0.18, height * 0.5, 96, 'rgba(36, 200, 255, 0.34)'],
    [width * 0.48, height * 0.51, 118, 'rgba(255, 168, 64, 0.28)'],
    [width * 0.78, height * 0.5, 92, 'rgba(255, 42, 128, 0.26)'],
    [width * 0.34, height * 0.49, 82, 'rgba(26, 107, 255, 0.32)'],
    [width * 0.64, height * 0.48, 70, 'rgba(40, 255, 184, 0.18)'],
  ];
  for (const [gx, gy, gr, col] of glows) {
    const rg = ctx.createRadialGradient(gx, gy, 2, gx, gy, gr);
    rg.addColorStop(0, col);
    rg.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = rg;
    ctx.fillRect(gx - gr, gy - gr, gr * 2, gr * 2);
  }

  const envTex = new THREE.CanvasTexture(canvas);
  envTex.colorSpace = THREE.SRGBColorSpace;
  envTex.mapping = THREE.EquirectangularReflectionMapping;
  envTex.needsUpdate = true;

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRT = pmrem.fromEquirectangular(envTex);
  scene.environment = envRT.texture;
  scene.background = envTex;
  scene.environmentIntensity = 0.88;
  pmrem.dispose();
}

export async function createWebGPUEngine(
  canvas: HTMLCanvasElement,
  initialQualityMode: QualityMode = 'auto'
): Promise<EngineRenderContext> {
  let backendName: 'WebGPU' | 'WebGL2' = 'WebGPU';
  let renderer = new THREE.WebGPURenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });

  canvas.addEventListener('webglcontextlost', (ev) => {
    ev.preventDefault();
  });

  try {
    await renderer.init();
    const isWebGPU = (renderer.backend as { isWebGPUBackend?: boolean })?.isWebGPUBackend === true;
    backendName = isWebGPU ? 'WebGPU' : 'WebGL2';
  } catch {
    try {
      renderer.dispose();
    } catch {
      // ignore partial init dispose error
    }
    renderer = new THREE.WebGPURenderer({
      canvas,
      antialias: true,
      forceWebGL: true,
      powerPreference: 'high-performance',
    });
    await renderer.init();
    backendName = 'WebGL2';
  }

  let qualityMode: QualityMode = initialQualityMode;
  let currentPreset: QualityPreset = resolveQualityPreset(qualityMode, backendName);
  let baseBloomThreshold = DEFAULT_TUNING.bloomThreshold;
  let baseBloomStrength = DEFAULT_TUNING.bloomStrength;

  renderer.setPixelRatio(Math.min(Math.max(1, window.devicePixelRatio || 1), currentPreset.maxPixelRatio));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  // Restrained cinematic grading: AgX Tone Mapping with exposure ~1.05
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = DEFAULT_TUNING.exposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // Manual RAF loop resets per-frame renderer.info metrics explicitly
  renderer.info.autoReset = false;

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x071020, 0.0021);

  const camera = new THREE.PerspectiveCamera(
    52,
    window.innerWidth / Math.max(1, window.innerHeight),
    0.15,
    950
  );

  try {
    buildNightSkyEnvironment(renderer, scene);
  } catch (err) {
    console.warn('PMREM sky init warning, using solid night background fallback:', err);
    scene.background = new THREE.Color(0x071020);
  }

  // Hard Requirement: AmbientLight <= 0.03
  const ambient = new THREE.AmbientLight(0x88aaff, 0.028);
  scene.add(ambient);

  // Subtle moonlight/urban bounce hemisphere kept very low so local/emissive lighting leads
  const hemi = new THREE.HemisphereLight(0x1f3a68, 0x0b0e16, 0.24);
  scene.add(hemi);

  // 1 tight-frustum (72m x 72m) shadow DirectionalLight tracking the hero car
  const sunLight = new THREE.DirectionalLight(0xa8c8ff, 0.68);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(currentPreset.shadowMapSize, currentPreset.shadowMapSize);
  sunLight.shadow.camera.near = 2;
  sunLight.shadow.camera.far = 140;
  sunLight.shadow.camera.left = -36;
  sunLight.shadow.camera.right = 36;
  sunLight.shadow.camera.top = 36;
  sunLight.shadow.camera.bottom = -36;
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 0.035;
  scene.add(sunLight);
  scene.add(sunLight.target);

  // Strictly <= 6 dynamic PointLights (5 total), physically attenuated to prevent roof/wing specular bloom blowout:
  // [0] Hero headlight forward pool (cool-white)
  // [1] Hero taillight rear wet-road glow (crimson, intensifies on brake)
  // [2] Overhead streetlamp / tunnel sodium-or-LED pool ahead of car
  // [3] Zone accent left pool (neon / Hysan / BOC)
  // [4] Zone accent right pool (warm storefront / sodium)
  const headLightPool = new THREE.PointLight(0xdcecff, 8.5, 32, 2.0);
  const tailLightPool = new THREE.PointLight(0xe60c1c, 4.2, 12, 2.0);
  const overheadPool = new THREE.PointLight(0xffb454, 10.5, 38, 2.0);
  const zoneAccentL = new THREE.PointLight(0x28c8ff, 9.5, 36, 2.0);
  const zoneAccentR = new THREE.PointLight(0xff7838, 8.5, 36, 2.0);

  const dynamicLights: THREE.PointLight[] = [
    headLightPool,
    tailLightPool,
    overheadPool,
    zoneAccentL,
    zoneAccentR,
  ];
  for (const pl of dynamicLights) {
    pl.castShadow = false;
    scene.add(pl);
  }

  // Modern Three.js r185+ RenderPipeline:
  // - WebGPU Desktop High: MRT Normal pre-pass -> GTAO + spatial Denoise -> selective Filmic Bloom
  // - WebGL2 / Balanced / Mobile: Clean single pass -> restrained Filmic Bloom (threshold >= 1.15, strength 0.25-0.32)
  const renderPipeline = new THREE.RenderPipeline(renderer);
  let activeBloomNode: ReturnType<typeof bloom> | null = null;
  let pipelineUsesGtao = false;

  const rebuildPostPipeline = (enableGtao: boolean): void => {
    const scenePass = pass(scene, camera);

    if (enableGtao && backendName === 'WebGPU') {
      try {
        scenePass.setMRT(
          mrt({
            output,
            normal: normalView,
          })
        );
        const sceneColor = scenePass.getTextureNode('output');
        const sceneNormal = scenePass.getTextureNode('normal');
        const sceneDepth = scenePass.getTextureNode('depth');

        const aoPass = ao(sceneDepth, sceneNormal, camera);
        aoPass.resolutionScale = 0.5;
        aoPass.radius.value = 0.55;
        aoPass.distanceExponent.value = 1.6;
        aoPass.thickness.value = 1.2;
        aoPass.scale.value = 1.15;

        const denoisePass = denoise(aoPass.getTextureNode(), sceneDepth, sceneNormal, camera);
        denoisePass.radius.value = 4;
        denoisePass.lumaPhi.value = 5;
        denoisePass.depthPhi.value = 4;
        denoisePass.normalPhi.value = 4;

        // NaN/Inf guard (VFX Iron Law #3): clamp scene radiance & AO factor cleanly
        const safeRgb = clamp(sceneColor.rgb, float(0.0), float(64.0));
        const denoiseTex = (denoisePass as unknown as { getTextureNode?: () => ReturnType<typeof vec4> }).getTextureNode?.() ?? (denoisePass as unknown as ReturnType<typeof vec4>);
        const aoFactor = mix(float(1.0), clamp(denoiseTex.r, float(0.45), float(1.0)), float(0.62));
        const litRgb = clamp(safeRgb.mul(aoFactor), vec3(0.0), vec3(64.0));
        const safeScene = vec4(litRgb, float(1.0));

        const effThreshold = Math.max(1.15, baseBloomThreshold);
        const effStrength = baseBloomStrength * currentPreset.bloomStrengthScale;
        const bloomNode = bloom(safeScene, effStrength, 0.42, effThreshold);
        activeBloomNode = bloomNode;

        const safeBloom = clamp(bloomNode.rgb, vec3(0.0), vec3(16.0));
        renderPipeline.outputNode = vec4(
          clamp(litRgb.add(safeBloom), vec3(0.0), vec3(64.0)),
          float(1.0)
        );
        renderPipeline.needsUpdate = true;
        pipelineUsesGtao = true;
        return;
      } catch (err) {
        console.warn('[HK Night Racer] GTAO MRT fallback to single-pass Filmic Bloom:', err);
      }
    }

    // Standard / WebGL2 / Mobile clean Filmic Bloom path (zero MRT overhead, crisp contrast)
    const sceneColor = scenePass.getTextureNode('output');
    const safeRgb = clamp(sceneColor.rgb, float(0.0), float(64.0));
    const safeScene = vec4(safeRgb, float(1.0));
    const effThreshold = Math.max(1.15, baseBloomThreshold);
    const effStrength = baseBloomStrength * currentPreset.bloomStrengthScale;
    const bloomNode = bloom(safeScene, effStrength, 0.40, effThreshold);
    activeBloomNode = bloomNode;

    const safeBloom = clamp(bloomNode.rgb, vec3(0.0), vec3(16.0));
    renderPipeline.outputNode = vec4(
      clamp(safeRgb.add(safeBloom), vec3(0.0), vec3(64.0)),
      float(1.0)
    );
    renderPipeline.needsUpdate = true;
    pipelineUsesGtao = false;
  };

  const applyPresetToRenderer = (preset: QualityPreset, forceRebuild = false): void => {
    currentPreset = preset;
    uPomEnabled.value = preset.enablePom ? 1.0 : 0.0;

    const dpr = Math.min(window.devicePixelRatio || 1, preset.maxPixelRatio);
    renderer.setPixelRatio(dpr);
    renderer.setSize(window.innerWidth, window.innerHeight, false);

    if (
      sunLight.shadow.mapSize.x !== preset.shadowMapSize ||
      sunLight.shadow.mapSize.y !== preset.shadowMapSize
    ) {
      sunLight.shadow.mapSize.set(preset.shadowMapSize, preset.shadowMapSize);
      if (sunLight.shadow.map) {
        sunLight.shadow.map.dispose();
        sunLight.shadow.map = null;
      }
      sunLight.shadow.needsUpdate = true;
    }

    if (forceRebuild || pipelineUsesGtao !== preset.enableGtao || !activeBloomNode) {
      rebuildPostPipeline(preset.enableGtao);
    } else if (activeBloomNode) {
      activeBloomNode.threshold.value = Math.max(1.15, baseBloomThreshold);
      activeBloomNode.strength.value = baseBloomStrength * preset.bloomStrengthScale;
    }
  };

  applyPresetToRenderer(currentPreset, true);

  const setQualityMode = (mode: QualityMode): QualityPreset => {
    qualityMode = mode;
    const resolved = resolveQualityPreset(mode, backendName);
    applyPresetToRenderer(resolved, false);
    return resolved;
  };

  const setExposure = (exposure: number): void => {
    if (Number.isFinite(exposure)) {
      renderer.toneMappingExposure = Math.min(2.2, Math.max(0.5, exposure));
    }
  };

  const setBloomParams = (threshold: number, strength: number): void => {
    if (Number.isFinite(threshold)) {
      baseBloomThreshold = Math.max(1.15, Math.min(3.0, threshold));
    }
    if (Number.isFinite(strength)) {
      baseBloomStrength = Math.max(0.0, Math.min(0.8, strength));
    }
    if (activeBloomNode) {
      activeBloomNode.threshold.value = baseBloomThreshold;
      activeBloomNode.strength.value = baseBloomStrength * currentPreset.bloomStrengthScale;
    }
  };

  const updateLightingForCar = (
    carPos: THREE.Vector3,
    carForward: THREE.Vector3,
    zone: ZoneId,
    braking: number
  ): void => {
    // Keep 72m shadow frustum centered around car
    sunLight.target.position.copy(carPos);
    sunLight.position.set(carPos.x + 26, carPos.y + 44, carPos.z - 22);
    sunLight.target.updateMatrixWorld();

    // Car headlights pool (10.5m ahead)
    headLightPool.position.set(
      carPos.x + carForward.x * 10.5,
      carPos.y + 1.1,
      carPos.z + carForward.z * 10.5
    );

    // Car taillight pool (2.9m behind rear bumper) — controlled deep crimson so rear wing never blows out
    tailLightPool.position.set(
      carPos.x - carForward.x * 2.9,
      carPos.y + 0.58,
      carPos.z - carForward.z * 2.9
    );
    tailLightPool.intensity = 3.8 + braking * 4.5;

    // Right vector in XZ plane: cross(forward, up)
    const rx = -carForward.z;
    const rz = carForward.x;

    // Overhead pool 16m ahead & 7.2m high so it illuminates road ahead without blinding roof/wing specular
    overheadPool.position.set(
      carPos.x + carForward.x * 16.0,
      carPos.y + 7.2,
      carPos.z + carForward.z * 16.0
    );

    zoneAccentL.position.set(
      carPos.x + carForward.x * 19.0 - rx * 8.2,
      carPos.y + 5.0,
      carPos.z + carForward.z * 19.0 - rz * 8.2
    );
    zoneAccentR.position.set(
      carPos.x + carForward.x * 19.0 + rx * 8.2,
      carPos.y + 5.0,
      carPos.z + carForward.z * 19.0 + rz * 8.2
    );

    if (zone === 'zone1_tunnel') {
      overheadPool.color.setHex(0xeef6ff);
      overheadPool.intensity = 11.5;
      zoneAccentL.color.setHex(0xd8ecff);
      zoneAccentL.intensity = 7.5;
      zoneAccentR.color.setHex(0xffe0b0);
      zoneAccentR.intensity = 7.0;
    } else if (zone === 'zone2_central') {
      overheadPool.color.setHex(0xffb454);
      overheadPool.intensity = 11.0;
      zoneAccentL.color.setHex(0x28c8ff);
      zoneAccentL.intensity = 9.0;
      zoneAccentR.color.setHex(0xff9d40);
      zoneAccentR.intensity = 9.0;
    } else if (zone === 'zone3_causeway_bay') {
      overheadPool.color.setHex(0xffb648);
      overheadPool.intensity = 10.0;
      zoneAccentL.color.setHex(0x1c7bff);
      zoneAccentL.intensity = 12.5;
      zoneAccentR.color.setHex(0xff2850);
      zoneAccentR.intensity = 11.0;
    } else {
      overheadPool.color.setHex(0xffb858);
      overheadPool.intensity = 9.5;
      zoneAccentL.color.setHex(0x28ffb8);
      zoneAccentL.intensity = 8.5;
      zoneAccentR.color.setHex(0x3898ff);
      zoneAccentR.intensity = 8.5;
    }
  };

  const resize = (): void => {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (qualityMode === 'auto') {
      const next = resolveQualityPreset('auto', backendName);
      if (next.tier !== currentPreset.tier) {
        applyPresetToRenderer(next, false);
        return;
      }
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, currentPreset.maxPixelRatio));
    renderer.setSize(w, h, false);
  };

  const render = (): void => {
    renderer.info.reset();
    renderPipeline.render();
  };

  return {
    renderer,
    renderPipeline,
    scene,
    camera,
    backendName,
    sunLight,
    dynamicLights,
    getQualityMode: () => qualityMode,
    getQualityPreset: () => currentPreset,
    setQualityMode,
    setExposure,
    setBloomParams,
    updateLightingForCar,
    resize,
    render,
  };
}
