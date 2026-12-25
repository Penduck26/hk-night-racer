import * as THREE from 'three/webgpu';
import {
  Fn,
  If,
  Loop,
  abs,
  cameraPosition,
  clamp,
  cross,
  dFdx,
  dFdy,
  dot,
  float,
  length,
  max,
  mix,
  normalView,
  normalize,
  positionViewDirection,
  positionWorld,
  smoothstep,
  tangentView,
  texture,
  uv,
  vec3,
} from 'three/tsl';
import type { LayoutConfig } from '../core/layoutTypes';
import type { SeededRNG } from '../core/rng';
import { uPomEnabled, uWetness } from '../core/quality';
import type { TrackSpline } from '../world/trackSpline';

interface AshlarTextures {
  albedo: THREE.CanvasTexture;
  normal: THREE.DataTexture;
  height: THREE.DataTexture;
}

/**
 * Deterministically synthesizes Hong Kong Central historic dressed granite / ashlar retaining wall
 * textures aligned to refs/04_central_stonewall.png (zero external network fetches, zero 404s):
 * - Albedo: warm weathered granite blocks (#7D725B - #5A5243) + mossy damp mortar joints
 * - Height: THREE.NoColorSpace linear 8-bit height map (deep recessed mortar -> raised chamfered ashlar blocks)
 * - Normal: THREE.NoColorSpace tangent-space normal map derived via Sobel gradient of height field
 */
function createAshlarGraniteTextures(rng: SeededRNG): AshlarTextures {
  const size = 512;
  const heightField = new Float32Array(size * size);

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const ctx = albedoCanvas.getContext('2d')!;

  // Dark recessed damp mortar base
  ctx.fillStyle = '#2b2822';
  ctx.fillRect(0, 0, size, size);

  // Irregular dressed ashlar granite courses (8 courses vertically, staggered varied block lengths)
  const rows = 8;
  const rowH = size / rows;
  const mortar = 5;

  interface BlockRect {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    r: number;
    g: number;
    b: number;
    elev: number;
  }
  const blocks: BlockRect[] = [];

  for (let row = 0; row < rows; row++) {
    const y0 = Math.round(row * rowH);
    const y1 = Math.round((row + 1) * rowH);
    let x = row % 2 === 0 ? 0 : Math.round(rng.range(28, 72));
    const startX = x;

    while (x < size + startX) {
      const bw = Math.round(rng.range(64, 126));
      const bx0 = x % size;
      const bx1 = bx0 + bw;
      // Warm HK weathered granite palette (#625846 .. #8a7e64)
      const baseLum = rng.range(0.84, 1.16);
      const r = Math.min(255, Math.round(122 * baseLum + rng.range(-8, 8)));
      const g = Math.min(255, Math.round(110 * baseLum + rng.range(-6, 6)));
      const b = Math.min(255, Math.round(86 * baseLum + rng.range(-6, 6)));
      const elev = rng.range(0.76, 1.0);

      if (bx1 <= size) {
        blocks.push({ x0: bx0, y0, x1: bx1, y1, r, g, b, elev });
      } else {
        // Wrap seamlessly across X tile boundary
        blocks.push({ x0: bx0, y0, x1: size, y1, r, g, b, elev });
        blocks.push({ x0: 0, y0, x1: bx1 - size, y1, r, g, b, elev });
      }
      x += bw;
    }
  }

  // Rasterize ashlar blocks into both Albedo canvas and linear Height buffer
  const imgData = ctx.getImageData(0, 0, size, size);
  const px = imgData.data;

  // Pre-seed deterministic mineral speckle
  const grain = new Float32Array(size * size);
  for (let i = 0; i < grain.length; i++) {
    grain[i] = rng.next();
  }

  for (const bl of blocks) {
    for (let y = bl.y0; y < bl.y1; y++) {
      const dyEdge = Math.min(y - bl.y0, bl.y1 - 1 - y);
      for (let x = bl.x0; x < bl.x1; x++) {
        const dxEdge = Math.min(x - bl.x0, bl.x1 - 1 - x);
        const edgeDist = Math.min(dxEdge, dyEdge);
        const idx = y * size + x;
        const gVal = grain[idx];

        if (edgeDist < mortar * 0.5) {
          // Deep recessed mortar joint
          const h = 0.08 + gVal * 0.06;
          heightField[idx] = h;
          px[idx * 4] = Math.round(36 + gVal * 14);
          px[idx * 4 + 1] = Math.round(35 + gVal * 14);
          px[idx * 4 + 2] = Math.round(28 + gVal * 10);
          px[idx * 4 + 3] = 255;
        } else {
          // Beveled dressed granite face with subtle chisel relief
          const bevel = Math.min(1.0, (edgeDist - mortar * 0.5) / 8.0);
          const chisel = Math.sin(x * 0.22 + y * 0.14) * 0.035 + (gVal - 0.5) * 0.08;
          const h = Math.max(0.15, Math.min(1.0, (0.25 + 0.75 * bevel) * bl.elev + chisel));
          heightField[idx] = h;

          // Subtle darker wet-moss shading along top/bottom mortar edge
          const ao = 0.72 + 0.28 * bevel;
          const speckle = 0.88 + gVal * 0.24;
          px[idx * 4] = Math.min(255, Math.max(0, Math.round(bl.r * ao * speckle)));
          px[idx * 4 + 1] = Math.min(255, Math.max(0, Math.round(bl.g * ao * speckle)));
          px[idx * 4 + 2] = Math.min(255, Math.max(0, Math.round(bl.b * ao * speckle)));
          px[idx * 4 + 3] = 255;
        }
      }
    }
  }
  ctx.putImageData(imgData, 0, 0);

  const albedo = new THREE.CanvasTexture(albedoCanvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.RepeatWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  albedo.anisotropy = 8;
  albedo.needsUpdate = true;

  // Height DataTexture strictly in THREE.NoColorSpace (linear height for POM)
  const heightBytes = new Uint8Array(size * size * 4);
  const normalBytes = new Uint8Array(size * size * 4);

  const sampleH = (x: number, y: number): number => {
    const sx = ((x % size) + size) % size;
    const sy = ((y % size) + size) % size;
    return heightField[sy * size + sx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const hv = Math.round(Math.max(0, Math.min(1, heightField[idx])) * 255);
      heightBytes[idx * 4] = hv;
      heightBytes[idx * 4 + 1] = hv;
      heightBytes[idx * 4 + 2] = hv;
      heightBytes[idx * 4 + 3] = 255;

      // Sobel tangent-space normal from height field
      const tl = sampleH(x - 1, y - 1);
      const t = sampleH(x, y - 1);
      const tr = sampleH(x + 1, y - 1);
      const l = sampleH(x - 1, y);
      const r = sampleH(x + 1, y);
      const bl = sampleH(x - 1, y + 1);
      const b = sampleH(x, y + 1);
      const br = sampleH(x + 1, y + 1);

      const dX = (tr + 2 * r + br - (tl + 2 * l + bl)) * 3.4;
      const dY = (bl + 2 * b + br - (tl + 2 * t + tr)) * 3.4;
      const nz = 1.0;
      const invLen = 1.0 / Math.hypot(dX, dY, nz);
      const nx = -dX * invLen;
      const ny = dY * invLen;
      const nzz = nz * invLen;

      normalBytes[idx * 4] = Math.round((nx * 0.5 + 0.5) * 255);
      normalBytes[idx * 4 + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normalBytes[idx * 4 + 2] = Math.round((nzz * 0.5 + 0.5) * 255);
      normalBytes[idx * 4 + 3] = 255;
    }
  }

  const height = new THREE.DataTexture(heightBytes, size, size, THREE.RGBAFormat);
  height.colorSpace = THREE.NoColorSpace;
  height.wrapS = THREE.RepeatWrapping;
  height.wrapT = THREE.RepeatWrapping;
  height.minFilter = THREE.LinearMipmapLinearFilter;
  height.magFilter = THREE.LinearFilter;
  height.generateMipmaps = true;
  height.needsUpdate = true;

  const normal = new THREE.DataTexture(normalBytes, size, size, THREE.RGBAFormat);
  normal.colorSpace = THREE.NoColorSpace;
  normal.wrapS = THREE.RepeatWrapping;
  normal.wrapT = THREE.RepeatWrapping;
  normal.minFilter = THREE.LinearMipmapLinearFilter;
  normal.magFilter = THREE.LinearFilter;
  normal.generateMipmaps = true;
  normal.needsUpdate = true;

  return { albedo, normal, height };
}

/**
 * Builds Zone 2 Central Historic Granite Retaining Wall (refs/04_central_stonewall.png, 1 draw call)
 * snapped +0.008m in front of track.glb's stonewall with Distance-Gated POM:
 * - Precomputes dFdx/dFdy OUTSIDE Loop and samples height/albedo/normal via .grad(ddx, ddy)
 * - Uses THREE.NoColorSpace linear height map
 * - Smoothly fades POM depth out across 4m–10m back to standard tangent-space normal mapping
 * - Controlled by uPomEnabled (Desktop High = 1.0, Balanced / Mobile = 0.0)
 * - shadowSide: THREE.DoubleSide
 */
export function buildZone2StonewallPom(
  scene: THREE.Scene,
  layout: LayoutConfig,
  spline: TrackSpline,
  rng: SeededRNG
): THREE.Mesh {
  const sw = layout.zones.zone2_central.granite_stonewall;
  const startIdx = sw.start_point_index * spline.samplesPerSeg;
  const endIdx = sw.end_point_index * spline.samplesPerSeg;
  const segCount = Math.max(2, endIdx - startIdx);
  // Snapped 0.008m inward from track.glb stonewall face (-sw.lateral_offset_m)
  const faceLat = -(sw.lateral_offset_m - 0.008);
  const yBot = -0.15;
  const yTop = sw.height_m;
  const wallH = yTop - yBot;

  const vertCount = (segCount + 1) * 2;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  let runLen = 0;
  for (let i = 0; i <= segCount; i++) {
    const sIdx = startIdx + i;
    const s = spline.getSample(sIdx);
    if (i > 0) {
      const prev = spline.getSample(sIdx - 1);
      runLen += s.point.distanceTo(prev.point);
    }

    const wx = s.point.x + s.rightH.x * faceLat;
    const wz = s.point.z + s.rightH.z * faceLat;
    // Wall face normal points inward toward road center (+rightH)
    const nx = s.rightH.x;
    const nz = s.rightH.z;
    const uCoord = runLen * 0.28;

    const bi = i * 2;
    positions[bi * 3] = wx;
    positions[bi * 3 + 1] = s.point.y + yBot;
    positions[bi * 3 + 2] = wz;
    normals[bi * 3] = nx;
    normals[bi * 3 + 1] = 0;
    normals[bi * 3 + 2] = nz;
    uvs[bi * 2] = uCoord;
    uvs[bi * 2 + 1] = 0.0;

    const ti = bi + 1;
    positions[ti * 3] = wx;
    positions[ti * 3 + 1] = s.point.y + yTop;
    positions[ti * 3 + 2] = wz;
    normals[ti * 3] = nx;
    normals[ti * 3 + 1] = 0;
    normals[ti * 3 + 2] = nz;
    uvs[ti * 2] = uCoord;
    uvs[ti * 2 + 1] = wallH * 0.28;
  }

  const indices = new Uint32Array(segCount * 6);
  let ptr = 0;
  for (let i = 0; i < segCount; i++) {
    const b0 = i * 2;
    const t0 = b0 + 1;
    const b1 = (i + 1) * 2;
    const t1 = b1 + 1;
    // Front face points +rightH (toward road)
    indices[ptr++] = b0;
    indices[ptr++] = b1;
    indices[ptr++] = t1;
    indices[ptr++] = b0;
    indices[ptr++] = t1;
    indices[ptr++] = t0;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeTangents();

  const { albedo, normal: normalTex, height: heightTex } = createAshlarGraniteTextures(rng);

  // =========================================================================
  // Distance-Gated POM TSL Shader (4m–10m smooth fade back to normal map)
  // =========================================================================
  const mat = new THREE.MeshPhysicalNodeMaterial({
    metalness: 0.04,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    shadowSide: THREE.DoubleSide,
    side: THREE.DoubleSide,
  });

  const baseUv = uv();
  // Precompute UV screen-space derivatives strictly OUTSIDE Loop for .grad()
  const uvDdx = dFdx(baseUv);
  const uvDdy = dFdy(baseUv);

  const camDist = length(cameraPosition.sub(positionWorld));
  // 4m–10m smooth fade back to normal-mapped surface, gated by Desktop High uPomEnabled
  const pomWeight = float(1.0).sub(smoothstep(float(4.0), float(10.0), camDist)).mul(uPomEnabled);

  const computePomUv = Fn(() => {
    const outUv = baseUv.toVar();

    If(pomWeight.greaterThan(0.01), () => {
      // View direction in view space projected into tangent space via tangentView/bitangent/normalView
      const viewDirView = normalize(positionViewDirection);
      const tV = tangentView.xyz;
      const nV = normalView;
      const bV = normalize(cross(nV, tV));
      const viewTS = normalize(
        vec3(
          dot(tV, viewDirView),
          dot(bV, viewDirView),
          max(abs(dot(nV, viewDirView)), float(0.22))
        )
      );

      const heightScale = float(0.055).mul(pomWeight);
      const numSteps = float(7.0);
      const layerDepth = float(1.0).div(numSteps);
      const deltaUv = viewTS.xy.div(max(viewTS.z, float(0.22))).mul(heightScale).div(numSteps);

      const curUv = baseUv.toVar();
      const curLayer = float(0.0).toVar();
      const curH = texture(heightTex, curUv).grad(uvDdx, uvDdy).r.toVar();

      Loop(7, () => {
        If(curLayer.lessThan(float(1.0).sub(curH)), () => {
          curUv.subAssign(deltaUv);
          curH.assign(texture(heightTex, curUv).grad(uvDdx, uvDdy).r);
          curLayer.addAssign(layerDepth);
        });
      });

      // Linear refinement between last two layers to eliminate stair-stepping
      const prevUv = curUv.add(deltaUv);
      const prevH = texture(heightTex, prevUv).grad(uvDdx, uvDdy).r;
      const afterDepth = float(1.0).sub(curH).sub(curLayer);
      const beforeDepth = float(1.0).sub(prevH).sub(curLayer.sub(layerDepth));
      const denom = max(abs(afterDepth.sub(beforeDepth)), float(0.0001));
      const interp = clamp(afterDepth.div(denom), float(0.0), float(1.0));
      outUv.assign(mix(curUv, prevUv, interp));
    });

    return outUv;
  });

  const finalUv = computePomUv();
  const stoneColor = texture(albedo, finalUv).grad(uvDdx, uvDdy).rgb;
  const stoneHeight = texture(heightTex, finalUv).grad(uvDdx, uvDdy).r;
  const stoneNormalTS = texture(normalTex, finalUv).grad(uvDdx, uvDdy).rgb.mul(2.0).sub(1.0);

  // Subtle damp rain darkening near bottom curb & deep mortar joints
  const dampMortar = mix(float(0.76), float(1.0), smoothstep(float(0.1), float(0.45), stoneHeight));
  const rainDark = mix(float(1.0), float(0.80), uWetness.mul(0.65));

  mat.colorNode = clamp(stoneColor.mul(dampMortar).mul(rainDark), vec3(0.0), vec3(1.0));
  // Damp dressed granite: matte faces (0.82) with slight rain sheen in wet night (0.58)
  mat.roughnessNode = clamp(mix(float(0.86), float(0.56), uWetness.mul(0.55)), float(0.35), float(0.92));

  // Reconstruct view-space normal from tangent-space ashlar normal map
  const tBasis = tangentView.xyz;
  const nBasis = normalView;
  const bBasis = normalize(cross(nBasis, tBasis));
  const nts = normalize(vec3(stoneNormalTS.x.mul(1.2), stoneNormalTS.y.mul(1.2), max(stoneNormalTS.z, float(0.1))));
  const viewPerturbedNormal = normalize(
    tBasis.mul(nts.x).add(bBasis.mul(nts.y)).add(nBasis.mul(nts.z))
  );
  mat.normalNode = normalize(mix(nBasis, viewPerturbedNormal, float(0.92)));

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'lookdev_zone2_stonewall_pom';
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  scene.add(mesh);
  return mesh;
}
