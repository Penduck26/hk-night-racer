# STATE.md — Persistent Engineering Memory (HK Night Racer)

## `phase`
`MILESTONE_A_PLAYABLE_1P5KM_CORRIDOR_COMPLETE` (Playable 1.5 km 4-zone Hong Kong Island rainy-night supercar drift system built on Three.js r185 `three/webgpu` `WebGPURenderer` + `RenderPipeline` + `AgXToneMapping` with WebGL2 fallback, Rapier 60Hz 4-wheel Raycast Huracán physics, 4-zone HK signage decals, GPU `InstancedMesh` props, 2D real-time minimap HUD, Web Audio V10 + Zone 1 tunnel reverb, and deterministic `window.__THREE_GAME_TEST_HOOKS__`.)

## `confirmed`
- **Draco/WebP Blender 5.3 Models Verified & Loaded**:
  - `public/assets/models/track.glb` (`68.2 KB`, 11 batched meshes, ~`17.7k` tris, `KHR_draco_mesh_compression` + `EXT_texture_webp`).
  - `public/assets/models/hero_car.glb` (`29.4 KB`, `6,608` tris — well under `<= 45,000` tris budget). Runtime loader (`src/world/assets.ts`) automatically splits the compressed wheel primitive by `(x, z)` quadrant around exact geometric centroids into independent `wheel_fl`, `wheel_fr`, `wheel_rl`, `wheel_rr` nodes and binds the rear taillight emissive material for real-time hard-braking intensity boost.
  - Local Draco WASM decoders vendored in `public/draco/` (`draco_decoder.js`, `draco_decoder.wasm`, `draco_wasm_wrapper.js`) guaranteeing zero external CDN fetches and zero 404s.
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
- **Deterministic Test Hooks, Hardened Loading & Live Browser Verification (`src/debug/testHooks.ts`, `src/world/assets.ts`)**:
  - `window.__THREE_GAME_TEST_HOOKS__` exposes `runId`, `setSeed`, `stepFrames`, `setCameraPose`, `clearCameraPose`, `setQaCamera`, `triggerAction('drift_burst' | 'hard_brake' | 'smash_bollard')`, and `getMetrics`.
  - Relative Vite base (`base: './'`) + relative asset URL resolution (`./draco/`, `./assets/models/*.glb`) + single shared `DRACOLoader` (no deprecated `setDecoderConfig`) with pre-flight HTTP/magic-byte verification (`\0asm`, `glTF`, non-HTML JS), 20s timeout, worker cleanup, inline SVG favicon, and stage-by-stage visible loading error panel (`#loading-error`) + global `error`/`unhandledrejection` traps.
  - Switched Three.js r185 `WebGPUInfo` telemetry from lifetime `render.calls` to per-frame `render.drawCalls` with explicit `renderer.info.autoReset = false` + `renderer.info.reset()`.
  - **Live Browser Verified on `http://127.0.0.1:5173`**: Loading overlay cleanly fades out (`#loading-overlay.fade-out`), `#hud` active, **0 console errors**, **0 network 404s**, stable **`61–62 DC`** (well below `<= 165 DC`), **`60 FPS`**, and live `KeyW` throttle verified (`0 -> 54 km/h`, Gear `N -> 1 -> 2`).
  - `npx tsc --noEmit && npm run build` passed with **0 TypeScript errors and 0 build errors**.

## `rejected`
- **Persistent `body.addForce()` in Rapier per-frame aero loop**: Rejected after Node calibration test proved `addForce()` accumulates across Rapier steps without `resetForces()`, stalling velocity after 3s; replaced with single-step `body.applyImpulse(F * FIXED_DT, true)`.
- **External CDN Draco decoder fetches & leading-slash `/draco/` paths**: Rejected to guarantee `Network 404s = 0` and reverse-proxy/Live-Preview subpath compatibility; local WASM decoders bundled under `public/draco/` and loaded via relative `./draco/` URLs.
- **`renderer.info.render.calls` in Three.js r185 `WebGPURenderer`**: Rejected for per-frame draw-call HUD reporting because `WebGPUInfo.reset()` only resets `render.drawCalls` while `render.calls` increments monotonically across frames.

## `next`
1. **Milestone B (Next Session — Wet-Night AAA Shaders & Rain VFX)**:
   - Upgrade wet asphalt road with noise-masked puddle roughness (`0.04–0.34`) + elongated neon/taillight specular streak reflections & puddle ripples driven by `uElapsed`.
   - Add distance-gated (`<= 18m`) Parallax Occlusion Mapping (POM) on Zone 2 historic granite stonewall.
   - Add Hero Car lower `0.35m` wet-grime/rain-spray height-masked TSL shader + soft depth-faded (`0–0.45m`) rain streaks, ground splashes, and tire spray plumes within the `<= 12` VFX draw-call budget.
   - Run automated Playwright 4-QA-camera visual capture & telemetry audit using `window.__THREE_GAME_TEST_HOOKS__`.

## `unverified`
- **4-QA-Camera Visual Screenshot Capture**: Deferred to Milestone B Playwright harness (live 3D boot, HUD, draw-call count `61–62 DC`, zero errors/404s, and `KeyW` driving physics verified in live browser).
