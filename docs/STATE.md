# STATE.md — Persistent Engineering Memory (HK Night Racer)

## `phase`
`MILESTONE_A_PLAYABLE_1P5KM_CORRIDOR_COMPLETE` (Playable 1.5 km 4-zone Hong Kong Island rainy-night supercar drift system built on Three.js r185 `three/webgpu` `WebGPURenderer` + `RenderPipeline` + `AgXToneMapping` with WebGL2 fallback, Rapier 60Hz 4-wheel Raycast Huracán physics, 4-zone HK signage decals, GPU `InstancedMesh` props, 2D real-time minimap HUD, Web Audio V10 + Zone 1 tunnel reverb, and deterministic `window.__THREE_GAME_TEST_HOOKS__`.)

## `confirmed`
- **Standard Non-Draco WebP Blender 5.3 Models Verified & Loaded (Zero Web Workers)**:
  - Decompressed both GLBs via `@gltf-transform/core` + `draco3dgltf` to remove `KHR_draco_mesh_compression` while preserving `EXT_texture_webp`, `KHR_materials_clearcoat`, `KHR_materials_emissive_strength`, normals, UVs, and hierarchy — completely eliminating `DRACOLoader` Blob Web Worker hangs in sandboxed preview iframes:
    - `public/assets/models/track.glb`: `68.2 KB` -> **`1,174.6 KB`** (11 batched meshes, ~`17.7k` tris, `extReq=['EXT_texture_webp']`).
    - `public/assets/models/hero_car.glb`: `29.4 KB` -> **`235.8 KB`** (`6,608` tris — well under `<= 45,000` tris budget, `extReq=['EXT_texture_webp']`).
  - Runtime loader (`src/world/assets.ts`) inspects each GLB's JSON chunk header in memory (`glbUsesDraco`) and parses standard non-Draco GLBs directly via `GLTFLoader.parseAsync(buffer, modelsDirUrl)` with **ZERO Web Workers**, while keeping a lazy `DRACOLoader` backup with `setDecoderConfig({ type: 'js' })` for any future Draco asset. Removed hardcoded `http://127.0.0.1:5173/` fallback to avoid `localhost` vs `127.0.0.1` cross-origin issues.
  - Local Draco decoders remain vendored in `public/draco/` as backup with zero external CDN fetches and zero 404s.
- **WebGPU Engine & Performance Protection (`src/engine/renderer.ts`, `src/world/instancedProps.ts`)**:
  - Three.js `0.185.1` `three/webgpu` (`WebGPURenderer` + `RenderPipeline` + `AgXToneMapping` + NaN-clamped TSL `bloom`, automatic WebGL2 fallback, `pixelRatio <= 1.6`).
  - Single unified shader clock `uElapsed = uniform(0)` (`src/core/clock.ts`) + deterministic `SeededRNG` (`src/core/rng.ts`); static audit verified **0** occurrences of `Math.random`, `EffectComposer`, `UnrealBloomPass`, or `renderAsync` across `src/`.
  - Lighting budget enforced: `AmbientLight = 0.028` (`<= 0.03`), 1 tight-frustum (`72m × 72m`) shadow `DirectionalLight` tracking the hero car, strictly `5` dynamic `PointLight`s (`<= 6`), `shadowSide = THREE.DoubleSide` on all walls/shells.
  - Corridor repetition batched via `InstancedMesh` (14 Zone 1 left-wall reflective chevrons, streetlamp poles & heads, dashed lane markings, 11-stripe golden zebra crossing, skyline office window grids, 15 knockable cones, 8 knockable water barriers, 44 Zone 3 vertical HK neon boards across 4 palette instances, and 2 Victoria Harbour sky lasers) — total scene draw calls stay well within `<= 165`.
- **4-Zone HK Signage Decals & 2D Minimap (`src/world/hkDecals.ts`, `src/ui/hud.ts`)**:
  - Surface-snapped (`<= 0.01m` offset) high-clarity `CanvasTexture` signage: Zone 1 blue approach gantry (`All Districts 往各區` / `Central 中區`), HKeToll matrix (`$8/$12.5/$20/$25` + `eT`), 3-panel split gantry (`Kennedy Town 堅尼地城` / `Sai Ying Pun・Sheung Wan 西營盤・上環` / `Central 中區`), Zone 2 circular No Right Turn sign & BOA crown, Zone 3 Hysan Place giant blue LED mega-screen, `citibank 花旗銀行` / `HSBC 滙豐` fascias, 44 vertical traditional HK neon boards, Zone 4 Victoria Harbour chromatic water reflection plane & 2 animated sky lasers.
  - Corner 2D real-time minimap driven directly by `data/layout.json` showing the 4-zone 1.48 km loop, live hero car red dot + heading wedge, zone badge, lap/best timer, digital speedometer (`km/h`), RPM bar, gear indicator, and auto-shown mobile touch controls.
- **Rapier 4-Wheel Raycast Huracán Physics, Chase Camera & Audio (`src/physics/vehiclePhysics.ts`, `src/camera/chaseCamera.ts`, `src/audio/engineAudio.ts`)**:
  - `@dimforge/rapier3d-compat` 60 Hz fixed-step (`FIXED_DT = 1/60`) with `world.createVehicleController(chassisBody)`: lowered CoM `-0.24m`, `restLength: 0.35`, `stiffness: 38`, `damping: 4.5`, front `frictionSlip: 2.4`, rear `frictionSlip: 1.85` (handbrake drops to `0.90`), single-step aerodynamic impulse (`applyImpulse`) verified in Node to accelerate cleanly to `~194 km/h` (within `180–210 km/h` target, ~`35–42s` per 1.5 km lap) with settled suspension `0.293m`.
  - Sleeping dynamic cones & water barriers clamped strictly `<= 14 m/s`, preceded by **60 silent pre-settle physics steps**.
  - Low-angle widebody chase spring camera (`52° -> 66°` acceleration FOV, `40ms` collision micro-hitstop, anti-wall-clipping Rapier raycast) + procedural Web Audio V10 engine synth with automatic Zone 1 tunnel Convolver reverb & collision Foley.
- **Deterministic Test Hooks, Safe URL Resolution & Live Browser 3D Screenshot Verification (`src/debug/testHooks.ts`, `src/world/assets.ts`, `src/main.ts`)**:
  - `window.__THREE_GAME_TEST_HOOKS__` exposes `runId`, `setSeed`, `stepFrames`, `setCameraPose`, `clearCameraPose`, `setQaCamera`, `triggerAction('drift_burst' | 'hard_brake' | 'smash_bollard')`, and `getMetrics`.
  - Fixed `Failed to construct 'URL': Invalid URL` bootstrap crash: switched `vite.config.ts` back to `base: '/'` (avoiding Vite double-nested `new URL("" + new URL(..., import.meta.url).href, import.meta.url)` inside `DRACOLoader`) and replaced bare `new URL(relPath, window.location.href)` / `new URL('draco_...', dracoDirUrl)` calls in `src/world/assets.ts` with a multi-fallback [`resolveAssetUrl`](file:///home/antigravity/Penduck26/hk-night-racer/src/world/assets.ts) helper (`import.meta.env.BASE_URL` -> `window.location.href` -> `document.baseURI` -> `new URL('../', import.meta.url)` -> `window.location.origin` -> `http://127.0.0.1:5173/`).
  - Hoisted `activeStage` to module scope in `src/main.ts` for exact error-stage reporting, added hardware-tier shadow map sizing (`2048` WebGPU / `1024` WebGL2 fallback), and added `KeyP` Pause/Resume toggle.
  - **Live Browser + Screenshot Verified on Production Preview (`http://127.0.0.1:5173`, bundle `dist/assets/index-JPfd3Bx3.js`)**:
    - No loading error box (`#loading-error.hidden`), `#loading-overlay.fade-out` hidden, `#hud` visible.
    - **0 console errors**, **0 network 404s**, **`61–62 DC`** (`<= 165 DC`), **`60–102 FPS`**, live `KeyW` throttle verified.
    - Visual screenshot inspected (`final_step_54.png`): matte-red Huracán rear chase-cam with GT wing, glowing red taillight bar + wet road reflection, Zone 1 blue `Central 中區` overhead gantry, tunnel portal with dual curved white ceiling LEDs, pre-settled orange-white traffic cones, warm streetlamps, 4-zone 2D minimap, and speedometer HUD.
  - `npx tsc --noEmit && npm run build` passed with **0 TypeScript errors and 0 build errors**.

## `rejected`
- **Persistent `body.addForce()` in Rapier per-frame aero loop**: Rejected after Node calibration test proved `addForce()` accumulates across Rapier steps without `resetForces()`, stalling velocity after 3s; replaced with single-step `body.applyImpulse(F * FIXED_DT, true)`.
- **External CDN Draco decoder fetches & unguarded bare `new URL(relPath, window.location.href)` with `base: './'`**: Rejected after `base: './'` caused Vite to emit double-nested `new URL(..., import.meta.url)` in `DRACOLoader` and bare `new URL(..., window.location.href)` could fail under opaque/srcdoc preview frames; replaced with `base: '/'` and defensive multi-fallback `resolveAssetUrl()`.
- **`renderer.info.render.calls` in Three.js r185 `WebGPURenderer`**: Rejected for per-frame draw-call HUD reporting because `WebGPUInfo.reset()` only resets `render.drawCalls` while `render.calls` increments monotonically across frames.

## `next`
1. **Milestone B (Next Session — Wet-Night AAA Shaders & Rain VFX)**:
   - Upgrade wet asphalt road with noise-masked puddle roughness (`0.04–0.34`) + elongated neon/taillight specular streak reflections & puddle ripples driven by `uElapsed`.
   - Add distance-gated (`<= 18m`) Parallax Occlusion Mapping (POM) on Zone 2 historic granite stonewall.
   - Add Hero Car lower `0.35m` wet-grime/rain-spray height-masked TSL shader + soft depth-faded (`0–0.45m`) rain streaks, ground splashes, and tire spray plumes within the `<= 12` VFX draw-call budget.
   - Run automated Playwright 4-QA-camera visual capture & telemetry audit using `window.__THREE_GAME_TEST_HOOKS__`.

## `unverified`
- **Multi-Zone QA Cameras 2–4 Visual Capture**: Zone 1 live 3D screenshot (`final_step_54.png`), HUD, `61–62 DC`, 0 errors/404s, and `KeyW` driving physics are verified; full 4-QA-camera screenshot sweep is queued for Milestone B.
