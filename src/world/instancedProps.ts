import * as THREE from 'three/webgpu';
import {
  abs,
  clamp,
  dot,
  float,
  max,
  normalView,
  normalize,
  positionViewDirection,
  pow,
  sin,
  smoothstep,
  uv,
  vec3,
} from 'three/tsl';
import type { LayoutConfig } from '../core/layoutTypes';
import type { SeededRNG } from '../core/rng';
import type { DeterministicAnimated } from '../core/clock';
import { uElapsed } from '../core/clock';
import type { TrackSpline } from './trackSpline';

export interface InstancedCorridorSystem {
  coneMesh: THREE.InstancedMesh;
  barrierMesh: THREE.InstancedMesh;
  skyLasers: DeterministicAnimated;
  instanceStats: {
    streetlamps: number;
    chevrons: number;
    windowPanels: number;
    cones: number;
    barriers: number;
    laneStripes: number;
  };
}

function createChevronTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 192;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#0e1014';
  ctx.fillRect(0, 0, c.width, c.height);

  // Bold HK tunnel black-and-white reflective chevron arrows (>>>>)
  ctx.fillStyle = '#f4f7f2';
  const count = 4;
  const step = c.width / count;
  for (let i = 0; i < count; i++) {
    const x0 = i * step + 14;
    ctx.beginPath();
    ctx.moveTo(x0, 18);
    ctx.lineTo(x0 + 54, 18);
    ctx.lineTo(x0 + 104, c.height * 0.5);
    ctx.lineTo(x0 + 54, c.height - 18);
    ctx.lineTo(x0, c.height - 18);
    ctx.lineTo(x0 + 50, c.height * 0.5);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createConeTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#ff5210';
  ctx.fillRect(0, 0, 128, 256);
  // Dual white reflective bands
  ctx.fillStyle = '#f6f8fa';
  ctx.fillRect(0, 56, 128, 38);
  ctx.fillRect(0, 124, 128, 36);
  // Rubber base collar
  ctx.fillStyle = '#181a1f';
  ctx.fillRect(0, 224, 128, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createWaterBarrierTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#d92028';
  ctx.fillRect(0, 0, 256, 128);
  // White reflective diagonal hazard bands
  ctx.fillStyle = '#f5f6f8';
  for (let x = -64; x < 320; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + 28, 0);
    ctx.lineTo(x + 6, 128);
    ctx.lineTo(x - 22, 128);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createWindowGridTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 512);
  const cols = 8;
  const rows = 24;
  const cw = 256 / cols;
  const rh = 512 / rows;
  // Deterministic bit-pattern lit HK office windows
  let seed = 133742;
  const next = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let r = 0; r < rows; r++) {
    const floorOn = next() > 0.34;
    for (let col = 0; col < cols; col++) {
      if (floorOn && next() > 0.32) {
        const warm = next() > 0.38;
        ctx.fillStyle = warm ? 'rgba(255, 212, 140, 0.92)' : 'rgba(180, 228, 255, 0.88)';
        ctx.fillRect(col * cw + 3, r * rh + 4, cw - 6, rh - 8);
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Builds all GPU InstancedMesh corridor props & skyline VFX keeping draw calls ultra-low (<= 165).
 */
export function buildInstancedCorridor(
  scene: THREE.Scene,
  layout: LayoutConfig,
  spline: TrackSpline,
  rng: SeededRNG
): InstancedCorridorSystem {
  const dummy = new THREE.Object3D();
  const mat4 = new THREE.Matrix4();
  const pos = new THREE.Vector3();

  // 1. Zone 1 Left-Wall Reflective Chevrons (14 instances, surface-snapped 0.008m inside tunnel wall)
  const chevCfg = layout.zones.zone1_tunnel.left_wall_chevrons;
  const halfTun = layout.zones.zone1_tunnel.tunnel_shell.clear_width_m * 0.5;
  const chStart = chevCfg.start_point_index * spline.samplesPerSeg;
  const chEnd = chevCfg.end_point_index * spline.samplesPerSeg;
  const chCount = chevCfg.cluster_count;

  const chevGeo = new THREE.PlaneGeometry(2.45, 0.96);
  const chevTex = createChevronTexture();
  const chevMat = new THREE.MeshStandardMaterial({
    map: chevTex,
    emissiveMap: chevTex,
    emissive: new THREE.Color(0xeef6ff),
    emissiveIntensity: 1.55,
    roughness: 0.28,
    metalness: 0.1,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    shadowSide: THREE.DoubleSide,
  });
  const chevInst = new THREE.InstancedMesh(chevGeo, chevMat, chCount);
  chevInst.name = 'inst_zone1_left_wall_chevrons';
  for (let i = 0; i < chCount; i++) {
    const frac = (i + 0.5) / chCount;
    const sampleIdx = Math.round(chStart + frac * (chEnd - chStart));
    const s = spline.getSample(sampleIdx);
    // Surface-snapped <= 0.01m inward from left tunnel ceramic wall (-halfTun)
    const offsetX = -halfTun + 0.022;
    pos.set(
      s.point.x + s.rightH.x * offsetX,
      s.point.y + chevCfg.height_m,
      s.point.z + s.rightH.z * offsetX
    );
    // Normal faces +rightH (inward across road)
    const yaw = Math.atan2(s.rightH.x, s.rightH.z);
    dummy.position.copy(pos);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    chevInst.setMatrixAt(i, dummy.matrix);
  }
  chevInst.instanceMatrix.needsUpdate = true;
  scene.add(chevInst);

  // 2. Instanced Streetlamp Poles + Warm Sodium Heads (Zones 2, 3, 4 every 28m)
  const lampSpacing = layout.instancing_architecture.modular_pools.streetlamps.spacing_m;
  const lampTransforms: Array<{ x: number; y: number; z: number; yaw: number; side: number }> = [];
  let nextLampArc = 0;
  for (let i = 0; i < spline.samples.length; i++) {
    const s = spline.samples[i];
    if (i >= spline.tunnelStartIdx && i <= spline.tunnelEndIdx) continue;
    if (s.arcLength < nextLampArc) continue;
    nextLampArc = s.arcLength + lampSpacing;

    // On Zone 4 waterfront, place lamps only on South (right) side to keep North Harbour open!
    const sides = s.zone === 'zone4_harbour_waterfront' ? [1] : [-1, 1];
    for (const side of sides) {
      const lat = side * (spline.halfWidth + 1.05);
      const yaw = Math.atan2(s.forwardH.x, s.forwardH.z) + (side > 0 ? 0 : Math.PI);
      lampTransforms.push({
        x: s.point.x + s.rightH.x * lat,
        y: s.point.y,
        z: s.point.z + s.rightH.z * lat,
        yaw,
        side,
      });
    }
  }

  const poleGeo = new THREE.CylinderGeometry(0.08, 0.12, 8.2, 6);
  poleGeo.translate(0, 4.1, 0);
  const poleMat = new THREE.MeshStandardMaterial({
    color: 0x383d46,
    roughness: 0.48,
    metalness: 0.72,
    shadowSide: THREE.DoubleSide,
  });
  const poleInst = new THREE.InstancedMesh(poleGeo, poleMat, Math.max(1, lampTransforms.length));
  poleInst.name = 'inst_streetlamp_poles';

  const headGeo = new THREE.BoxGeometry(1.1, 0.14, 0.36);
  const headMat = new THREE.MeshStandardMaterial({
    color: 0xffd28c,
    emissive: new THREE.Color(0xffae42),
    emissiveIntensity: 5.5,
    roughness: 0.2,
  });
  const headInst = new THREE.InstancedMesh(headGeo, headMat, Math.max(1, lampTransforms.length));
  headInst.name = 'inst_streetlamp_heads';

  for (let i = 0; i < lampTransforms.length; i++) {
    const lt = lampTransforms[i];
    dummy.position.set(lt.x, lt.y, lt.z);
    dummy.rotation.set(0, lt.yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    poleInst.setMatrixAt(i, dummy.matrix);

    // Cantilever arm toward road center
    const armX = lt.x - Math.cos(lt.yaw) * 0.85;
    const armZ = lt.z + Math.sin(lt.yaw) * 0.85;
    dummy.position.set(armX, lt.y + 8.15, armZ);
    dummy.updateMatrix();
    headInst.setMatrixAt(i, dummy.matrix);
  }
  poleInst.instanceMatrix.needsUpdate = true;
  headInst.instanceMatrix.needsUpdate = true;
  scene.add(poleInst, headInst);

  // 3. Instanced Roadway Dashed Lane Markings + Golden-Yellow 11-Stripe HK Zebra Crossing
  const stripePositions: Array<{ x: number; y: number; z: number; yaw: number; sx: number; sz: number }> = [];
  for (let i = 0; i < spline.samples.length; i += 2) {
    const s = spline.samples[i];
    const yaw = Math.atan2(s.forwardH.x, s.forwardH.z);
    // 2 dashed lane dividers dividing the 13.0m 3-lane carriageway (at ±2.15m)
    for (const lat of [-2.15, 2.15]) {
      stripePositions.push({
        x: s.point.x + s.rightH.x * lat,
        y: s.point.y + 0.018,
        z: s.point.z + s.rightH.z * lat,
        yaw,
        sx: 0.14,
        sz: 2.9,
      });
    }
  }
  const laneGeo = new THREE.PlaneGeometry(1, 1);
  laneGeo.rotateX(-Math.PI * 0.5);
  const laneMat = new THREE.MeshStandardMaterial({
    color: 0xdce4f0,
    emissive: new THREE.Color(0x3a4860),
    emissiveIntensity: 0.45,
    roughness: 0.35,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const laneInst = new THREE.InstancedMesh(laneGeo, laneMat, stripePositions.length);
  laneInst.name = 'inst_road_lane_stripes';
  laneInst.receiveShadow = true;
  for (let i = 0; i < stripePositions.length; i++) {
    const sp = stripePositions[i];
    dummy.position.set(sp.x, sp.y, sp.z);
    dummy.rotation.set(0, sp.yaw, 0);
    dummy.scale.set(sp.sx, 1, sp.sz);
    dummy.updateMatrix();
    laneInst.setMatrixAt(i, dummy.matrix);
  }
  laneInst.instanceMatrix.needsUpdate = true;
  scene.add(laneInst);

  // Zone 3 Golden-Yellow 11-Stripe HK Zebra Crossing (InstancedMesh)
  const zebra = layout.zones.zone3_causeway_bay.neon_commercial_corridor.zebra_crossing;
  const zIdx = spline.sampleIndexFromControl(zebra.spline_point_index, zebra.t_fraction);
  const zs = spline.getSample(zIdx);
  const zYaw = Math.atan2(zs.forwardH.x, zs.forwardH.z);
  const zebraGeo = new THREE.PlaneGeometry(0.56, zebra.width_along_track_m);
  zebraGeo.rotateX(-Math.PI * 0.5);
  const zebraMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(zebra.stripe_color_hex),
    emissive: new THREE.Color(zebra.stripe_color_hex),
    emissiveIntensity: 0.42,
    roughness: 0.34,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  const zebraInst = new THREE.InstancedMesh(zebraGeo, zebraMat, zebra.stripe_count);
  zebraInst.name = 'inst_zone3_zebra_crossing';
  zebraInst.receiveShadow = true;
  for (let i = 0; i < zebra.stripe_count; i++) {
    const u = -0.5 + (i + 0.5) / zebra.stripe_count;
    const lat = u * zebra.span_across_track_m;
    dummy.position.set(
      zs.point.x + zs.rightH.x * lat,
      zs.point.y + 0.025,
      zs.point.z + zs.rightH.z * lat
    );
    dummy.rotation.set(0, zYaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    zebraInst.setMatrixAt(i, dummy.matrix);
  }
  zebraInst.instanceMatrix.needsUpdate = true;
  scene.add(zebraInst);

  // 4. Distant Emissive Skyscraper Office Window Grids (1 InstancedMesh draw call across skyline + Central)
  const winTex = createWindowGridTexture();
  const winGeo = new THREE.PlaneGeometry(1, 1);
  const winMat = new THREE.MeshBasicMaterial({
    map: winTex,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });

  const windowPanels: Array<{ x: number; y: number; z: number; w: number; h: number; yaw: number }> = [];
  // Central landmarks
  for (const lm of layout.zones.zone2_central.landmarks) {
    const [lx, ly, lz] = lm.position;
    const [fw, fd] = lm.footprint_m;
    const fh = lm.height_m;
    windowPanels.push(
      { x: lx, y: ly + fh * 0.5, z: lz + fd * 0.5 + 0.18, w: fw * 0.88, h: fh * 0.86, yaw: 0 },
      { x: lx, y: ly + fh * 0.5, z: lz - fd * 0.5 - 0.18, w: fw * 0.88, h: fh * 0.86, yaw: Math.PI },
      { x: lx + fw * 0.5 + 0.18, y: ly + fh * 0.5, z: lz, w: fd * 0.88, h: fh * 0.86, yaw: Math.PI * 0.5 },
      { x: lx - fw * 0.5 - 0.18, y: ly + fh * 0.5, z: lz, w: fd * 0.88, h: fh * 0.86, yaw: -Math.PI * 0.5 }
    );
  }
  // Harbour skyline silhouettes (south-facing panels visible from Zone 4 waterfront)
  for (const sk of layout.zones.zone4_harbour_waterfront.skyline_silhouettes) {
    const [sx, sy, sz] = sk.position;
    windowPanels.push({
      x: sx,
      y: sy + sk.height_m * 0.52,
      z: sz + sk.depth_m * 0.5 + 0.4,
      w: sk.width_m * 0.86,
      h: sk.height_m * 0.84,
      yaw: 0,
    });
  }
  const winInst = new THREE.InstancedMesh(winGeo, winMat, windowPanels.length);
  winInst.name = 'inst_skyline_window_grids';
  for (let i = 0; i < windowPanels.length; i++) {
    const wp = windowPanels[i];
    dummy.position.set(wp.x, wp.y, wp.z);
    dummy.rotation.set(0, wp.yaw, 0);
    dummy.scale.set(wp.w, wp.h, 1);
    dummy.updateMatrix();
    winInst.setMatrixAt(i, dummy.matrix);
  }
  winInst.instanceMatrix.needsUpdate = true;
  scene.add(winInst);

  // 5. Dynamic Knockable Orange-White Traffic Cones (1 InstancedMesh synced to Rapier bodies)
  const coneCfg = layout.dynamic_props.traffic_cones;
  const coneGeo = new THREE.ConeGeometry(coneCfg.base_width_m * 0.5, coneCfg.height_m, 10);
  const coneTex = createConeTexture();
  const coneMat = new THREE.MeshStandardMaterial({
    map: coneTex,
    emissive: new THREE.Color(0xff4408),
    emissiveIntensity: 0.22,
    roughness: 0.4,
    metalness: 0.05,
  });
  const coneMesh = new THREE.InstancedMesh(coneGeo, coneMat, coneCfg.instances.length);
  coneMesh.name = 'inst_dynamic_traffic_cones';
  coneMesh.castShadow = true;
  coneMesh.receiveShadow = true;
  for (let i = 0; i < coneCfg.instances.length; i++) {
    const inst = coneCfg.instances[i];
    dummy.position.set(inst.position[0], inst.position[1] + coneCfg.height_m * 0.5, inst.position[2]);
    dummy.rotation.set(0, rng.range(0, Math.PI * 2), 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    coneMesh.setMatrixAt(i, dummy.matrix);
  }
  coneMesh.instanceMatrix.needsUpdate = true;
  scene.add(coneMesh);

  // 6. Dynamic Knockable Red-White HDPE Water Barriers (1 InstancedMesh synced to Rapier bodies)
  const wbCfg = layout.dynamic_props.water_barriers;
  const [wbW, wbH, wbD] = wbCfg.size_m;
  const wbGeo = new THREE.BoxGeometry(wbW, wbH, wbD);
  const wbTex = createWaterBarrierTexture();
  const wbMat = new THREE.MeshStandardMaterial({
    map: wbTex,
    emissive: new THREE.Color(0xaa1218),
    emissiveIntensity: 0.16,
    roughness: 0.42,
    metalness: 0.05,
  });
  const barrierMesh = new THREE.InstancedMesh(wbGeo, wbMat, wbCfg.instances.length);
  barrierMesh.name = 'inst_dynamic_water_barriers';
  barrierMesh.castShadow = true;
  barrierMesh.receiveShadow = true;
  for (let i = 0; i < wbCfg.instances.length; i++) {
    const inst = wbCfg.instances[i];
    dummy.position.set(inst.position[0], inst.position[1] + wbH * 0.5, inst.position[2]);
    dummy.rotation.set(0, inst.yaw_rad ?? 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    barrierMesh.setMatrixAt(i, dummy.matrix);
  }
  barrierMesh.instanceMatrix.needsUpdate = true;
  scene.add(barrierMesh);

  // 7. Zone 4 Victoria Harbour Symphony of Lights Sky Lasers (refs/10, 1 InstancedMesh DC, inverse-Fresnel soft beam)
  const laserCfgs = layout.zones.zone4_harbour_waterfront.sky_lasers;
  const laserGeo = new THREE.CylinderGeometry(0.32, 3.8, 1.0, 16, 1, true);
  laserGeo.translate(0, 0.5, 0);
  const laserMat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  const lUv = uv();
  const lNorm = normalize(normalView);
  const lView = normalize(positionViewDirection);
  const beamCore = pow(max(abs(dot(lNorm, lView)), float(0.0001)), float(2.6));
  const verticalFade = smoothstep(float(0.0), float(0.12), lUv.y).mul(
    smoothstep(float(1.0), float(0.18), lUv.y)
  );
  const pulse = sin(uElapsed.mul(0.85)).mul(0.12).add(0.88);
  // Crisp emerald-cyan core with soft atmospheric outer glow (refs/10_harbour_skyline.webp)
  const beamColor = vec3(0.18, 1.0, 0.68).mul(float(1.6).add(beamCore.mul(1.8))).mul(pulse);
  laserMat.colorNode = clamp(beamColor, vec3(0.0), vec3(4.5));
  laserMat.opacityNode = clamp(beamCore.mul(verticalFade).mul(float(0.52)), float(0.0), float(0.85));

  const laserInst = new THREE.InstancedMesh(laserGeo, laserMat, laserCfgs.length);
  laserInst.name = 'inst_zone4_sky_lasers';
  laserInst.frustumCulled = false;
  scene.add(laserInst);

  // Pre-allocated scratch vectors for zero-GC evaluateAt(t)
  const laserOrigin = new THREE.Vector3();
  const laserTarget = new THREE.Vector3();
  const laserDir = new THREE.Vector3();
  const laserUp = new THREE.Vector3(0, 1, 0);
  const laserQuat = new THREE.Quaternion();
  const laserScale = new THREE.Vector3();

  const skyLasers: DeterministicAnimated = {
    evaluateAt(t: number): void {
      for (let i = 0; i < laserCfgs.length; i++) {
        const lc = laserCfgs[i];
        laserOrigin.set(lc.origin[0], lc.origin[1], lc.origin[2]);
        // Slow cinematic skyline sweep across Victoria Harbour
        const sweep = Math.sin(t * 0.24 + i * 2.1) * lc.sweep_rad * 115;
        laserTarget.set(lc.target[0] + sweep, lc.target[1], lc.target[2]);
        laserDir.subVectors(laserTarget, laserOrigin);
        const len = Math.max(1.0, laserDir.length());
        laserDir.divideScalar(len);
        laserQuat.setFromUnitVectors(laserUp, laserDir);
        laserScale.set(1, len, 1);
        mat4.compose(laserOrigin, laserQuat, laserScale);
        laserInst.setMatrixAt(i, mat4);
      }
      laserInst.instanceMatrix.needsUpdate = true;
    },
  };
  skyLasers.evaluateAt(0);

  return {
    coneMesh,
    barrierMesh,
    skyLasers,
    instanceStats: {
      streetlamps: lampTransforms.length,
      chevrons: chCount,
      windowPanels: windowPanels.length,
      cones: coneCfg.instances.length,
      barriers: wbCfg.instances.length,
      laneStripes: stripePositions.length,
    },
  };
}
