# STATE.md — Persistent Engineering Memory (HK Night Racer)

## `phase`
`M0_1P5KM_CORRIDOR_BLUEPRINT_READY` (Upgraded from 80m×80m micro-loop to **1.5 km high-speed Hong Kong Island 4-zone closed-loop corridor** `~455m × 282m`, `1,484.8m` loop, `13.0m` road width; `AGENTS.md` and other M0 artifacts preserved intact; main game app still deferred to M1.)

## `confirmed`
- **Repository & Reference Organization**: All 11 reference images (`01_tunnel_entry.png` through `11_hero_car_studio.jpeg`) organized in `refs/` and individually inspected.
- **Read-Only Credential Probe (`scripts/probe_asset_credentials.sh`)**: Executed cleanly (`0/5` paid API keys present) -> **Full Zero-Monthly-Fee Pipeline** active (`Colab GPU TRELLIS.2 + Local Windows Blender 5.3 + Poly Haven CC0 + CC0 Foley MP3`).
- **Evaluation Contract (`AGENTS.md`)**: Unchanged and enforced (Three.js r185+ `three/webgpu` `WebGPURenderer` + `RenderPipeline` + `AgXToneMapping`, no `EffectComposer`/`renderAsync()`/`Math.random()`, single `uElapsed`, Rapier 60Hz + 60-step pre-settle, `shadowSide: DoubleSide`, wall signage raycast-snap `<= 0.01m`, AAA VFX 6 Iron Laws, desktop 60 FPS / `pixelRatio <= 1.6` / draw calls `<= 165` / dynamic `PointLight <= 6` / hero car `<= 45k tris` / zero console errors / zero 404s).
- **1.5 km High-Speed Corridor Upgrade (`data/layout.json` v2.0.0 + `docs/REFERENCE_BIBLE.md`)**:
  - Outer road envelope: **`455m × 282m`** (`X ∈ [-227, +228]`, `Z ∈ [-141, +141]`), total closed-loop centerline length **`1,484.8 m`** (~`35.6s` lap at `150 km/h`).
  - Road width **`13.0 m`** (`half_width = 6.5m`) with `0.15m` high, `0.02m` beveled curbs; minimum turn radius **`24.0 m`**, max grade **`2.0%`**, minimum non-adjacent track clearance **`98.2 m`**.
  - 4 balanced drivable zones:
    - **Zone 1 (`~392m`)**: Western Harbour Crossing tunnel approach gantry (`HKeToll $8/$12.5/$20/$25`, `All Districts 往各區`, `Central 中區`) + orange-white cone funnel -> long curved dual-LED tunnel bore + modular `16m` arch ribs -> 3-panel split gantry & `14` left-wall reflective chevron clusters.
    - **Zone 2 (`~356m`)**: Central historic granite stonewall uphill bend (distance-gated POM `18m`) + guardrail + No Right Turn sign + BOC X-frame white LED & BOA red/blue towers -> boulevard canyon -> Connaught Rd curved teal arched pedestrian footbridge straightaway with wall-lamp barriers.
    - **Zone 3 (`~348m`)**: Causeway Bay Hysan giant blue LED mega-screen (`24m × 16m`) -> dense double-decker vertical HK neon corridor (`44` lightboxes batched by 5 palettes, `citibank`/`HSBC` fascias) + `11`-stripe golden-yellow HK zebra crossing **high-speed S-bend**.
    - **Zone 4 (`~389m`)**: Victoria Harbour open waterfront top-speed straight (low `1.1m` north promenade rail keeping dark harbour water, chromatic reflections, Central Plaza, HKCEC, Cheung Kong, HSBC, and `2` diagonal sky lasers 100% unobstructed) sweeping smoothly back to Zone 1 tunnel portal.
- **Draw-Call Protection (`<= 165` Budget)**: Strictly constrained roadside corridor facades to **`<= 20.0 m`** from road edges; batched static corridor geometry in `scripts/blender_prep_assets.py` by PBR material (`~27` exported meshes total for the entire 1.5 km track!) and defined `instancing_architecture` pools in `data/layout.json` for runtime `InstancedMesh` reuse (streetlamps, cones, water barriers, tunnel arch ribs, vertical neon lightboxes, facade bays).
- **Syntax & Schema Cross-Check**: Verified `data/layout.json` JSON validity, exact 1.5 km spline metrics, `scripts/blender_prep_assets.py` Python compilation (`py_compile`), and dry-run schema key alignment with zero errors.

## `rejected`
- **80m × 80m Micro-Loop Scale (`data/layout.json` v1.0.0)**: Rejected after scale evaluation — a `~214m` loop takes only ~`5s` at `150 km/h` and could not give all 10 environment reference images room to transition naturally; replaced with the `1,484.8m` (`455m × 282m`) high-speed 4-zone corridor.
- **Unbounded Full-City Block Fill**: Rejected to protect the `draw calls <= 165` and `60 FPS` WebGPU budgets; replaced with a strict `<= 20m` roadside facade corridor + modular `InstancedMesh`/material-batched pools + sparse skyline landmarks.
- **Paid Cloud 3D/Audio APIs & Legacy Three.js Post-Processing**: Remain rejected per M0 decisions.

## `next`
1. **Local Windows Machine (Step 3 — Offline Blender 5.3, 0 Token)**:
   ```powershell
   git pull
   blender --background --python scripts/blender_prep_assets.py
   ```
2. **Local Visual QC**: Open `tools/qc-viewer.html` (via local static server) to inspect `assets/raw/track_clean.glb` (confirm 1.5 km 4-zone transitions, ~27 batched meshes, clean road normals, 0.02m beveled curbs, open north waterfront) and `assets/raw/hero_car_clean.glb` (`<= 45k tris`, `Y_min ≈ 0.000m`, `5/5` named nodes) under `AgX` tone mapping.
3. **Milestone M1 (Next Antigravity Session)**: Scaffold `three` r185+ `three/webgpu` (`WebGPURenderer` + `RenderPipeline` + `AgXToneMapping`) + `@dimforge/rapier3d-compat` 60Hz physics + 60-step pre-settle + drivable 5-part Huracán + `InstancedMesh` props + 4 QA camera capture harness.

## `unverified`
- **Live Windows Blender 5.3 Execution**: `scripts/blender_prep_assets.py` passed `python3 -m py_compile` and schema dry-run verification on Linux, but has NOT yet been executed inside Windows local Blender 5.3 to generate `assets/raw/track_clean.glb` and `assets/raw/hero_car_clean.glb`.
- **Runtime High-Speed Physics & Draw-Call Profiling**: `150–240 km/h` cornering feel on the `24.0m` min-radius bends and live WebGPU draw-call / frame-time telemetry await M1 execution.
