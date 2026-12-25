# STATE.md — Persistent Engineering Memory (HK Night Racer)

## `phase`
`M0_FOUNDATION_BLUEPRINT_COMPLETE` (Contracts, 11-Ref Visual Bible, 80m×80m Metric Blueprint, Credential Probe, Offline Blender 5.3 Prep Script & AgX QC Viewer committed; main game application intentionally deferred to M1 per user directive.)

## `confirmed`
- **Repository & Reference Organization**: Executed `git pull`; relocated all 11 reference images (`01_tunnel_entry.png` through `11_hero_car_studio.jpeg`) via `git mv` into `refs/` and visually inspected every image individually.
- **Read-Only Credential Probe (`scripts/probe_asset_credentials.sh`)**: Executed cleanly with exit code `0`. Confirmed `0/5` paid API keys (`GEMINI_API_KEY`, `FAL_KEY`, `WORLD_LABS_KEY`, `ELEVENLABS_API_KEY`, `MESHY_API_KEY`) present in remote VM -> **Full Zero-Monthly-Fee Pipeline** locked in (`Colab GPU TRELLIS.2 + Local Windows Blender 5.3 + Poly Haven CC0 + CC0 Foley MP3`).
- **Evaluation Contract (`AGENTS.md`)**: Locked Hard Requirements (Three.js r185+ `three/webgpu` `WebGPURenderer` + `RenderPipeline` + `AgXToneMapping`, no `EffectComposer`/`renderAsync()`, single `uElapsed`, seeded PRNG only, Rapier 60Hz + 60 silent pre-settle steps, `shadowSide: DoubleSide`, wall signage raycast-snap `<= 0.01m`, AAA VFX 6 Iron Laws, desktop 60 FPS / `pixelRatio <= 1.6` / draw calls `<= 165` / dynamic `PointLight <= 6` / hero car `<= 45k tris` / zero console errors / zero 404s, `SUCCESS`/`STALL`/`BLOCKED` protocol) separated cleanly from Working Hypotheses.
- **Reference Bible (`docs/REFERENCE_BIBLE.md`)**: Mapped all 11 `refs/` images to exact Hong Kong signage text (`All Districts 往各區`, `Central 中區`, `Kennedy Town 堅尼地城 1B/4`, `Sai Ying Pun · Sheung Wan 西營盤・上環 1A`, `HKeToll $8/$12.5/$20/$25 eT`, `citibank 花旗銀行`, `HSBC 滙豐`), architectural silhouettes (BOC X-frame, BOA red/blue strips, Connaught Rd curved teal footbridge, Hysan giant blue LED, Central Plaza + HKCEC + 2 harbour lasers), Kelvin lighting temperatures, and widebody Huracán metric dimensions (`4.52m × 2.08m × 1.165m`, `2.62m` wheelbase, 5-part rig, `0.35m` bottom wet-grime mask).
- **Metric Circuit Blueprint (`data/layout.json`)**: Validated JSON syntax (`22` closed-loop clockwise centerline points inside `[-30, +30]` within the `80m × 80m` `[-40, +40]` sandbox, `11.0m` road width, `0.15m` height / `0.02m` bevel curbs, `12` knockable traffic cones, `6` knockable water barriers, hero spawn at `(-30, 0, 21)` facing North into Zone 1 portal, `4` fixed QA cameras).
- **Offline Blender 5.3 Prep Script & QC Viewer (`scripts/blender_prep_assets.py`, `tools/qc-viewer.html`)**: Python syntax verified via `python3 -m py_compile`; Bash syntax verified via `bash -n`; `tools/qc-viewer.html` uses `@google/model-viewer` v4 with `tone-mapping="agx"` and automated bounds/tri/5-node rig checks.

## `rejected`
- **Paid Cloud 3D/Audio API Dependencies**: Rejected for this project because all 5 API keys are absent; replaced by zero-monthly-fee Colab GPU TRELLIS.2 + Local Blender 5.3 + Poly Haven CC0 + CC0 Foley MP3.
- **Legacy Three.js Post-Processing & Non-Deterministic APIs**: Explicitly banned `EffectComposer`, `UnrealBloomPass`, `renderAsync()`, and `Math.random()`.
- **Single-Sided Open Tunnel Ribbons**: Rejected heuristic `recalc_face_normals` on open tunnel wall planes in `scripts/blender_prep_assets.py`; replaced with closed manifold solid cross-sections for tunnel walls/vault and explicit `+Z` normal enforcement on the road ribbon.

## `next`
1. **Local Windows Machine (0 Token)**: Pull latest `main`, optionally place a Colab TRELLIS.2 `assets/raw/hero_car.glb` if desired, and run:
   ```powershell
   blender --background --python scripts/blender_prep_assets.py
   ```
2. **Local Visual QC**: Open `tools/qc-viewer.html` (via local static server such as `npx serve .` or `python -m http.server`) and confirm `assets/raw/hero_car_clean.glb` (`<= 45k tris`, `Y_min ≈ 0.000m`, `5/5` named nodes) and `assets/raw/track_clean.glb` under `AgX` tone mapping, then commit & push the generated GLBs (or keep lightweight/Git LFS if preferred).
3. **Milestone M1 (Next Antigravity Session)**: Scaffold `three` r185+ `three/webgpu` (`WebGPURenderer` + `RenderPipeline` + `AgXToneMapping`) + `@dimforge/rapier3d-compat` 60Hz physics + 60-step pre-settle + drivable 5-part Huracán + 4 QA camera capture harness.

## `unverified`
- **Live Blender 5.3 Runtime Execution**: `scripts/blender_prep_assets.py` passed `python3 -m py_compile` on Linux, but has NOT yet been executed inside Windows local Blender 5.3 (Blender is intentionally offline on user's Windows workstation, not installed in this cloud VM).
- **Generated GLB Assets (`assets/raw/track_clean.glb`, `assets/raw/hero_car_clean.glb`)**: Not yet produced or visually verified in `tools/qc-viewer.html`.
- **Working Hypotheses in `AGENTS.md` Part 2**: Drift curve feel over the `15m` corner radii, distance-gated `18m` granite POM performance, and wet-asphalt reflection budget await M1/M2 runtime profiling.
