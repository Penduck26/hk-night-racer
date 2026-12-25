import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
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

function createLoader(): GLTFLoader {
  const draco = new DRACOLoader();
  draco.setDecoderPath('/draco/');
  draco.setDecoderConfig({ type: 'wasm' });
  const loader = new GLTFLoader();
  loader.setDRACOLoader(draco);
  return loader;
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
 * Splits a merged wheel BufferGeometry (from gltf-transform Draco optimization) into 4 independent
 * wheel meshes centered around their exact geometric centroids so steering & spin pivot cleanly.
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

    // Compute exact geometric bounding-box center so spin & steering rotate cleanly around axle center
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

export async function loadTrackModel(): Promise<LoadedTrack> {
  const loader = createLoader();
  const gltf = await loader.loadAsync('/assets/models/track.glb');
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
          // Hide static laser shell in GLB; replaced by deterministic animated InstancedMesh lasers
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

export async function loadHeroCarModel(): Promise<LoadedHeroCar> {
  const loader = createLoader();
  const gltf = await loader.loadAsync('/assets/models/hero_car.glb');
  const srcRoot = gltf.scene;

  const root = new THREE.Group();
  root.name = 'hero_car_root';

  const chassisBody = new THREE.Group();
  chassisBody.name = 'chassis_body';
  // Rotate +PI around Y so native glTF -Z forward aligns with Rapier chassis +Z forward
  chassisBody.rotation.y = Math.PI;
  root.add(chassisBody);

  let taillightMaterial: THREE.MeshStandardMaterial | null = null;
  let baseTaillightEmissive = 7.5;
  let mergedWheelMesh: THREE.Mesh | null = null;

  // Check if the GLB already contains 4 distinct wheel_* nodes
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
        // Identify red rear taillight emissive material (PaletteMaterial005 / crimson emissive)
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

      // Detect merged 4-wheel primitive (spans X ~ [-1.05, +1.05], Y ~ [0, 0.69], Z ~ [-1.64, +1.65])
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

    // Rotate each wheel mesh inside its group by PI around Y to match +Z forward orientation
    (['fl', 'fr', 'rl', 'rr'] as const).forEach((k) => {
      split[k].children[0].rotation.y = Math.PI;
    });
    wheels = split;
  } else {
    // Fallback procedural wheel visuals if neither named nor detected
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
