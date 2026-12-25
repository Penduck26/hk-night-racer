# AGENTS.md — Non-Negotiable Evaluation Contract (HK Night Racer)

> **Project**: Hong Kong Island 80m × 80m High-Density Rainy-Night Continuous Drift Micro-Sandbox (`hk-night-racer`)  
> **Architecture**: Hybrid — Antigravity Remote Cloud (code, shaders, physics, QA) + GitHub (source of truth) + Local Windows Offline Blender 5.3 (3D geometry/GLB prep, 0 token cost) + Zero-Monthly-Fee Asset Route (Colab GPU TRELLIS.2, Poly Haven CC0, CC0 Foley MP3).

---

## PART 1: HARD REQUIREMENTS (Non-Negotiable Invariants)

Any milestone violating any item below **FAILS** verification and may not report `SUCCESS`.

### 1.1 Renderer & Graphics Stack
- **Mandatory Engine**: `three` **r185+** using `three/webgpu` (`WebGPURenderer` + `RenderPipeline` + `THREE.AgXToneMapping`).
- **Automatic Fallback**: Must initialize `WebGPURenderer` with graceful automatic WebGL2 backend fallback when WebGPU is unavailable (e.g., headless CI or older GPUs).
- **Strictly Forbidden**:
  - Legacy `EffectComposer` / `UnrealBloomPass` from `three/addons/postprocessing/*`.
  - Deprecated `renderer.renderAsync()` (use standard `await renderer.init()` followed by synchronous `renderer.render(scene, camera)` or `renderPipeline.render()` per Three.js r185+ API).
- **Color Management**: Linear working space, sRGB output textures for color/albedo/emissive maps, `THREE.AgXToneMapping`, calibrated exposure so neon/LED highlights desaturate naturally without neon clipping.

### 1.2 Determinism, Coordinate System & Physics
- **Unified Shader Clock**: Every procedural/TSL/custom shader animation in the scene MUST be driven by a single shared uniform: `uElapsed = uniform(0)`. Independent `Date.now()` / `performance.now()` shader clocks are forbidden.
- **Deterministic Randomness**: All procedural placement, rain seeding, traffic cone jitter, building window lights, and VFX particle seeds MUST use a deterministic seeded PRNG (e.g., Mulberry32 / SFC32). **`Math.random()` is strictly forbidden** anywhere in `src/` or build/prep scripts.
- **Physics Engine**: Mandatory `@dimforge/rapier3d-compat` running at a fixed **60 Hz** simulation step (`FIXED_DT = 1 / 60`) with accumulator clamping (prevent spiral of death).
- **Silent Pre-Settle**: Before frame 0 gameplay/QA capture begins, execute **60 silent physics steps** (`1.0s` simulated time) so the hero car suspension, tires, traffic cones, and water barriers rest cleanly on the road with zero initial drop/bounce artifacts.
- **Shadow Integrity**: Every wall, retaining wall, tunnel shell, curb barrier, and building facade MUST set `material.shadowSide = THREE.DoubleSide` to eliminate light leaks and single-sided shadow holes.
- **Surface-Snapped Signage**: Every wall-mounted sign, billboard, chevron panel, or wall lamp MUST be raycast-snapped to its supporting surface with gap `<= 0.01m` (`0.004m–0.01m` normal offset to prevent z-fighting while guaranteeing zero floating assets).
- **Metric Units & Coordinate Convention**:
  - `1 unit = 1.0 meter`.
  - Runtime (Three.js / glTF 2.0): Right-handed, **+Y Up**, **+X East**, **-Z North** (circuit blueprint in `data/layout.json` uses Three.js world `(x, y, z)` coordinates; Blender prep scripts convert cleanly via glTF exporter `+Y Up`).

### 1.3 AAA VFX 6 Iron Laws
1. **Silhouette & Layering Before Bloom**: Every light source, neon sign, car taillight, rain streak, and tire smoke plume MUST read clearly with strong core/mid/halo layering and value contrast *with Bloom turned off*. Bloom is subtle optical polish, never a substitute for shape hierarchy.
2. **Scene-Depth Soft Particles (`0–0.45m`)**: Every translucent particle / volumetric beam / tire-spray / puddle-mist shader MUST fade smoothly against the scene depth buffer over `0.0m` to `0.45m` (`smoothstep(0.0, 0.45, sceneDepth - fragDepth)`) to eliminate hard intersection seams against asphalt, curbs, and walls.
3. **NaN / Inf Protection in All Shaders**: Every custom TSL/WGSL/GLSL shader MUST guard divisions, `pow()`, `sqrt()`, `normalize()`, and `log()` with safe epsilons and finite clamps (`clamp(..., 0.0, MAX_RADIANCE)`) so a single `NaN`/`Inf` pixel can NEVER poison the Bloom pyramid into a black screen.
4. **Zero Per-Frame Allocation in `update()`**: No `new THREE.Vector3()`, `new THREE.Quaternion()`, `new THREE.Matrix4()`, array literals, closures, or object allocations inside per-frame `update(dt)` loops. Pre-allocate scratch objects at module/class scope.
5. **Deterministic Time Evaluation (`evaluateAt(t)`)**: All VFX systems, skyline lasers, animated LED boards, and rain shaders MUST expose `evaluateAt(t: number)` so automated QA captures at fixed timestamps are bit-for-bit reproducible.
6. **VFX Draw Call Budget (`<= 12`)**: Combined draw calls across all VFX layers (rain streaks, ground splashes, tire spray/smoke, brake/headlight volumetric cones, harbour laser beams, puddle ripples) MUST stay **`<= 12` draw calls** via GPU instancing and merged particle buffers.

### 1.4 Performance & Runtime Quality Redlines
| Metric | Hard Limit | Verification Method |
| --- | --- | --- |
| Desktop Frame Rate | **>= 60 FPS** | Runtime HUD / automated perf probe |
| Pixel Ratio Cap | **`<= 1.6`** | `Math.min(window.devicePixelRatio, 1.6)` |
| Total Draw Calls | **`<= 165`** | `renderer.info.render.calls` across all 4 QA cams |
| Dynamic `PointLight`s | **`<= 6`** | Scene graph traversal count |
| Hero Car Geometry | **`<= 45,000 tris`** | GLB inspect + `tools/qc-viewer.html` + runtime |
| Console Errors | **`0`** | Automated Playwright/browser console check |
| Network 404s | **`0`** | Network response audit (all assets/textures/audio) |

### 1.5 Asset Pipeline & Privacy Discipline
- `scripts/probe_asset_credentials.sh` is strictly read-only and MUST NEVER echo secret key values.
- Missing external API keys automatically route to the **Zero-Monthly-Fee Pipeline**: Colab GPU TRELLIS.2 + Local Windows Blender 5.3 (`scripts/blender_prep_assets.py`) + Poly Haven CC0 PBR + CC0 Foley MP3.
- Hero car GLB MUST expose 5 cleanly separated named hierarchy nodes: `chassis_body`, `wheel_fl`, `wheel_fr`, `wheel_rl`, `wheel_rr`, with wheel origins centered at each wheel's exact geometric center and car resting flush on `Y = 0` (`Z = 0` in Blender).

### 1.6 Milestone Termination Protocol
Every milestone report MUST conclude with exactly one honest status tag:
- **`SUCCESS`**: All Hard Requirements and milestone acceptance criteria verified with objective evidence.
- **`STALL`**: Verification failed after at most **3 focused repair iterations** on the same root cause; stop immediately, document confirmed root cause and failed hypotheses in `docs/STATE.md`, and request guidance.
- **`BLOCKED`**: Hard external dependency prevents progress (e.g., missing local Blender export not yet pushed, unreachable external host, or missing required hardware/API). Document exact unblock steps in `docs/STATE.md`.

---

## PART 2: WORKING HYPOTHESES (Tunable Design Assumptions)

The following items are initial engineering hypotheses. They may be refined empirically during implementation and QA without violating Part 1.

1. **80m × 80m Compact Drift Circuit Geometry (`data/layout.json`)**:
   - Hypothesis: An `11.0m`-wide closed-loop track (`~210m` centerline perimeter) fits cleanly inside `[-40, +40]` on X and Z with comfortable `>= 12m` minimum inner turn radii so a `4.52m × 2.08m` widebody Huracán can hold continuous 45°–60° drift angles through all 3 drivable urban zones while keeping Zone 4 Victoria Harbour skyline permanently framed beyond the north waterfront opening.
   - Falsification test: Drive 3 consecutive laps at 60–110 km/h in Rapier physics; adjust apex radii or banking if turn exits feel pinched.
2. **Distance-Gated POM on Zone 2 Granite Stone Wall**:
   - Hypothesis: Applying 6–8 step Parallax Occlusion Mapping (POM) only within `0m–18m` of the camera (smoothly fading to normal-map-only beyond `18m`) preserves crisp ashlar granite relief (`refs/04_central_stonewall.png`) at `< 0.4ms` GPU cost.
3. **Wet Asphalt Reflection Strategy**:
   - Hypothesis: Combining a low-res planar reflection target (or cube/env reflection probe per zone) with noise-masked puddle roughness (`0.04` in puddles, `0.34` on damp aggregate) and specular streak lobes achieves GTA-6 wet-night neon reflections without exceeding `<= 6` dynamic `PointLight`s or `<= 165` draw calls.
4. **Hero Car Bottom `0.35m` Wet-Grime Shader Mask**:
   - Hypothesis: Modulating world/local-height `smoothstep(0.0, 0.35, localY)` with triplanar splash noise adds believable rainwater spray, darkened roughness, and micro-droplet sheen along the carbon splitter, side skirts, and lower widebody fenders without extra draw calls.
5. **Zero-Cost Asset Production Cadence**:
   - Hypothesis: Starting with procedural Blender 5.3 shells (`track_clean.glb` + procedural fallback `hero_car_clean.glb`) unblocks physics, camera, shaders, and VFX immediately, and later dropping a TRELLIS.2 high-detail `assets/raw/hero_car.glb` through the same `scripts/blender_prep_assets.py` normalizer upgrades visuals with zero gameplay code changes.
6. **Arcade-Sim Drift Physics Feel**:
   - Hypothesis: A Rapier dynamic chassis rigidbody paired with custom raycast wheel suspension (`4` rays) + speed-sensitive Pacejka-lite lateral slip curve + gentle counter-steer assist gives accessible keyboard/gamepad drifting while remaining physically grounded over `0.15m` beveled curbs and knockable cones/barriers.
