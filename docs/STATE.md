# STATE.md — Persistent Engineering Memory (HK Night Racer)

## `phase`
`MILESTONE_B_CSP_DUAL_ENGINE_PAGES_QC_COMPLETE` (Rapier3D `WASM` + Pure-TS 60Hz `JS-SAFE` zero-WASM fallback dual physics engine, strict CSP & iOS/mobile compatibility hardening, automated GitHub Pages `/hk-night-racer/` deployment workflow, and upgraded 3-Matrix Playwright Deep QC verified 32/32 gates `PASS`.)

## `confirmed`
- **Dual-Engine 60Hz Vehicle Physics (`src/physics/vehiclePhysics.ts`, `src/physics/pureTsPhysics.ts`, `src/physics/vehicleTypes.ts`)**:
  - Guarded `<1ms` 8-byte `WebAssembly.instantiate` CSP probe + dynamic `import('@dimforge/rapier3d-compat')` + `RAPIER.init()` wrapped in strict `try/catch` and `3000ms` timeout (`RAPIER_INIT_TIMEOUT_MS = 3000`).
  - **Normal Browsers (`WASM`)**: Runs full Rapier3D 60Hz 4-wheel `DynamicRayCastVehicleController` with 60 silent pre-settle steps, lowered CoM, dynamic cones/barriers (`<= 14 m/s` cap), and Rapier camera raycast.
  - **Strict CSP Preview / WASM-Blocked Environments (`JS-SAFE`)**: Silently switches with zero `#loading-error` red box and zero uncaught exceptions to `PureTsVehicleSimulation` implementing the exact same 60Hz fixed-step contract: ~195 km/h AWD acceleration curve, speed-sensitive steering, `Space` handbrake drift slip + self-aligning torque, `TrackSpline` interpolated elevation + curb lift + containment wall tangential bounce (zero wall clipping), spring-damper pitch/roll/heave + 4 independent wheels (`wheel_fl/fr/rl/rr`), simplified rigid-body cone/barrier collisions (`<= 14 m/s`), engine-agnostic `castCameraRay` & `setLinearVelocity`, and full taillight/VFX/audio telemetry.
  - Subtle HUD physics mode pill (`#physics-badge`: cyan `WASM` / emerald `JS-SAFE`) embedded inside `.gear-row` with zero mobile HUD overlap.
- **Full-Repo CSP, Mobile & Subpath Hardening (`src/world/assets.ts`, `src/audio/engineAudio.ts`, `src/controls/input.ts`, `src/engine/renderer.ts`, `vite.config.ts`)**:
  - Removed unused `DRACOLoader` and `public/draco/` so `dist/` contains **0** Draco Web Workers and **0** unused Draco WASM/JS bundles; main `dist/assets/index-*.js` shrank from `3.30 MB` to `1.08 MB` (`306 kB` gzip) with **0** `eval()`, **0** `new Function()`, **0** `new Worker()`, **0** `127.0.0.1` hardcoded URLs, and **0** `Math.random()`.
  - Hardened `EngineAudioSystem` (`unlock/resume` on first touch/click/touchend including iOS Safari `interrupted` state, full `try/catch` protection), `WebGPURenderer -> WebGL2` fallback (`dispose` guard + `webglcontextlost` + safe DPR clamp), and `resolveAssetUrl()` trailing-slash normalization across both `/` and `/hk-night-racer/`.
- **GitHub Pages Automated Deployment (`vite.config.ts`, `.github/workflows/deploy.yml`)**:
  - `vite.config.ts` sets `base: process.env.GITHUB_ACTIONS === 'true' ? '/hk-night-racer/' : '/'`.
  - `.github/workflows/deploy.yml` builds on push to `main` with Node 20 (`npm ci` -> `GITHUB_ACTIONS=true npm run build`) and deploys `dist/` via `actions/upload-pages-artifact@v3` + `actions/deploy-pages@v4` with `contents: read`, `pages: write`, `id-token: write`.
- **Upgraded 3-Matrix Deep QC Verified (`qa/run_three_matrix_qa.py` -> `qa/artifacts/hk-night-racer-csp3m-20261225-155641/evidence.json`)**:
  - **32 / 32 Gates PASSED (`allGatesPassed: true`)**:
    - **Matrix A (Strict CSP `script-src 'self' 'unsafe-inline' blob:` on `127.0.0.1:5173`)**: Caught real `WebAssembly.instantiate()` CSP `CompileError`, kept `#loading-error` hidden, auto-switched to `JS-SAFE`, real `W`+`D`+`Space` driving reached `71.0 km/h`, moved `30.89m` along track with `maxAbsLateralOffset = 3.77m <= 7.25m` (0 wall penetration), `0` console errors, `0` uncaught `pageerror`, `0` HTTP 404s, max `69 DC` (`<= 165 DC`), non-black visual luma verified (`meanLuma = 33.05`).
    - **Matrix B (Desktop `1280×720` standard permissions)**: Rapier3D `WASM` active, `0` console errors, `0` page errors, `0` HTTP 404s, max `80 DC` (`<= 165 DC`), `6` VFX DC (`<= 12 DC`), `5` `PointLight`s (`<= 6`), `6,608` hero car tris (`<= 45,000`), all 4 static shots + Zone 2/4 QA cams + 3 live `drift_burst` shots + `#btn-quality` cycle + `?debug=1` Tweakpane passed.
    - **Matrix C (`GITHUB_ACTIONS=true` build mounted at `/hk-night-racer/` + Mobile Touch `844×390` & `390×844`)**: `0` HTTP 404s, `0` console/page errors, max `67 DC` (`<= 100 DC`), `0` HUD overlaps, `0` hero car occlusions, multi-touch Gas+Steer response `+41.9 km/h` (landscape) and `+50.3 km/h` (portrait), portrait toast show & dismiss verified.
- **Preserved Milestone A & B Foundations**:
  - Wet asphalt TSL shader, Hero Car satin crimson + bottom `0.35m` wet-grime mask + grounded contact shadow, Zone 2 granite POM wall, inverse-Fresnel light haze, AgX restrained bloom / WebGPU GTAO, 6-DC AAA VFX system enforcing all 6 Iron Laws, and 3-tier adaptive quality remain intact untouched.

## `rejected`
- **Single-threaded `socketserver.TCPServer` for Playwright multi-asset QA serving**: Rejected after parallel GLB/chunk fetches serialized on keep-alive; upgraded to `http.server.ThreadingHTTPServer` + `KeyP` RAF pause during static shots.
- **Bundling unused `DRACOLoader` + `public/draco/` in production `dist/`**: Rejected because both GLBs are uncompressed WebP and `DRACOLoader` introduced unused `new Worker()` + `1.3 MB` Draco WASM/JS files into `dist/`.

## `next`
1. **Enable GitHub Pages (one-time repo setting if not already set)**: Ensure GitHub Repository Settings -> Pages -> Source is set to **GitHub Actions** so `.github/workflows/deploy.yml` publishes live to `https://penduck26.github.io/hk-night-racer/`.
2. **Optional Milestone C**: Drop-in TRELLIS.2 widebody Huracán GLB (`<= 45k` tris) via `scripts/blender_prep_assets.py` or drift combo score HUD if desired.

## `unverified`
- **Hardware WebGPU Desktop High Path (MRT Normal + GTAO + Denoise + 7-step POM)**: Headless Linux VM Chromium runs SwiftShader WebGL2 (`AUTO · MED` / `AUTO · LOW`); hardware WebGPU MRT GTAO frame pacing remains to be spot-checked on a physical WebGPU desktop GPU.
- **Live GitHub Actions Pages Publish URL**: `.github/workflows/deploy.yml` and the exact `GITHUB_ACTIONS=true` `/hk-night-racer/` bundle were verified locally in Matrix C; live GitHub Actions run status depends on repository Pages settings after `git push`.
