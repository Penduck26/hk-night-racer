import * as THREE from 'three/webgpu';
import {
  Fn,
  abs,
  clamp,
  dot,
  float,
  floor,
  fract,
  mix,
  positionLocal,
  sin,
  smoothstep,
  texture,
  uv,
  vec2,
  vec3,
} from 'three/tsl';
import { uWetness } from '../core/quality';
import type { LoadedHeroCar } from '../world/assets';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const hash21 = Fn(([p]: [any]) => {
  return fract(sin(dot(vec2(p), vec2(127.1, 311.7))).mul(43758.5453123));
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const splashNoise2D = Fn(([p]: [any]) => {
  const v = vec2(p);
  const i = floor(v);
  const f = fract(v);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  const a = hash21(i);
  const b = hash21(i.add(vec2(1.0, 0.0)));
  const c = hash21(i.add(vec2(0.0, 1.0)));
  const d = hash21(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

/**
 * Generates a crisp soft contact-shadow radial texture to anchor the Huracán cleanly to the road
 * across WebGPU, WebGL2, and Mobile tiers (1 draw call).
 */
function createContactShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, c.width, c.height);

  // Soft elliptical underbody core shadow
  ctx.save();
  ctx.translate(128, 256);
  ctx.scale(1.0, 1.92);
  const outer = ctx.createRadialGradient(0, 0, 16, 0, 0, 118);
  outer.addColorStop(0.0, 'rgba(2, 4, 8, 0.92)');
  outer.addColorStop(0.58, 'rgba(2, 4, 8, 0.72)');
  outer.addColorStop(0.84, 'rgba(2, 4, 8, 0.24)');
  outer.addColorStop(1.0, 'rgba(2, 4, 8, 0.0)');
  ctx.fillStyle = outer;
  ctx.beginPath();
  ctx.arc(0, 0, 118, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Extra dark tire contact patches under the 4 wheel wells
  const wheels: Array<[number, number]> = [
    [54, 134],
    [202, 134],
    [52, 378],
    [204, 378],
  ];
  for (const [wx, wy] of wheels) {
    const wg = ctx.createRadialGradient(wx, wy, 4, wx, wy, 36);
    wg.addColorStop(0, 'rgba(0, 0, 0, 0.85)');
    wg.addColorStop(1, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = wg;
    ctx.beginPath();
    ctx.arc(wx, wy, 36, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export interface HeroCarLookDevHandle {
  contactShadow: THREE.Mesh;
}

/**
 * Upgrades hero_car.glb materials in-place (zero extra car mesh draw calls) to Milestone B LookDev:
 * - PaletteMaterial001: Satin crimson widebody paint (MeshPhysicalNodeMaterial) + bottom 0.35m dynamic wet grime/splash mask
 * - PaletteMaterial002: Glossy diagonal-weave carbon aero kit (wing, front splitter, diffuser) + bottom 0.35m wet grime mask
 * - PaletteMaterial003: Tinted smoked cockpit glass (MeshPhysicalNodeMaterial, low-glare clearcoat)
 * - PaletteMaterial004: Crisp Huracán Y-DRL headlights (controlled radiance, zero white blow-out)
 * - PaletteMaterial005: Sharp deep-crimson LED taillight bar (strictly calibrated so GT wing & roof never blow out)
 * - Grounded Contact Shadow plane under chassis (1 draw call)
 */
export function upgradeHeroCarLookDev(heroCar: LoadedHeroCar): HeroCarLookDevHandle {
  // Shared bottom 0.35m wet-grime / rain-spray height mask in chassis-local meters
  const makeGrimeMask = () => {
    const lp = positionLocal;
    const n1 = splashNoise2D(vec2(lp.z.mul(5.2).add(lp.x.mul(3.1)), lp.y.mul(8.0)));
    const n2 = splashNoise2D(vec2(lp.x.mul(13.5), lp.z.mul(13.5))).mul(0.45);
    const splashVar = n1.mul(0.14).add(n2.mul(0.08)).sub(0.06);
    const localH = clamp(lp.y.add(splashVar), float(0.0), float(1.0));
    // Strongest at 0.0m..0.24m (splitter, skirts, lower fenders/diffuser), smoothly gone above 0.35m
    const mask = float(1.0).sub(smoothstep(float(0.06), float(0.35), localH));
    return clamp(mask.mul(uWetness), float(0.0), float(1.0));
  };

  heroCar.chassisBody.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    const srcMat = mesh.material as THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;
    if (!srcMat) return;
    const name = srcMat.name || '';
    const mapTex = srcMat.map || null;

    if (name === 'PaletteMaterial001') {
      // Matte / Satin Crimson Widebody Paint (refs/11_hero_car_studio.jpeg)
      const paintMat = new THREE.MeshPhysicalNodeMaterial({
        metalness: 0.24,
        ior: 1.5,
        shadowSide: THREE.DoubleSide,
        side: THREE.DoubleSide,
      });
      const grime = makeGrimeMask();
      const baseColor = mapTex
        ? texture(mapTex, uv()).rgb.mul(vec3(1.02, 0.94, 0.94))
        : vec3(0.52, 0.035, 0.048);
      // Grime darkens lower 0.35m by ~28% with road-water film & mud-tint, keeping roofline crisp satin
      const grimeColor = baseColor.mul(vec3(0.68, 0.66, 0.65));
      paintMat.colorNode = clamp(mix(baseColor, grimeColor, grime), vec3(0.0), vec3(1.0));
      // Satin crimson upper body (0.50, minimal clearcoat) -> wet spray sheen on lower 0.35m (0.16)
      paintMat.roughnessNode = clamp(mix(float(0.50), float(0.16), grime), float(0.12), float(0.85));
      paintMat.clearcoatNode = clamp(mix(float(0.04), float(0.52), grime), float(0.0), float(0.65));
      paintMat.clearcoatRoughnessNode = clamp(mix(float(0.52), float(0.16), grime), float(0.12), float(0.7));
      mesh.material = paintMat;
    } else if (name === 'PaletteMaterial002') {
      // Exposed Glossy Carbon-Fiber Aero Kit (GT wing, front splitter, diffuser, side skirts)
      const carbonMat = new THREE.MeshPhysicalNodeMaterial({
        metalness: 0.10,
        ior: 1.45,
        shadowSide: THREE.DoubleSide,
        side: THREE.DoubleSide,
      });
      const grime = makeGrimeMask();
      const lp = positionLocal;
      // Subtle diagonal 2x2 twill carbon weave micro-contrast
      const weave = sin(lp.x.mul(180.0).add(lp.z.mul(180.0))).mul(sin(lp.x.mul(180.0).sub(lp.z.mul(180.0))));
      const weaveShade = mix(float(0.86), float(1.14), weave.mul(0.5).add(0.5));
      const baseCarbon = mapTex
        ? texture(mapTex, uv()).rgb.mul(weaveShade).mul(0.65)
        : vec3(0.024, 0.027, 0.034).mul(weaveShade);
      const dirtyCarbon = baseCarbon.mul(0.62);
      carbonMat.colorNode = clamp(mix(baseCarbon, dirtyCarbon, grime), vec3(0.0), vec3(1.0));
      // Sleek dark carbon wing & splitter — strictly zero white specular bloom on GT wing
      carbonMat.roughnessNode = clamp(mix(float(0.36), float(0.18), grime), float(0.14), float(0.6));
      carbonMat.clearcoatNode = clamp(mix(float(0.20), float(0.55), grime), float(0.0), float(0.65));
      carbonMat.clearcoatRoughnessNode = clamp(mix(float(0.32), float(0.16), grime), float(0.12), float(0.5));
      mesh.material = carbonMat;
    } else if (name === 'PaletteMaterial003') {
      // Smoked Tinted Cockpit Glass (never blows out into white bloom)
      const glassMat = new THREE.MeshPhysicalNodeMaterial({
        color: new THREE.Color(0x090e18),
        metalness: 0.08,
        roughness: 0.24,
        clearcoat: 0.28,
        clearcoatRoughness: 0.26,
        shadowSide: THREE.DoubleSide,
        side: THREE.DoubleSide,
      });
      mesh.material = glassMat;
    } else if (name === 'PaletteMaterial004') {
      // Front Huracán Y-DRL Cool-White Headlights (crisp controlled radiance)
      srcMat.emissive.setHex(0xdcecff);
      srcMat.emissiveIntensity = 2.0;
      srcMat.roughness = 0.24;
      srcMat.shadowSide = THREE.DoubleSide;
    } else if (name === 'PaletteMaterial005') {
      // Crisp Deep-Red LED Taillight Strip (rich ruby red under AgX, zero pink desaturation or wing blow-out)
      srcMat.color.setHex(0x280204);
      srcMat.emissive.setHex(0xd8040e);
      srcMat.emissiveIntensity = 1.55;
      srcMat.roughness = 0.22;
      srcMat.metalness = 0.04;
      srcMat.shadowSide = THREE.DoubleSide;
      heroCar.taillightMaterial = srcMat;
      heroCar.baseTaillightEmissive = 1.55;
    } else if (name === 'PaletteMaterial006') {
      // Hong Kong Reflective Amber-Yellow Rear License Plate
      srcMat.color.setHex(0xe8b820);
      srcMat.emissive.setHex(0x886410);
      srcMat.emissiveIntensity = 0.72;
      srcMat.roughness = 0.28;
      srcMat.shadowSide = THREE.DoubleSide;
    }
  });

  // Also add crisp grounded Contact Shadow directly under the Huracán chassis (1 DC)
  const shadowGeo = new THREE.PlaneGeometry(2.55, 5.15);
  shadowGeo.rotateX(-Math.PI * 0.5);
  const shadowTex = createContactShadowTexture();
  const shadowMat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
  });
  const sSample = texture(shadowTex, uv());
  // Subtle fade if chassis bounces high (abs local y), grounded at rest
  shadowMat.colorNode = vec3(0.01, 0.012, 0.02);
  shadowMat.opacityNode = clamp(sSample.a.mul(abs(float(0.86))), float(0.0), float(0.92));

  const contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
  contactShadow.name = 'lookdev_hero_contact_shadow';
  contactShadow.position.set(0, 0.028, 0);
  contactShadow.renderOrder = 2;
  heroCar.chassisBody.add(contactShadow);

  return { contactShadow };
}
