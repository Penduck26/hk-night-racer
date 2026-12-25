import * as THREE from 'three/webgpu';
import { pass, clamp, float, vec3, vec4 } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import type { ZoneId } from '../world/trackSpline';

export interface EngineRenderContext {
  renderer: THREE.WebGPURenderer;
  renderPipeline: THREE.RenderPipeline;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  backendName: 'WebGPU' | 'WebGL2';
  sunLight: THREE.DirectionalLight;
  dynamicLights: THREE.PointLight[];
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
  grad.addColorStop(0.0, '#040812');
  grad.addColorStop(0.42, '#091428');
  grad.addColorStop(0.52, '#132444');
  grad.addColorStop(0.62, '#0a1222');
  grad.addColorStop(1.0, '#04060b');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Urban Hong Kong skyline ambient glow domes (cyan, amber, magenta, electric blue)
  const glows: Array<[number, number, number, string]> = [
    [width * 0.2, height * 0.5, 90, 'rgba(36, 200, 255, 0.28)'],
    [width * 0.5, height * 0.51, 110, 'rgba(255, 168, 64, 0.24)'],
    [width * 0.78, height * 0.5, 85, 'rgba(255, 42, 128, 0.22)'],
    [width * 0.35, height * 0.49, 75, 'rgba(26, 107, 255, 0.28)'],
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
  scene.environmentIntensity = 0.85;
  pmrem.dispose();
}

export async function createWebGPUEngine(canvas: HTMLCanvasElement): Promise<EngineRenderContext> {
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.6);

  let backendName: 'WebGPU' | 'WebGL2' = 'WebGPU';
  let renderer = new THREE.WebGPURenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });

  try {
    await renderer.init();
    const isWebGPU = (renderer.backend as { isWebGPUBackend?: boolean })?.isWebGPUBackend === true;
    backendName = isWebGPU ? 'WebGPU' : 'WebGL2';
  } catch {
    renderer.dispose();
    renderer = new THREE.WebGPURenderer({
      canvas,
      antialias: true,
      forceWebGL: true,
      powerPreference: 'high-performance',
    });
    await renderer.init();
    backendName = 'WebGL2';
  }

  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // Manual RAF loop must reset per-frame renderer.info metrics explicitly
  renderer.info.autoReset = false;

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x071020, 0.0022);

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
  const sunLight = new THREE.DirectionalLight(0xa8c8ff, 1.15);
  sunLight.castShadow = true;
  const shadowSize = backendName === 'WebGPU' ? 2048 : 1024;
  sunLight.shadow.mapSize.set(shadowSize, shadowSize);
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

  // Strictly <= 6 dynamic PointLights (5 total):
  // [0] Hero headlight forward pool (cool-white)
  // [1] Hero taillight rear wet-road glow (crimson, intensifies on brake)
  // [2] Overhead streetlamp / tunnel sodium-or-LED pool ahead of car
  // [3] Zone accent left pool (neon / Hysan / BOC)
  // [4] Zone accent right pool (warm storefront / sodium)
  const headLightPool = new THREE.PointLight(0xeef6ff, 18, 34, 1.6);
  const tailLightPool = new THREE.PointLight(0xff1828, 7, 14, 1.8);
  const overheadPool = new THREE.PointLight(0xffb454, 24, 38, 1.5);
  const zoneAccentL = new THREE.PointLight(0x28c8ff, 18, 36, 1.5);
  const zoneAccentR = new THREE.PointLight(0xff7838, 16, 36, 1.5);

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

  // Modern Three.js r185+ RenderPipeline with AgX + subtle NaN-clamped TSL bloom
  const renderPipeline = new THREE.RenderPipeline(renderer);
  const scenePass = pass(scene, camera);
  const sceneColor = scenePass.getTextureNode('output');
  // NaN / Inf guard (VFX Iron Law #3): clamp radiance before bloom pyramid
  const safeRgb = clamp(sceneColor.rgb, float(0.0), float(12.0));
  const safeScene = vec4(safeRgb, sceneColor.a);
  const bloomPass = bloom(safeScene, 0.22, 0.35, 0.92);
  renderPipeline.outputNode = vec4(clamp(safeRgb.add(bloomPass.rgb), vec3(0.0), vec3(16.0)), float(1.0));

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

    // Car headlights pool (11m ahead)
    headLightPool.position.set(
      carPos.x + carForward.x * 10.5,
      carPos.y + 1.1,
      carPos.z + carForward.z * 10.5
    );

    // Car taillight pool (2.9m behind rear bumper)
    tailLightPool.position.set(
      carPos.x - carForward.x * 2.9,
      carPos.y + 0.72,
      carPos.z - carForward.z * 2.9
    );
    tailLightPool.intensity = 6.5 + braking * 11.0;

    // Right vector in XZ plane: cross(forward, up)
    const rx = -carForward.z;
    const rz = carForward.x;

    // Overhead pool 14m ahead
    overheadPool.position.set(
      carPos.x + carForward.x * 14.0,
      carPos.y + 5.3,
      carPos.z + carForward.z * 14.0
    );

    zoneAccentL.position.set(
      carPos.x + carForward.x * 18.0 - rx * 7.5,
      carPos.y + 4.4,
      carPos.z + carForward.z * 18.0 - rz * 7.5
    );
    zoneAccentR.position.set(
      carPos.x + carForward.x * 18.0 + rx * 7.5,
      carPos.y + 4.4,
      carPos.z + carForward.z * 18.0 + rz * 7.5
    );

    if (zone === 'zone1_tunnel') {
      overheadPool.color.setHex(0xeef6ff);
      overheadPool.intensity = 30;
      zoneAccentL.color.setHex(0xd8ecff);
      zoneAccentL.intensity = 16;
      zoneAccentR.color.setHex(0xffe0b0);
      zoneAccentR.intensity = 14;
    } else if (zone === 'zone2_central') {
      overheadPool.color.setHex(0xffb454);
      overheadPool.intensity = 26;
      zoneAccentL.color.setHex(0x28c8ff);
      zoneAccentL.intensity = 18;
      zoneAccentR.color.setHex(0xff9d40);
      zoneAccentR.intensity = 18;
    } else if (zone === 'zone3_causeway_bay') {
      overheadPool.color.setHex(0xffb648);
      overheadPool.intensity = 22;
      zoneAccentL.color.setHex(0x1c7bff);
      zoneAccentL.intensity = 28;
      zoneAccentR.color.setHex(0xff2850);
      zoneAccentR.intensity = 24;
    } else {
      overheadPool.color.setHex(0xffb858);
      overheadPool.intensity = 20;
      zoneAccentL.color.setHex(0x28ffb8);
      zoneAccentL.intensity = 16;
      zoneAccentR.color.setHex(0x3898ff);
      zoneAccentR.intensity = 16;
    }
  };

  const resize = (): void => {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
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
    updateLightingForCar,
    resize,
    render,
  };
}
