import * as THREE from 'three/webgpu';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

export interface LoadedHeroCar {
  root: THREE.Group;
  chassisBody: THREE.Group;
  wheels: {
    fl: THREE.Group;
    fr: THREE.Group;
    rl: THREE.Group;
    rr: THREE.Group;
  };
  taillightMaterial: THREE.MeshStandardMaterial | null;
  baseTaillightEmissive: number;
  triangleCount: number;
}

export interface LoadedTrack {
  root: THREE.Group;
  hysanScreenMesh: THREE.Mesh | null;
  triangleCount: number;
}

export interface LoadedModelsBundle {
  track: LoadedTrack;
  heroCar: LoadedHeroCar;
}

function getSafeBaseUrl(): URL | null {
  const envBase =
    typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.BASE_URL
      ? import.meta.env.BASE_URL
      : '/';

  const candidates: string[] = [];
  if (typeof window !== 'undefined' && window.location && window.location.href) {
    candidates.push(window.location.href);
  }
  if (typeof document !== 'undefined' && document.baseURI) {
    candidates.push(document.baseURI);
  }
  if (typeof import.meta !== 'undefined' && import.meta.url) {
    try {
      const scriptUrl = new URL(import.meta.url);
      candidates.push(new URL('../', scriptUrl).href);
    } catch {
      // ignore non-URL script specifier
    }
  }
  if (
    typeof window !== 'undefined' &&
    window.location &&
    window.location.origin &&
    window.location.origin !== 'null'
  ) {
    candidates.push(`${window.location.origin}/`);
  }

  for (const candidate of candidates) {
    try {
      const resolved = new URL(envBase, candidate);
      if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
        return resolved;
      }
    } catch {
      // try next base candidate
    }
  }

  // Never hardcode 127.0.0.1 vs localhost (prevents cross-origin Worker/fetch blocks)
  return null;
}

export function resolveAssetUrl(path: string): string {
  const cleanPath = (path || '').replace(/^\/+/, '').replace(/^\.\//, '');
  const baseUrl = getSafeBaseUrl();
  if (!baseUrl) {
    return `./${cleanPath}`;
  }
  return new URL(cleanPath, baseUrl).href;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timerId = 0;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timerId = window.setTimeout(() => {
      reject(new Error(`Timeout after ${Math.round(ms / 1000)}s while ${label}`));
    }, ms);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    window.clearTimeout(timerId);
  }
}

/**
 * Fetches a GLB binary once and validates its 4-byte "glTF" magic header.
 */
async function fetchGlbBuffer(url: string, label: string): Promise<ArrayBuffer> {
  const res = await withTimeout(fetch(url), 15000, `fetching ${label}`);
  if (!res.ok) {
    throw new Error(`${label} HTTP ${res.status}: ${url}`);
  }
  const buffer = await res.arrayBuffer();
  const header = new Uint8Array(buffer, 0, Math.min(12, buffer.byteLength));
  if (
    header.length < 12 ||
    header[0] !== 0x67 ||
    header[1] !== 0x6c ||
    header[2] !== 0x54 ||
    header[3] !== 0x46
  ) {
    throw new Error(`${label} is not a valid GLB binary (got ${buffer.byteLength} bytes): ${url}`);
  }
  return buffer;
}

/**
 * Inspects the GLB JSON chunk header in memory to check whether KHR_draco_mesh_compression is used.
 * Standard uncompressed GLBs bypass DRACOLoader completely (zero Web Workers, instant parsing).
 */
function glbUsesDraco(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 20) return false;
  const view = new DataView(buffer);
  const chunkLength = view.getUint32(12, true);
  const chunkType = view.getUint32(16, true);
  // 0x4E4F534A === 'JSON'
  if (chunkType !== 0x4e4f534a || 20 + chunkLength > buffer.byteLength) {
    return false;
  }
  const jsonBytes = new Uint8Array(buffer, 20, chunkLength);
  const jsonText = new TextDecoder('utf-8').decode(jsonBytes);
  return jsonText.includes('KHR_draco_mesh_compression');
}

function countTriangles(obj: THREE.Object3D): number {
  let tris = 0;
  obj.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const mesh = child as THREE.Mesh;
      const geo = mesh.geometry;
      if (geo.index) {
        tris += Math.floor(geo.index.count / 3);
      } else if (geo.attributes.position) {
        tris += Math.floor(geo.attributes.position.count / 3);
      }
    }
  });
  return tris;
}

/**
 * Splits a merged wheel BufferGeometry into 4 independent wheel meshes centered around
 * their exact geometric centroids so steering & spin pivot cleanly.
 */
function splitMergedWheelMesh(
  sourceMesh: THREE.Mesh
): Record<'fl' | 'fr' | 'rl' | 'rr', THREE.Group> {
  const geo = sourceMesh.geometry;
  const posAttr = geo.attributes.position;
  const normAttr = geo.attributes.normal;
  const uvAttr = geo.attributes.uv;
  const idxAttr = geo.index;

  type Bucket = {
    pos: number[];
    norm: number[];
    uv: number[];
  };

  const buckets: Record<'fl' | 'fr' | 'rl' | 'rr', Bucket> = {
    fl: { pos: [], norm: [], uv: [] },
    fr: { pos: [], norm: [], uv: [] },
    rl: { pos: [], norm: [], uv: [] },
    rr: { pos: [], norm: [], uv: [] },
  };

  const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3;
    const i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;

    const cx = (posAttr.getX(i0) + posAttr.getX(i1) + posAttr.getX(i2)) / 3;
    const cz = (posAttr.getZ(i0) + posAttr.getZ(i1) + posAttr.getZ(i2)) / 3;

    // hero_car.glb native axes: -Z = front, +Z = rear, -X = left, +X = right
    const key: 'fl' | 'fr' | 'rl' | 'rr' =
      cz < 0 ? (cx < 0 ? 'fl' : 'fr') : cx < 0 ? 'rl' : 'rr';
    const b = buckets[key];

    const indices = [i0, i1, i2];
    for (let k = 0; k < 3; k++) {
      const vi = indices[k];
      b.pos.push(posAttr.getX(vi), posAttr.getY(vi), posAttr.getZ(vi));
      if (normAttr) {
        b.norm.push(normAttr.getX(vi), normAttr.getY(vi), normAttr.getZ(vi));
      }
      if (uvAttr) {
        b.uv.push(uvAttr.getX(vi), uvAttr.getY(vi));
      }
    }
  }

  const out = {} as Record<'fl' | 'fr' | 'rl' | 'rr', THREE.Group>;
  const keys: Array<'fl' | 'fr' | 'rl' | 'rr'> = ['fl', 'fr', 'rl', 'rr'];
  for (const key of keys) {
    const b = buckets[key];
    const g = new THREE.BufferGeometry();
    const posArr = new Float32Array(b.pos);

    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < posArr.length; i += 3) {
      const x = posArr[i];
      const y = posArr[i + 1];
      const z = posArr[i + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const cx = 0.5 * (minX + maxX);
    const cy = 0.5 * (minY + maxY);
    const cz = 0.5 * (minZ + maxZ);

    for (let i = 0; i < posArr.length; i += 3) {
      posArr[i] -= cx;
      posArr[i + 1] -= cy;
      posArr[i + 2] -= cz;
    }

    g.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    if (b.norm.length > 0) {
      g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(b.norm), 3));
    } else {
      g.computeVertexNormals();
    }
    if (b.uv.length > 0) {
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(b.uv), 2));
    }

    const wheelMesh = new THREE.Mesh(g, sourceMesh.material);
    wheelMesh.castShadow = true;
    wheelMesh.receiveShadow = true;
    wheelMesh.name = `wheel_${key}_mesh`;

    const group = new THREE.Group();
    group.name = `wheel_${key}`;
    group.add(wheelMesh);
    out[key] = group;
  }

  return out;
}

function finalizeTrack(gltf: GLTF): LoadedTrack {
  const root = gltf.scene;
  root.name = 'track_glb_root';

  let hysanScreenMesh: THREE.Mesh | null = null;

  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      mesh.castShadow = mesh.name !== 'zone4_sky_lasers';
      mesh.receiveShadow = true;

      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (!m) continue;
        // Hard Requirement (AGENTS.md §1.2): every wall/shell/facade uses DoubleSide shadows
        m.shadowSide = THREE.DoubleSide;
        if (mesh.name === 'zone4_sky_lasers') {
          mesh.visible = false;
        }
        if (mesh.name === 'zone3_hysan_mega_led_screen') {
          hysanScreenMesh = mesh;
        }
      }
    }
  });

  return {
    root,
    hysanScreenMesh,
    triangleCount: countTriangles(root),
  };
}

function finalizeHeroCar(gltf: GLTF): LoadedHeroCar {
  const srcRoot = gltf.scene;

  const root = new THREE.Group();
  root.name = 'hero_car_root';

  const chassisBody = new THREE.Group();
  chassisBody.name = 'chassis_body';
  chassisBody.rotation.y = Math.PI;
  root.add(chassisBody);

  let taillightMaterial: THREE.MeshStandardMaterial | null = null;
  let baseTaillightEmissive = 7.5;
  let mergedWheelMesh: THREE.Mesh | null = null;

  const existingFL = srcRoot.getObjectByName('wheel_fl');
  const existingFR = srcRoot.getObjectByName('wheel_fr');
  const existingRL = srcRoot.getObjectByName('wheel_rl');
  const existingRR = srcRoot.getObjectByName('wheel_rr');

  srcRoot.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      if (mat) {
        mat.shadowSide = THREE.DoubleSide;
        if (
          mat.emissive &&
          mat.emissive.r > 0.7 &&
          mat.emissive.g < 0.15 &&
          mat.emissive.b < 0.15
        ) {
          taillightMaterial = mat;
          baseTaillightEmissive = mat.emissiveIntensity || 7.5;
        }
      }

      if (!existingFL && mesh.geometry.attributes.position) {
        mesh.geometry.computeBoundingBox();
        const bb = mesh.geometry.boundingBox;
        if (
          bb &&
          bb.min.y < 0.05 &&
          bb.max.y > 0.55 &&
          bb.max.y < 0.8 &&
          bb.max.x - bb.min.x > 1.8 &&
          bb.max.z - bb.min.z > 2.8
        ) {
          mergedWheelMesh = mesh;
        }
      }
    }
  });

  let wheels: Record<'fl' | 'fr' | 'rl' | 'rr', THREE.Group>;
  if (existingFL && existingFR && existingRL && existingRR) {
    const wrap = (obj: THREE.Object3D, name: string): THREE.Group => {
      const g = new THREE.Group();
      g.name = name;
      obj.removeFromParent();
      obj.position.set(0, 0, 0);
      obj.rotation.y = Math.PI;
      g.add(obj);
      return g;
    };
    wheels = {
      fl: wrap(existingFL, 'wheel_fl'),
      fr: wrap(existingFR, 'wheel_fr'),
      rl: wrap(existingRL, 'wheel_rl'),
      rr: wrap(existingRR, 'wheel_rr'),
    };
    chassisBody.add(srcRoot);
  } else if (mergedWheelMesh) {
    const split = splitMergedWheelMesh(mergedWheelMesh);
    (mergedWheelMesh as THREE.Mesh).visible = false;
    (mergedWheelMesh as THREE.Mesh).removeFromParent();
    chassisBody.add(srcRoot);

    (['fl', 'fr', 'rl', 'rr'] as const).forEach((k) => {
      split[k].children[0].rotation.y = Math.PI;
    });
    wheels = split;
  } else {
    chassisBody.add(srcRoot);
    const tireMat = new THREE.MeshStandardMaterial({
      color: 0x16171a,
      roughness: 0.75,
      metalness: 0.1,
    });
    const makeWheel = (name: string, r: number, w: number): THREE.Group => {
      const g = new THREE.Group();
      g.name = name;
      const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r, r, w, 20), tireMat);
      cyl.rotation.z = Math.PI * 0.5;
      cyl.castShadow = true;
      g.add(cyl);
      return g;
    };
    wheels = {
      fl: makeWheel('wheel_fl', 0.335, 0.265),
      fr: makeWheel('wheel_fr', 0.335, 0.265),
      rl: makeWheel('wheel_rl', 0.345, 0.325),
      rr: makeWheel('wheel_rr', 0.345, 0.325),
    };
  }

  root.add(wheels.fl, wheels.fr, wheels.rl, wheels.rr);

  return {
    root,
    chassisBody,
    wheels,
    taillightMaterial,
    baseTaillightEmissive,
    triangleCount: countTriangles(root),
  };
}

/**
 * Loads track.glb and hero_car.glb with zero-Worker direct GLTFLoader.parseAsync for standard
 * uncompressed WebP GLBs, while keeping a lazy JS-mode DRACOLoader backup for any future Draco GLB.
 */
export async function loadAllModels(
  onProgress?: (percent: number, status: string) => void
): Promise<LoadedModelsBundle> {
  const modelsDirRaw = resolveAssetUrl('assets/models/');
  const modelsDirUrl = modelsDirRaw.endsWith('/') ? modelsDirRaw : `${modelsDirRaw}/`;
  const trackUrl = resolveAssetUrl('assets/models/track.glb');
  const carUrl = resolveAssetUrl('assets/models/hero_car.glb');

  onProgress?.(30, 'Fetching 1.5km HK Track & Huracán GLB models...');
  const [trackBuf, carBuf] = await Promise.all([
    fetchGlbBuffer(trackUrl, 'track.glb'),
    fetchGlbBuffer(carUrl, 'hero_car.glb'),
  ]);

  const needsDraco = glbUsesDraco(trackBuf) || glbUsesDraco(carBuf);
  const loader = new GLTFLoader();
  let dracoBackup: DRACOLoader | null = null;

  if (needsDraco) {
    // Backup JS-only Draco decoder (only instantiated if a future model uses KHR_draco_mesh_compression)
    const dracoDirRaw = resolveAssetUrl('draco/');
    const dracoDirUrl = dracoDirRaw.endsWith('/') ? dracoDirRaw : `${dracoDirRaw}/`;
    dracoBackup = new DRACOLoader();
    dracoBackup.setDecoderPath(dracoDirUrl);
    dracoBackup.setDecoderConfig({ type: 'js' });
    dracoBackup.setWorkerLimit(1);
    loader.setDRACOLoader(dracoBackup);
  }

  try {
    onProgress?.(44, 'Parsing 1.5km HK Track (track.glb)...');
    const trackGltf = await withTimeout(
      loader.parseAsync(trackBuf, modelsDirUrl),
      15000,
      'parsing track.glb'
    );

    onProgress?.(56, 'Parsing Huracán supercar (hero_car.glb)...');
    const carGltf = await withTimeout(
      loader.parseAsync(carBuf, modelsDirUrl),
      15000,
      'parsing hero_car.glb'
    );

    return {
      track: finalizeTrack(trackGltf),
      heroCar: finalizeHeroCar(carGltf),
    };
  } finally {
    if (dracoBackup) {
      dracoBackup.dispose();
    }
  }
}
