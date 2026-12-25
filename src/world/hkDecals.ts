import * as THREE from 'three/webgpu';
import { clamp, float, sin, uv, vec3, vec4 } from 'three/tsl';
import type { LayoutConfig } from '../core/layoutTypes';
import type { SeededRNG } from '../core/rng';
import type { DeterministicAnimated } from '../core/clock';
import { uElapsed } from '../core/clock';
import type { TrackSpline } from './trackSpline';

export interface HkDecalSystem {
  animated: DeterministicAnimated;
  decalCount: number;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

function finalizeTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawDownArrow(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number): void {
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.16, cy - size * 0.45);
  ctx.lineTo(cx + size * 0.16, cy - size * 0.45);
  ctx.lineTo(cx + size * 0.16, cy + size * 0.05);
  ctx.lineTo(cx + size * 0.42, cy + size * 0.05);
  ctx.lineTo(cx, cy + size * 0.5);
  ctx.lineTo(cx - size * 0.42, cy + size * 0.05);
  ctx.lineTo(cx - size * 0.16, cy + size * 0.05);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** Zone 1: Highway-Blue Approach Gantry ("All Districts 往各區" | "Central 中區") */
function createApproachBlueSignTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(1024, 256);
  ctx.fillStyle = '#114a9e';
  drawRoundedRect(ctx, 8, 8, 1008, 240, 18);
  ctx.fill();
  ctx.lineWidth = 10;
  ctx.strokeStyle = '#f2f6ff';
  ctx.stroke();

  // Vertical divider between left lane & 2 right lanes
  ctx.fillStyle = '#f2f6ff';
  ctx.fillRect(368, 18, 6, 220);

  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffffff';

  // Left panel: All Districts / 往各區
  ctx.font = '700 44px "Inter", "Arial", sans-serif';
  ctx.fillText('All Districts', 188, 76);
  ctx.font = '700 50px "PingFang HK", "Microsoft JhengHei", sans-serif';
  ctx.fillText('往各區', 188, 138);
  drawDownArrow(ctx, 188, 198, 68);

  // Right panel: Central / 中區
  ctx.font = '700 50px "Inter", "Arial", sans-serif';
  ctx.fillText('Central', 690, 76);
  ctx.font = '700 54px "PingFang HK", "Microsoft JhengHei", sans-serif';
  ctx.fillText('中區', 690, 138);
  drawDownArrow(ctx, 560, 198, 68);
  drawDownArrow(ctx, 820, 198, 68);

  return finalizeTexture(c);
}

/** Zone 1: HKeToll Electronic Toll Matrix ($8 / $12.5 / $20 / $25 + eT logo) */
function createHKeTollTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(768, 256);
  ctx.fillStyle = '#0c0e12';
  drawRoundedRect(ctx, 4, 4, 760, 248, 14);
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#3c4658';
  ctx.stroke();

  // Subtle LED dot grid lines
  ctx.fillStyle = 'rgba(255, 160, 50, 0.06)';
  for (let y = 16; y < 244; y += 12) {
    ctx.fillRect(14, y, 740, 2);
  }

  // Top header bar
  ctx.fillStyle = '#28d8ff';
  ctx.font = '800 30px "Inter", sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('HKeToll  易通行', 34, 46);

  // 2x2 Amber LED Fare Matrix
  const entries: Array<[number, number, string, string]> = [
    [42, 122, 'MOTO', '$8'],
    [340, 122, 'TAXI', '$12.5'],
    [42, 206, 'CAR', '$20'],
    [340, 206, 'BUS/HGV', '$25'],
  ];

  for (const [x, y, label, price] of entries) {
    ctx.fillStyle = '#c8e4ff';
    ctx.font = '700 22px "Inter", sans-serif';
    ctx.fillText(label, x, y - 4);
    ctx.fillStyle = '#ff9c2a';
    ctx.shadowColor = '#ff7b00';
    ctx.shadowBlur = 12;
    ctx.font = '800 54px "Inter", monospace';
    ctx.fillText(price, x + 114, y + 6);
    ctx.shadowBlur = 0;
  }

  // Cyan glowing eT emblem bottom-right
  ctx.fillStyle = '#0b3a66';
  drawRoundedRect(ctx, 646, 152, 94, 78, 14);
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#2ee6ff';
  ctx.stroke();
  ctx.fillStyle = '#3cf0ff';
  ctx.font = '900 48px "Inter", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('eT', 693, 208);

  return finalizeTexture(c);
}

/** Zone 1: Split Exit 3-Panel Blue Gantry (Kennedy Town | Sai Ying Pun・Sheung Wan | Central) */
function createSplitGantryTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(1024, 192);
  ctx.fillStyle = '#114c9e';
  drawRoundedRect(ctx, 6, 6, 1012, 180, 12);
  ctx.fill();
  ctx.lineWidth = 7;
  ctx.strokeStyle = '#eef4ff';
  ctx.stroke();

  // Dividers
  ctx.fillStyle = '#eef4ff';
  ctx.fillRect(310, 12, 5, 168);
  ctx.fillRect(674, 12, 5, 168);

  const drawExitBox = (x: number, y: number, code: string) => {
    ctx.fillStyle = '#ffffff';
    drawRoundedRect(ctx, x, y, 52, 34, 5);
    ctx.fill();
    ctx.fillStyle = '#0c1018';
    ctx.font = '800 24px "Inter", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(code, x + 26, y + 25);
  };

  const drawRoute4 = (x: number, y: number) => {
    ctx.fillStyle = '#f5c418';
    drawRoundedRect(ctx, x, y, 42, 34, 6);
    ctx.fill();
    ctx.fillStyle = '#111418';
    ctx.font = '900 24px "Inter", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('4', x + 21, y + 26);
  };

  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffffff';

  // Panel 1: Kennedy Town / 堅尼地城
  ctx.font = '700 28px "Inter", sans-serif';
  ctx.fillText('Kennedy Town', 158, 52);
  ctx.font = '700 32px "PingFang HK", "Microsoft JhengHei", sans-serif';
  ctx.fillText('堅尼地城', 158, 96);
  drawExitBox(42, 126, '1B');
  drawDownArrow(ctx, 158, 144, 46);
  drawRoute4(222, 126);

  // Panel 2: Sai Ying Pun · Sheung Wan / 西營盤・上環
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 24px "Inter", sans-serif';
  ctx.fillText('Sai Ying Pun · Sheung Wan', 492, 50);
  ctx.font = '700 32px "PingFang HK", "Microsoft JhengHei", sans-serif';
  ctx.fillText('西營盤・上環', 492, 96);
  drawExitBox(366, 126, '1A');
  drawDownArrow(ctx, 514, 144, 46);

  // Panel 3: Central / 中區
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 32px "Inter", sans-serif';
  ctx.fillText('Central', 846, 52);
  ctx.font = '700 34px "PingFang HK", "Microsoft JhengHei", sans-serif';
  ctx.fillText('中區', 846, 96);
  drawExitBox(708, 126, '1A');
  drawDownArrow(ctx, 814, 144, 46);
  drawRoute4(872, 126);
  drawDownArrow(ctx, 956, 144, 46);

  return finalizeTexture(c);
}

/** Zone 2: Circular HK No Right Turn Sign (transparent background) */
function createNoRightTurnTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.clearRect(0, 0, 256, 256);

  // White inner disk
  ctx.beginPath();
  ctx.arc(128, 128, 114, 0, Math.PI * 2);
  ctx.fillStyle = '#f8f8f8';
  ctx.fill();

  // Bold red outer ring
  ctx.lineWidth = 24;
  ctx.strokeStyle = '#dc1e28';
  ctx.stroke();

  // Black right-turn arrow
  ctx.strokeStyle = '#121418';
  ctx.fillStyle = '#121418';
  ctx.lineWidth = 22;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(96, 186);
  ctx.lineTo(96, 116);
  ctx.quadraticCurveTo(96, 92, 124, 92);
  ctx.lineTo(154, 92);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(146, 64);
  ctx.lineTo(188, 92);
  ctx.lineTo(146, 120);
  ctx.closePath();
  ctx.fill();

  // Red diagonal prohibition slash
  ctx.strokeStyle = '#dc1e28';
  ctx.lineWidth = 20;
  ctx.beginPath();
  ctx.moveTo(54, 54);
  ctx.lineTo(202, 202);
  ctx.stroke();

  return finalizeTexture(c);
}

/** Zone 2/3: Storefront / Tower Brand Fascia */
function createBrandBannerTexture(
  bg: string,
  border: string,
  mainText: string,
  subText: string,
  textColor = '#ffffff'
): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 128);
  ctx.fillStyle = bg;
  drawRoundedRect(ctx, 4, 4, 504, 120, 10);
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = border;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = textColor;
  ctx.font = '800 46px "Inter", "PingFang HK", "Microsoft JhengHei", sans-serif';
  ctx.fillText(mainText, 256, 68);
  if (subText) {
    ctx.font = '700 28px "PingFang HK", "Microsoft JhengHei", sans-serif';
    ctx.fillText(subText, 256, 106);
  }
  return finalizeTexture(c);
}

/** Zone 3: Hysan Place Giant Electric-Blue Commercial LED Mega-Screen */
function createHysanScreenTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 340);
  const grad = ctx.createLinearGradient(0, 0, 512, 340);
  grad.addColorStop(0, '#0a3ad6');
  grad.addColorStop(0.48, '#1d82ff');
  grad.addColorStop(1, '#4ce2ff');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 340);

  // Architectural luminous wave bands
  ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
  for (let i = 0; i < 6; i++) {
    ctx.beginPath();
    ctx.ellipse(256, 40 + i * 56, 260, 22, -0.14, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = '#7cf0ff';
  ctx.shadowBlur = 18;
  ctx.font = '900 58px "Inter", sans-serif';
  ctx.fillText('HYSAN PLACE', 256, 148);
  ctx.font = '700 34px "PingFang HK", "Microsoft JhengHei", sans-serif';
  ctx.fillText('希 慎 廣 場  ·  CAUSEWAY BAY', 256, 206);
  ctx.shadowBlur = 0;

  ctx.strokeStyle = 'rgba(255,255,255,0.75)';
  ctx.lineWidth = 4;
  ctx.strokeRect(18, 18, 476, 304);

  return finalizeTexture(c);
}

/** Zone 3: Vertical HK Neon Signboard (traditional Hong Kong vertical typography) */
function createVerticalNeonTexture(
  chars: string[],
  bg: string,
  border: string,
  fg: string
): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(160, 512);
  ctx.fillStyle = bg;
  drawRoundedRect(ctx, 8, 8, 144, 496, 14);
  ctx.fill();
  ctx.lineWidth = 8;
  ctx.strokeStyle = border;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = fg;
  ctx.shadowColor = border;
  ctx.shadowBlur = 16;
  ctx.font = '900 76px "PingFang HK", "Microsoft JhengHei", serif';
  const step = 420 / Math.max(1, chars.length);
  for (let i = 0; i < chars.length; i++) {
    ctx.fillText(chars[i], 80, 96 + i * step);
  }
  ctx.shadowBlur = 0;
  return finalizeTexture(c);
}

/**
 * Helper: places a double-sided / front-facing crisp decal plane using the exact spline road frame
 * so gap to the underlying GLB surface is strictly <= 0.01m (zero floating, zero z-fighting).
 */
function addRoadFrameDecal(
  scene: THREE.Scene,
  spline: TrackSpline,
  sampleIdx: number,
  localRight: number,
  localForward: number,
  localUp: number,
  width: number,
  height: number,
  texture: THREE.CanvasTexture,
  emissiveIntensity = 1.6,
  transparent = false,
  faceForward = false
): THREE.Mesh {
  const s = spline.getSample(sampleIdx);
  const mat = new THREE.MeshStandardMaterial({
    map: texture,
    emissiveMap: texture,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity,
    roughness: 0.24,
    metalness: 0.08,
    transparent,
    alphaTest: transparent ? 0.08 : 0,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    side: THREE.DoubleSide,
    shadowSide: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), mat);
  const m = new THREE.Matrix4();
  spline.composeFrameMatrix(s, localRight, localForward, localUp, m);
  mesh.position.setFromMatrixPosition(m);
  mesh.rotation.setFromRotationMatrix(m);
  if (faceForward) {
    mesh.rotateY(Math.PI);
  }
  scene.add(mesh);
  return mesh;
}

export function buildHongKongDecals(
  scene: THREE.Scene,
  layout: LayoutConfig,
  spline: TrackSpline,
  rng: SeededRNG
): HkDecalSystem {
  let decalCount = 0;

  // =========================================================================
  // ZONE 1: Approach Blue Gantry, HKeToll Matrix & Split 3-Panel Gantry
  // =========================================================================
  const z1 = layout.zones.zone1_tunnel;
  const ag = z1.approach_gantry;
  const agIdx = spline.sampleIndexFromControl(ag.spline_point_index, ag.t_fraction);
  const agClr = ag.clearance_m;

  // Blue Gantry box in track.glb sits at forward = -0.50, thickness 0.16 (front face at -0.58).
  // Snap decal at -0.588 -> gap = 0.008m <= 0.01m!
  addRoadFrameDecal(
    scene,
    spline,
    agIdx,
    0.0,
    -0.588,
    agClr + 1.65,
    12.7,
    2.14,
    createApproachBlueSignTexture(),
    1.45
  );
  decalCount++;

  // HKeToll box in track.glb sits at (-0.2, -0.50, clr+3.65), thickness 0.24 (front face at -0.62).
  // Snap decal at -0.628 -> gap = 0.008m <= 0.01m!
  addRoadFrameDecal(
    scene,
    spline,
    agIdx,
    -0.2,
    -0.628,
    agClr + 3.65,
    5.35,
    1.6,
    createHKeTollTexture(),
    2.1
  );
  decalCount++;

  // Split 3-Panel Gantry box sits at (0.0, 0.0, 5.0), thickness 0.18 (front face at -0.09).
  // Snap decal at -0.098 -> gap = 0.008m <= 0.01m!
  const sg = z1.split_gantry;
  const sgIdx = spline.sampleIndexFromControl(sg.spline_point_index, sg.t_fraction);
  addRoadFrameDecal(
    scene,
    spline,
    sgIdx,
    0.0,
    -0.098,
    sg.clearance_m,
    11.5,
    1.5,
    createSplitGantryTexture(),
    1.55
  );
  decalCount++;

  // =========================================================================
  // ZONE 2: Circular No Right Turn Sign + Bank of America Crown Sign
  // =========================================================================
  const z2 = layout.zones.zone2_central;
  const sw = z2.granite_stonewall;
  const nrtIdx = spline.sampleIndexFromControl(
    sw.no_right_turn_sign_spline_index,
    sw.no_right_turn_sign_t
  );
  const railLat = spline.halfWidth + 0.72;
  // Sign box in track.glb is at (-railLat - 0.18, -0.06, 2.45), thickness 0.05 (front face -0.085)
  addRoadFrameDecal(
    scene,
    spline,
    nrtIdx,
    -railLat - 0.18,
    -0.093,
    2.45,
    0.66,
    0.66,
    createNoRightTurnTexture(),
    1.1,
    true
  );
  decalCount++;

  // Bank of America crown sign facing Central uphill climb & boulevard
  const boa = z2.landmarks.find((l) => l.id === 'boa_tower');
  if (boa) {
    const boaTex = createBrandBannerTexture('#121a2a', '#ff2438', 'BANK OF AMERICA', '美國銀行中心', '#eef6ff');
    const boaMat = new THREE.MeshStandardMaterial({
      map: boaTex,
      emissiveMap: boaTex,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 2.2,
      roughness: 0.25,
      side: THREE.DoubleSide,
    });
    const boaMesh = new THREE.Mesh(new THREE.PlaneGeometry(16.5, 4.1), boaMat);
    boaMesh.position.set(boa.position[0], boa.height_m - 4.2, boa.position[2] - boa.footprint_m[1] * 0.5 - 0.25);
    boaMesh.rotation.y = Math.PI;
    scene.add(boaMesh);
    decalCount++;
  }

  // =========================================================================
  // ZONE 3: Hysan Place Giant Blue LED Screen + citibank / HSBC + 44 Vertical HK Neon Boards
  // =========================================================================
  const z3 = layout.zones.zone3_causeway_bay;
  const hys = z3.hysan_mega_led;
  const hysIdx = spline.sampleIndexFromControl(hys.spline_point_index, hys.t_fraction);
  const hs = spline.getSample(hysIdx);
  const hysTex = createHysanScreenTexture();

  // Crisp signage decal snapped onto the Hysan screen front face
  const hysDecalMat = new THREE.MeshStandardMaterial({
    map: hysTex,
    emissiveMap: hysTex,
    emissive: new THREE.Color(0x66c8ff),
    emissiveIntensity: 2.1,
    roughness: 0.18,
    side: THREE.DoubleSide,
  });
  const hysPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(hys.screen_size_m[0], hys.screen_size_m[1]),
    hysDecalMat
  );
  // Position snapped 0.008m inward from the Hysan building front face on outer left side
  const hysLat = -(hys.lateral_offset_m - 0.18);
  hysPanel.position.set(
    hs.point.x + hs.rightH.x * hysLat,
    hs.point.y + hys.screen_center_y_m,
    hs.point.z + hs.rightH.z * hysLat
  );
  hysPanel.rotation.y = Math.atan2(hs.rightH.x, hs.rightH.z);
  scene.add(hysPanel);
  decalCount++;

  // Storefront fascias: citibank 花旗銀行 (left) & HSBC 滙豐 (right)
  const citiTex = createBrandBannerTexture('#0e49b8', '#48a4ff', 'citibank', '花旗銀行', '#ffffff');
  const hsbcTex = createBrandBannerTexture('#f4f6fa', '#e61e28', 'HSBC  滙豐', '香港上海滙豐銀行', '#d61822');

  const ncc = z3.neon_commercial_corridor;
  for (const fascia of ncc.storefront_fascias) {
    const fIdx = spline.sampleIndexFromControl(fascia.spline_point_index, 0.25);
    const fs = spline.getSample(fIdx);
    const isLeft = fascia.side === 'left';
    const lat = (isLeft ? -1 : 1) * (ncc.corridor_offset_m - 3.65);
    const tex = isLeft ? citiTex : hsbcTex;
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      emissiveMap: tex,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 1.5,
      roughness: 0.28,
      side: THREE.DoubleSide,
    });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(11.0, 2.4), mat);
    m.position.set(
      fs.point.x + fs.rightH.x * lat,
      fs.point.y + 4.3,
      fs.point.z + fs.rightH.z * lat
    );
    const faceDirX = isLeft ? fs.rightH.x : -fs.rightH.x;
    const faceDirZ = isLeft ? fs.rightH.z : -fs.rightH.z;
    m.rotation.y = Math.atan2(faceDirX, faceDirZ);
    scene.add(m);
    decalCount++;
  }

  // Dense Vertical HK Neon Lightboxes (4 palettes × InstancedMesh = only 4 draw calls for 44 boards!)
  const neonSpecs: Array<{ chars: string[]; bg: string; border: string; fg: string }> = [
    { chars: ['珠', '寶', '金', '行'], bg: '#26060c', border: '#ff2840', fg: '#ffd468' },
    { chars: ['海', '鮮', '酒', '家'], bg: '#061430', border: '#2288ff', fg: '#eef8ff' },
    { chars: ['大', '押', '鐘', '錶'], bg: '#261404', border: '#ffb81c', fg: '#fff4d4' },
    { chars: ['藥', '房', '電', '器'], bg: '#042228', border: '#22e8ff', fg: '#ffffff' },
  ];

  const neonStart = ncc.start_point_index * spline.samplesPerSeg;
  const neonEnd = ncc.end_point_index * spline.samplesPerSeg;
  const totalNeons = ncc.vertical_neon_sign_count;
  const perPalette = Math.ceil(totalNeons / neonSpecs.length);
  const neonGeo = new THREE.BoxGeometry(1.45, 4.4, 0.22);
  const dummy = new THREE.Object3D();

  for (let p = 0; p < neonSpecs.length; p++) {
    const spec = neonSpecs[p];
    const tex = createVerticalNeonTexture(spec.chars, spec.bg, spec.border, spec.fg);
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      emissiveMap: tex,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 1.9,
      roughness: 0.25,
      shadowSide: THREE.DoubleSide,
    });
    const inst = new THREE.InstancedMesh(neonGeo, mat, perPalette);
    inst.name = `inst_zone3_hk_neon_sign_palette_${p}`;

    let count = 0;
    for (let i = p; i < totalNeons && count < perPalette; i += neonSpecs.length) {
      const frac = (i + 0.5) / totalNeons;
      const sIdx = Math.round(neonStart + frac * (neonEnd - neonStart));
      const s = spline.getSample(sIdx);
      const side = i % 2 === 0 ? -1 : 1;
      const lat = side * (spline.halfWidth + 2.35 + rng.range(0.0, 1.3));
      const elev = rng.range(ncc.elevation_range_m[0], ncc.elevation_range_m[1] - 2.0);
      dummy.position.set(
        s.point.x + s.rightH.x * lat,
        s.point.y + elev,
        s.point.z + s.rightH.z * lat
      );
      // Projecting perpendicular to the street so drivers see the vertical neon faces head-on!
      dummy.rotation.set(0, Math.atan2(s.forwardH.x, s.forwardH.z), 0);
      const scaleY = rng.range(0.82, 1.22);
      dummy.scale.set(1, scaleY, 1);
      dummy.updateMatrix();
      inst.setMatrixAt(count, dummy.matrix);
      count++;
    }
    inst.count = count;
    inst.instanceMatrix.needsUpdate = true;
    scene.add(inst);
    decalCount++;
  }

  // =========================================================================
  // ZONE 4: Victoria Harbour Animated Chromatic Reflection Water Plane (refs/10, 1 DC, TSL uElapsed)
  // =========================================================================
  const wp = layout.zones.zone4_harbour_waterfront.water_plane;
  const waterGeo = new THREE.PlaneGeometry(wp.size_m[0], wp.size_m[1], 1, 1);
  waterGeo.rotateX(-Math.PI * 0.5);
  const waterMat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
  });
  const wuv = uv();
  // Fine harbour wind ripples breaking up vertical skyline neon reflection columns
  const chopA = sin(wuv.y.mul(145.0).add(uElapsed.mul(2.4)).add(sin(wuv.x.mul(36.0)).mul(1.6)));
  const chopB = sin(wuv.y.mul(260.0).sub(uElapsed.mul(3.2)).add(wuv.x.mul(72.0)));
  const warpX = chopA.mul(0.0065).add(chopB.mul(0.0028));
  const rx = wuv.x.add(warpX);

  const rippleMask = clamp(chopA.mul(0.32).add(chopB.mul(0.18)).add(0.68), float(0.18), float(1.15));
  // Reflections brightest near distant Kowloon/Wan Chai shoreline and gently fading toward seawall
  const shoreEnvelope = clamp(float(1.0).sub(wuv.y.mul(0.52)), float(0.22), float(1.0));

  // Separated sharp neon reflection columns over deep midnight harbour ink (#040812, refs/10_harbour_skyline.webp)
  const colCobalt = sin(rx.mul(19.0).add(0.2)).mul(0.5).add(0.5);
  const colMagenta = sin(rx.mul(17.0).add(2.3)).mul(0.5).add(0.5);
  const colCrimson = sin(rx.mul(23.0).add(4.1)).mul(0.5).add(0.5);
  const colEmerald = sin(rx.mul(15.0).add(5.2)).mul(0.5).add(0.5);
  const colGold = sin(rx.mul(13.0).add(1.1)).mul(0.5).add(0.5);

  const pCobalt = colCobalt.mul(colCobalt).mul(colCobalt).mul(colCobalt);
  const pMagenta = colMagenta.mul(colMagenta).mul(colMagenta).mul(colMagenta).mul(colMagenta);
  const pCrimson = colCrimson.mul(colCrimson).mul(colCrimson).mul(colCrimson).mul(colCrimson);
  const pEmerald = colEmerald.mul(colEmerald).mul(colEmerald).mul(colEmerald).mul(colEmerald);
  const pGold = colGold.mul(colGold).mul(colGold).mul(colGold);

  const bandCobalt = vec3(0.03, 0.24, 1.0).mul(pCobalt).mul(0.85);
  const bandMagenta = vec3(0.95, 0.08, 0.52).mul(pMagenta).mul(0.72);
  const bandCrimson = vec3(0.95, 0.06, 0.08).mul(pCrimson).mul(0.58);
  const bandEmerald = vec3(0.04, 0.85, 0.56).mul(pEmerald).mul(0.60);
  const bandGold = vec3(1.0, 0.66, 0.16).mul(pGold).mul(0.68);

  const baseWater = vec3(0.008, 0.016, 0.036);
  const chromaticColumns = bandCobalt
    .add(bandMagenta)
    .add(bandCrimson)
    .add(bandEmerald)
    .add(bandGold)
    .mul(rippleMask)
    .mul(shoreEnvelope);
  const chroma = clamp(baseWater.add(chromaticColumns), vec3(0.0), vec3(1.8));
  waterMat.colorNode = vec4(chroma, float(0.94));

  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.name = 'zone4_harbour_chromatic_water';
  waterMesh.position.set(wp.center[0], wp.center[1] + 0.08, wp.center[2]);
  scene.add(waterMesh);
  decalCount++;

  // Subtle deterministic pulse on Hysan mega-screen emissive
  const animated: DeterministicAnimated = {
    evaluateAt(t: number): void {
      hysDecalMat.emissiveIntensity = 1.95 + Math.sin(t * 1.6) * 0.25;
    },
  };

  return {
    animated,
    decalCount,
  };
}
