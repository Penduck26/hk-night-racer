import * as THREE from 'three/webgpu';
import {
  abs,
  attribute,
  cameraFar,
  cameraNear,
  clamp,
  dot,
  float,
  max,
  normalView,
  normalize,
  perspectiveDepthToViewZ,
  positionView,
  positionViewDirection,
  pow,
  smoothstep,
  uv,
  vec3,
  viewportDepthTexture,
} from 'three/tsl';
import type { LayoutConfig } from '../core/layoutTypes';
import type { TrackSpline } from '../world/trackSpline';

/**
 * Inverse-Fresnel soft volumetric light haze columns for HK sodium streetlamps & Zone 1 West Tunnel portals.
 * - Uses pow(abs(dot(vNormal, vViewDir)), 3.2) for silky feathered edges (strictly zero hard-edged cones!)
 * - Applies Scene-Depth Soft Particle fade (0–0.45m) per VFX Iron Law #2
 * - Full NaN/Inf protection (VFX Iron Law #3)
 * - Batched into 1 single InstancedMesh draw call across the entire 1.5 km corridor!
 */
export function buildSoftLightHaze(
  scene: THREE.Scene,
  layout: LayoutConfig,
  spline: TrackSpline
): THREE.InstancedMesh {
  const lampSpacing = layout.instancing_architecture.modular_pools.streetlamps.spacing_m;
  interface HazeItem {
    x: number;
    y: number;
    z: number;
    radiusTop: number;
    radiusBot: number;
    height: number;
    color: THREE.Color;
  }
  const items: HazeItem[] = [];

  const warmSodium = new THREE.Color(0xffb452);
  const coolPortal = new THREE.Color(0xd8eeff);

  // 1) Streetlamp soft rain-mist columns matching instancedProps.ts lamp heads
  let nextLampArc = 0;
  for (let i = 0; i < spline.samples.length; i++) {
    const s = spline.samples[i];
    if (i >= spline.tunnelStartIdx && i <= spline.tunnelEndIdx) continue;
    if (s.arcLength < nextLampArc) continue;
    nextLampArc = s.arcLength + lampSpacing;

    const sides = s.zone === 'zone4_harbour_waterfront' ? [1] : [-1, 1];
    for (const side of sides) {
      const lat = side * (spline.halfWidth + 1.05);
      const yaw = Math.atan2(s.forwardH.x, s.forwardH.z) + (side > 0 ? 0 : Math.PI);
      const hx = s.point.x + s.rightH.x * lat - Math.cos(yaw) * 0.85;
      const hz = s.point.z + s.rightH.z * lat + Math.sin(yaw) * 0.85;
      items.push({
        x: hx,
        y: s.point.y + 8.1,
        z: hz,
        radiusTop: 0.35,
        radiusBot: 3.1,
        height: 7.9,
        color: warmSodium,
      });
    }
  }

  // 2) Zone 1 West Tunnel entrance & exit portal atmospheric light wash columns
  const portalIndices = [
    spline.tunnelStartIdx,
    Math.min(spline.samples.length - 1, spline.tunnelEndIdx),
  ];
  for (const pIdx of portalIndices) {
    const s = spline.getSample(pIdx);
    for (const laneLat of [-2.8, 2.8]) {
      items.push({
        x: s.point.x + s.rightH.x * laneLat,
        y: s.point.y + 5.7,
        z: s.point.z + s.rightH.z * laneLat,
        radiusTop: 1.4,
        radiusBot: 4.8,
        height: 5.7,
        color: coolPortal,
      });
    }
  }

  // Open-ended tapered unit cylinder (height 1.0 hanging downward from y=0 -> y=-1)
  const geo = new THREE.CylinderGeometry(0.14, 1.0, 1.0, 16, 1, true);
  geo.translate(0, -0.5, 0);

  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
  });

  // Inverse-Fresnel soft beam falloff: pow(abs(dot(vNormal, vViewDir)), 3.2)
  const nView = normalize(normalView);
  const vDir = normalize(positionViewDirection);
  const invFresnel = pow(max(abs(dot(nView, vDir)), float(0.0001)), float(3.2));

  // Vertical soft envelope (v=1 at lamp head, v=0 at road surface)
  const hUv = uv();
  const topFade = smoothstep(float(1.0), float(0.84), hUv.y);
  const bottomFade = smoothstep(float(0.0), float(0.45), hUv.y);
  const verticalProfile = topFade.mul(bottomFade).mul(pow(max(hUv.y, float(0.0001)), float(1.15)));

  // Scene-depth soft fade (0–0.45m, VFX Iron Law #2)
  const sceneDepthRaw = viewportDepthTexture().r;
  const sceneDistM = perspectiveDepthToViewZ(sceneDepthRaw, cameraNear, cameraFar).negate();
  const fragDistM = positionView.z.negate();
  const depthSoftFade = smoothstep(
    float(0.0),
    float(0.45),
    clamp(sceneDistM.sub(fragDistM), float(0.0), float(12.0))
  );

  // Subtle restrained rainy-night mist opacity (silhouette & clarity preserved, zero washout)
  const finalAlpha = clamp(invFresnel.mul(verticalProfile).mul(depthSoftFade).mul(0.24), float(0.0), float(0.36));

  const hazeTint = attribute<'vec3'>('aHazeColor', 'vec3');
  mat.colorNode = clamp(hazeTint, vec3(0.0), vec3(2.5));
  mat.opacityNode = finalAlpha;

  const inst = new THREE.InstancedMesh(geo, mat, Math.max(1, items.length));
  inst.name = 'lookdev_soft_light_haze';
  inst.frustumCulled = false;

  const colorArr = new Float32Array(Math.max(1, items.length) * 3);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    dummy.position.set(it.x, it.y, it.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(it.radiusBot, it.height, it.radiusBot);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
    colorArr[i * 3] = it.color.r;
    colorArr[i * 3 + 1] = it.color.g;
    colorArr[i * 3 + 2] = it.color.b;
  }
  geo.setAttribute('aHazeColor', new THREE.InstancedBufferAttribute(colorArr, 3));
  inst.instanceMatrix.needsUpdate = true;

  scene.add(inst);
  return inst;
}
