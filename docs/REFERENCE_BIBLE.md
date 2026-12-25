# REFERENCE_BIBLE.md — Visual, Architectural & Metric Alignment Guide

> Source of truth mapping all **11 reference images** in [`refs/`](../refs/) to exact geometry, signage typography, PBR materials, Kelvin lighting temperatures, and vehicle proportions for **HK Night Racer** — upgraded to the **1.5 km High-Speed Hong Kong Island Closed-Loop Corridor** (`~450m × 280m` outer envelope, `~1,485m` centerline, `13.0m` road width, `4 × 350–400m` seamlessly connected drivable zones).

---

## Circuit Scale & Corridor Performance Architecture

| Parameter | Specification | Performance / Gameplay Rationale |
| --- | --- | --- |
| Overall Footprint | `~455m × 282m` (`X ∈ [-227, +228]`, `Z ∈ [-141, +141]`) | Supports authentic `150–240 km/h` supercar pacing (~`35s` lap) with distinct visual transitions across all 4 zones |
| Closed-Loop Length | `~1,484.8 m` (`Zone 1: 392m`, `Zone 2: 356m`, `Zone 3: 348m`, `Zone 4: 389m`) | Each zone spans `350m–400m` so all 10 environment refs breathe naturally without visual crowding |
| Roadway & Curbs | `13.0 m` road width (`halfWidth = 6.5m`) + `0.15m` high (`0.02m` bevel) curbs | Wide 3-lane HK expressway feel; minimum centerline turn radius `24.0m`, max uphill grade `2.0%` |
| Roadside Corridor Envelope | Strictly **`<= 20.0 m`** from road edges (plus sparse distant skyline anchors) | Keeps geometry lean and ensures zero overlap across the 1.5 km circuit (min non-adjacent clearance `98.2m`) |
| Instancing & Batching | Streetlamps, tunnel arch ribs, cones, water barriers, vertical neon boxes & modular building bays use `InstancedMesh` / material-batched meshes | Strictly preserves `AGENTS.md` redlines (`draw calls <= 165`, `>= 60 FPS`, `<= 6` dynamic `PointLight`s) |

---

## Global Night Atmosphere & Palette Summary

| Element | Reference Anchors | Target Hex / Kelvin | Notes |
| --- | --- | --- | --- |
| Rainy Night Sky Dome | `06`, `07`, `09`, `10` | `#050A14` zenith → `#0E1A30` horizon haze | Deep midnight indigo with subtle warm-cyan urban light dome over Central/CWB |
| Wet Asphalt Road | `02`, `04`, `06`, `07`, `08` | `#181A1F` base, puddle roughness `0.04–0.10`, damp `0.28–0.38` | Strong elongated vertical specular streaks from overhead strips, taillights & neon |
| Sodium-Vapor Streetlamps | `01`, `04`, `05`, `06`, `08` | `2400K–2800K` (`#FFAA44` / `#FFB85C`) | Warm amber pools contrasting against cool cyan/blue LED facades |
| Tunnel Continuous LEDs | `02`, `03` | `5000K–5600K` (`#F2F8FF` / `#E6F2E8`) | Crisp linear ceiling strips reflecting cleanly down damp lanes & ceramic walls |
| Central Architectural LEDs | `04`, `06`, `09` | `6500K–7500K` ice-white (`#D6F0FF`), cyan (`#28D8FF`), magenta (`#FF2E88`) | Sharp geometric outlines (BOC X-frame, Exchange/Jardine trims, HSBC trusses) |
| Causeway Bay Commercial Glow | `07`, `08` | Electric blue (`#1C7BFF`), crimson (`#FF2638`), golden amber (`#FFCC22`) | High-density stacked vertical lightboxes + Hysan-style mega LED screen |

---

## Zone 1 (~390m): Western Harbour Crossing Tunnel Portal, Long Curved Bore & Split Exit (`refs/01` – `refs/03`)

### `refs/01_tunnel_entry.png` — Tunnel Portal & HKeToll Approach Gantry
- **Structural Layout**:
  - 3-lane open-cut approach flanked by sloped cast-concrete retaining walls (`~4.5m–6.0m` high) topped with dark night-lit subtropical foliage.
  - Concrete overhead gantry beam spanning full `13.0m` carriageway at `5.6m` clear height, supporting two stacked sign assemblies:
    1. **Upper Dark LED Matrix (HKeToll)**: Black matte bezel housing amber/orange LED numerals + crisp white/cyan vehicle pictograms:
       - Left column: Motorcycle icon **`$8`** | Private car icon **`$20`**
       - Right column: Taxi icon **`$12.5`** | Bus/Truck icon **`$25`**
       - Bottom-right corner: Cyan glowing **`eT`** (HKeToll) emblem.
    2. **Lower Highway-Blue Gantry Sign (`#134A9E` reflective blue, white rounded border)**:
       - Left panel (1 lane): **`All Districts`** / **`往各區`** + white downward lane arrow.
       - Right panel (2 lanes): **`Central`** / **`中區`** + two white downward lane arrows.
  - **Tunnel Portal Headwall**: Rectangular concrete portal opening with overhead illuminated banner strip and lane-control matrix signals (green downward arrows `↓` for open lanes, red `×` on closed service/adjacent bore).
- **Roadside Props & Dressing**:
  - Dense rhythmic arrays of **orange-and-white reflective traffic cones** (`0.72m` tall, `0.36m` square rubber base) lining both shoulders and approach taper — **physics-enabled knockable props** in `data/layout.json`.
  - Yellow warning sign (`Keep a safe distance / 保持安全距離`) and blue `eT` HKeToll square sign mounted on right retaining wall.
  - Backlit rectangular advertising billboards inset along sloped concrete retaining walls (`shadowSide: DoubleSide`, raycast-snapped `<= 0.01m`).
- **Lighting**: High-mast warm sodium-vapor pole lights (`2500K`, `#FFA438`) casting warm amber wash across concrete walls and damp asphalt; cool-white floodlamps mounted underneath blue gantry sign illuminating the sign face.

### `refs/02_tunnel_inside.png` — Curved Tunnel Bore & Continuous Dual LED Strips
- **Structural Layout**:
  - Long sweeping curved tunnel vault (`~260m` enclosed bore, `13.0m` carriageway + `0.70m` narrow raised maintenance walkways on each side; clear width `14.4m`, crown height `6.0m`), reinforced by modular repeating arch ribs spaced every `16m` (`InstancedMesh` / batched).
  - Upper arch/ceiling: Dark soot-weathered charcoal concrete (`#141517`, roughness `0.88`) so overhead strips pop with dramatic contrast.
  - Lower walls (`0m–3.2m`): Curved/angled off-white/cream ceramic wall panels (`#C9C8BE`, roughness `0.32–0.42`, subtle vertical panel seams every `2.0m`) that catch soft red taillight and overhead light reflections.
  - Right walkway wall recesses: Steel emergency exit doors flanked by vertical warm-white bulkhead wall sconces (`3800K`).
- **Lighting & Overhead Equipment**:
  - **Two continuous parallel rows of recessed ceiling LED light tubes** (`5200K`, `#F4FAFF`) following the long tunnel spline curve cleanly — core geometry + controlled emissive intensity so AgX retains crisp white lines without washing out the vault.
  - Small suspended illuminated overhead SOS/CCTV sign boxes and subtle green ceiling lane-status indicator dots.
- **Road Markings**: Double solid white centerline (`0.12m` each, `0.10m` gap) + solid white edge lines on dark damp asphalt.

### `refs/03_tunnel_split.png` — Bifurcation Curve & Left-Wall Reflective Chevrons
- **Structural Layout**:
  - Widening right-hand sweeping tunnel curve transitioning toward the exit portal, with **3 side-by-side suspended highway-blue directional gantry signs** (`#114C9E`, thin silver-white border):
    1. Far-left panel: **`Kennedy Town`** / **`堅尼地城`** | bottom row: black-bordered **`1B`** exit box + white downward arrow + yellow Route **`4`** shield.
    2. Center-left panel: **`Sai Ying Pun`** / **`Sheung Wan`** / **`西營盤・上環`** | bottom row: **`1A`** exit box + white downward arrow.
    3. Right wide panel: **`Central`** / **`中區`** | bottom row: **`1A`** box + downward arrow + Route **`4`** shield + downward arrow + Route **`4`** shield.
  - **Ceiling Lighting**: Dashed white LED strip rows (`5200K`) fanning from 2 lanes into 3–4 parallel curved light trails following the widening vault, accented by tiny green lane-open LEDs along the inner curve.
  - **Left Curved Wall Chevrons**: Cream-beige concrete wall panels (`#C8C3AE`) featuring `14` rhythmic clusters of bold **black-and-white reflective chevron arrows** (`>>>>` pointing right along the curve) — MUST be raycast-snapped `<= 0.01m` to the curved inner tunnel wall.
  - **Road Markings**: Painted white lane-split directional arrow (`↑↗`) on asphalt, dashed white lane dividers, solid separation line.

---

## Zone 2 (~356–400m): Central Historic Granite Wall Uphill Bend, Boulevard Canyon & Connaught Rd Footbridge (`refs/04` – `refs/06`)

### `refs/04_central_stonewall.png` — Historic Granite Retaining Wall & Central Towers
- **Left Roadside (Hero Material Zone)**:
  - **Hong Kong Historic Dressed Granite / Ashlar Retaining Wall** (`3.1m` tall, spanning the sweeping `~140m` uphill climb from `Y = 1.0m` to `Y = 3.8m`): Irregular rectangular weathered warm-grey/ochre granite blocks (`#7D725B`–`#5A5243`, roughness `0.78–0.90`) with deep recessed mortar joints.
  - **Shader Spec**: Distance-gated **Parallax Occlusion Mapping (POM)** active within `0m–18m` of camera, fading cleanly into normal-mapped shading beyond `18m`. `shadowSide: THREE.DoubleSide`.
  - Topped by dark tropical foliage silhouette overhanging the stone coping.
  - **Pedestrian Guardrail**: Brushed galvanized steel HK standard roadside pedestrian railing (`1.05m` high, vertical infill bars + horizontal top/bottom rails) along sidewalk edge.
  - **Signage**: Iconic HK red-ringed circular **No Right Turn** sign (`0.60m` diameter, white disk, black right-turn arrow crossed by diagonal red slash) mounted on galvanized grey pole (`2.4m` tall) beside the stone wall.
  - **Roadside Edge**: Double yellow lines along curb + recessed dark cast-iron roadside stormwater drainage grating.
- **Skyscraper Backdrop (Exact Landmarks)**:
  - **Bank of China Tower (中銀大廈)**: Signature triangular prism massing (`135m` hero vista tower in Central infield) with razor-sharp **X-braced cool-white/ice-blue LED exterior outline** (`#D8F4FF`, `6800K`) + twin rooftop needle spires.
  - **Bank of America Tower**: Matte white architectural grid facade (`88m`) punctuated by vertical **crimson-red (`#FF2424`) and cool-blue/white (`#E0F0FF`) illuminated LED slit bars** and glowing top crown (`BANK OF AMERICA`).
  - Adjacent modular corridor facades strictly within `<= 20m` of road edges (`InstancedMesh`/batched) featuring dotted cyan/magenta/green pixel strips and warm golden-yellow interior office floor bands (`3200K`, `#FFD48A`).
- **Lighting**: Instanced warm sodium streetlamps (`2600K`, `#FFAF4A`, `28m` spacing) bathing the granite wall and wet road.

### `refs/05_central_boulevard.png` — Central Skyscraper Canyon & Heritage Colonnade
- **Canyon Proportion & Framing**:
  - Deep high-contrast urban canyon (`<= 20m` roadside facade envelope) connecting the uphill granite wall into the Connaught Rd straightaway.
  - Left side: Dark ribbed curtain-wall tower with sleek vertical **lemon-gold/yellow LED accent strips** (`#E8FF45`) and dark canopy trees lining the curb.
  - Right side: Raised concrete median topped with dense trimmed green hedge (`0.9m` tall) backed by a warm-uplighted **neoclassical colonnade heritage facade** (`3000K` warm cream `#F3DFB8`, deep arched bays) contrasting against towering modern glass skyscrapers with glowing red/blue rooftop corporate logos.
  - Scale & traffic cues: Authentic Hong Kong expressway width (`13.0m` total carriageway across 3 wide lanes) calibrated against HK red taxi and yellow double-decker Citybus proportions.

### `refs/06_central_footbridge.png` — Connaught Road Central Curved Footbridge Straightaway
- **Hero Architecture**:
  - **Curved Teal / Blue-Green Arched Pedestrian Footbridge**: Iconic Connaught Road Central steel bowstring/arch truss painted weathered seafoam-teal (`#3D8B86`, metallic `0.35`, roughness `0.48`), spanning `17.6m` across the `13.0m` carriageway at `5.8m` clear headroom, with glass/metal pedestrian enclosure and warm under-deck downlights (`3000K`).
  - **Concrete Wall-Lamp Barriers**: Sloped brutalist concrete Jersey/retaining walls (`1.3m` height) flanking the footbridge straightaway and featuring **evenly spaced recessed warm-amber wall-washer bulkhead lights** (`2900K`, `#FFB95A`, spacing `8.0m`) casting grazing pools across the concrete apron and wet asphalt.
- **Skyline Framing**:
  - Cluster of dark midnight-blue glass Central towers (Exchange Square / Jardine / Central Plaza cues) rimmed with crisp **electric cyan (`#24C8FF`)** and **neon magenta (`#FF2E9A`)** vertical corner LED strips and warm office window grids.
- **Chase-Cam Alignment**: Establishes the signature **low-angle rear chase camera** (`~1.25m` height, `~4.2m` behind rear bumper) showcasing the hero car's wide rear fenders, glowing horizontal red taillight bar, yellow HK rear plate, and reflections gliding across the wet lane.

---

## Zone 3 (~350m): Causeway Bay Hysan Mega-LED & High-Speed HK Neon S-Bend (`refs/07` – `refs/08`)

### `refs/07_cwb_hysan.jpg` — Hysan Place Style Giant Blue LED Corner
- **Hero Landmark (Outer Corner Facade)**:
  - **Massive Multi-Storey Curved/Wrapped Blue LED Mega-Screen** (`24.0m` wide × `16.0m` tall, mounted above a glass retail podium within the `20m` roadside envelope): Animated cool electric-blue/cyan/white commercial video shader (`#1A6BFF` / `#66D4FF` / `#FFFFFF`, driven deterministically by `uElapsed`), casting a strong cool-blue sheen over the high-speed corner entry.
  - Ground level: Bright retail showcase windows, glowing blue mall canopy sign (`#0F5CE8`), sidewalk trees lit from beneath by warm amber streetlamps (`2600K`).
  - Opposite side: Dark luxury boutique podium bays, upper vibrant cyan-blue billboard, low concrete planter median with green shrubs.
  - Background vertical anchor: Slender illuminated white terraced skyscraper (Lee Garden / CWB tower silhouette) rising ahead of the S-bend entry.
- **Vehicle Rear Alignment**: Confirms low-angle widebody Huracán rear perspective — wide sculpted rear diffuser, twin-side angular red LED taillight blades glowing onto wet asphalt, yellow HK rear license plate centered between exhaust/diffuser channels.

### `refs/08_hk_neon_street.jpeg` — High-Speed S-Bend Double-Decker HK Neon Corridor & Zebra Crossing
- **Dense Neon Signage Architecture (Instanced / Batched within `<= 20m` Envelope)**:
  - High-speed flowing S-bend (`min_r >= 26m`) framed by modular Hong Kong commercial podiums (`<= 20m` roadside depth) carrying **`44` multi-tier double-decker vertical projecting neon/LED lightboxes** cantilevered over the sidewalks on steel brackets (`4.2m–16.5m` elevation, batched across `5` neon color palettes for minimal draw calls):
    - Left facade: Deep-blue backlit **`citibank 花旗銀行`** fascia above ground-floor shops, topped by tightly stacked vertical traditional Chinese neon/acrylic signboards (crimson red `#FF2438`, warm cream `#FFF2D8`, golden amber `#FFB81C`, cobalt blue `#1B66FF`), plus exposed outdoor AC condenser units tucked between brackets.
    - Right facade: Bright white & red **`HSBC 滙豐`** ground-floor storefront fascia, wide horizontal red/black upper fashion billboard strip, and a vertical column of stacked multi-colored commercial sign boxes (electric blue, yellow, cyan, orange-red, black/white).
- **Road & Street Furniture**:
  - **Bold Golden-Yellow Hong Kong Zebra / Pedestrian Crossing Stripes** (`#F0B824` painted bars across the `13.0m` carriageway, `11` stripes) painted cleanly across the S-bend exit into Zone 4, accompanied by pedestrian guardrails and instanced warm sodium streetlamps (`2500K`).
- **Color Temperature Contrast**: Warm golden-amber shop interiors & overhead streetlamps (`2500K–3000K`) colliding dynamically with crisp cyan/blue/magenta/red neon tubes (`6000K+`) across rain-slicked yellow crossing paint.

---

## Zone 4 (~389m): Victoria Harbour Open Waterfront Top-Speed Straight & Sweeping Return Bend (`refs/09` – `refs/10`)

### `refs/09_central_skyline_ref.jpeg` — Open Waterfront Straight & Skyscraper Silhouette Proportions
- **Drivable Open Waterfront Expressway**:
  - A **`~350m+` flat-out straightaway** running Eastward along the north waterfront edge (`Z ≈ -134m`, descending smoothly to `Y = 0.0m`) before curving through a fast wide NE sweep directly back to the Zone 1 tunnel entry gantry.
  - **Left (North) Edge**: Strictly kept **100% open** above a low `1.1m` steel promenade railing (zero tall buildings on the north side) so drivers blast at `220+ km/h` with an unobstructed panorama of Victoria Harbour.
  - **Right (South) Edge**: Sparse low waterfront park verge opening up to the Central skyline silhouettes (`Bank of China Tower`, `Cheung Kong Center`, `HSBC Main Building`, `Admiralty / Bank of America` cluster).

### `refs/10_harbour_skyline.webp` — Victoria Harbour Water Reflections & Twin Sky Lasers
- **Harbour Water Plane (North Vista Beyond `Z < -140m`)**:
  - Expansive `720m × 210m` dark Victoria Harbour water plane (`#040812` base, `Y = -2.5m`) running a lightweight TSL animated ripple shader (driven by `uElapsed`) displaying **elongated vertical chromatic reflections** in cobalt blue (`#124CFF`), magenta (`#E8248A`), crimson (`#E82020`), emerald (`#12D88A`), and warm gold (`#FFB438`).
- **Skyline Horizon Band (`Z ≈ -320m to -345m`)**:
  - **Central Plaza** spire silhouette (`168m` tiered vertical golden-amber ribs + triangular illuminated pinnacle) beside the curved gull-wing silhouette of **HKCEC** (`62m` wide) at the waterline, flanked by **Cheung Kong**, **HSBC**, and Kowloon harbourfront neon rooftops (electric blue, crimson, magenta, amber).
- **2 Skyward Laser Beams (`Symphony of Lights`)**:
  - Exactly **2 volumetric diagonal emerald-cyan sky laser beams** (`#38FFB8` → transparent) projecting upward at `~32°–42°` angles from rooftop emitters into the dark indigo night sky, gently sweeping deterministically via `evaluateAt(t)` and obeying VFX Iron Laws #2 (soft fade), #3 (NaN guard), and #6 (1 instanced draw call).

---

## Hero Car Specification: Matte-Red Widebody Lamborghini Huracán (`refs/11_hero_car_studio.jpeg` + `06`/`07` Rear Views)

### Exact Metric Dimensions (1 unit = 1.0 meter)

| Dimension | Value (m) | Notes |
| --- | --- | --- |
| Overall Length | `4.52 m` | Nose carbon chin splitter (`+2.26m`) to rear diffuser/wing tip (`-2.26m`) |
| Overall Width (Widebody) | `2.08 m` | Base Huracán `1.924m` + riveted Liberty-Walk-style overfenders (`+0.156m`) |
| Overall Height (Roofline) | `1.165 m` | Ultra-low exotic stance; top of rear GT wing `~1.14m` |
| Ground Clearance | `0.095 m` | Front carbon splitter lip at `Y = 0.095m`, tires resting flush on `Y = 0.000m` |
| Wheelbase | `2.62 m` | Front axle `Z = -1.31m` (glTF `-Z` forward) / Blender `+Y = +1.31m`; Rear axle `Z = +1.31m` / Blender `-Y = -1.31m` |
| Front Track Width | `1.74 m` | Left wheel center `X = -0.87m`, Right `X = +0.87m` (flush widebody fitment) |
| Rear Track Width | `1.78 m` | Left wheel center `X = -0.89m`, Right `X = +0.89m` (staggered deep concave) |
| Front Wheel Diameter / Width | `0.67 m` (`R = 0.335m`) / `0.265 m` | 20" satin-gunmetal 5-split-Y forged spokes + red caliper |
| Rear Wheel Diameter / Width | `0.69 m` (`R = 0.345m`) / `0.325 m` | 20" deep-concave 5-split-Y forged spokes + red caliper |
| Triangle Budget | **`<= 45,000 tris`** | Hard Requirement in `AGENTS.md` |

### Mandatory 5-Part Dynamic Hierarchy (GLB Node Names)
All hero car exports (`assets/raw/hero_car_clean.glb`) MUST strictly provide these 5 top-level mesh/group nodes under the root so Rapier raycast suspension, steering pivot, and wheel spin bind automatically with zero manual offsets:

1. **`chassis_body`**: Complete body shell, riveted widebody overfenders, front louver vents, carbon-fiber front chin splitter + side skirts + wing mirrors + rear diffuser + swan-neck GT wing, tinted cockpit glass, headlights, glowing rear taillight bar, yellow HK rear license plate (`HK 8828` style), and brake calipers (non-rotating). Origin at `(0, 0, 0)` with tires resting flush on ground plane.
2. **`wheel_fl`**: Front-Left tire + satin-gunmetal forged rim + brake rotor. Local origin strictly at geometric center `(-0.87, 0.335, -1.31)` (Three.js / glTF) or `(-0.87, +1.31, 0.335)` (Blender).
3. **`wheel_fr`**: Front-Right tire + rim + rotor. Local origin strictly at geometric center `(+0.87, 0.335, -1.31)` (Three.js / glTF).
4. **`wheel_rl`**: Rear-Left wide tire + deep-concave rim + rotor. Local origin strictly at geometric center `(-0.89, 0.345, +1.31)` (Three.js / glTF).
5. **`wheel_rr`**: Rear-Right wide tire + deep-concave rim + rotor. Local origin strictly at geometric center `(+0.89, 0.345, +1.31)` (Three.js / glTF).

### Signature Visual & Material Breakdown (`11_hero_car_studio.jpeg` + `06`/`07`)
- **Matte / Satin Crimson Paint**: Base color `#B81D24` (sRGB), `metalness: 0.22`, `roughness: 0.44`, subtle `clearcoat: 0.16` (`clearcoatRoughness: 0.38`) — captures soft satin specular roll-off across the sharp Huracán shoulder creases and riveted fender flares.
- **Exposed Carbon-Fiber Aero Kit**: Dark woven graphite `#1B1D21`, `metalness: 0.15`, `roughness: 0.28`, `clearcoat: 0.65` applied to:
  - Front chin splitter + side endplates + dual vertical intake strakes
  - 5-slot front fender top louvers
  - Side skirt blades + rear vertical winglet
  - Wing mirror caps
  - Swan-neck rear GT wing & aggressive multi-fin rear diffuser
- **Lower `0.35m` Wet-Grime & Rain-Spray Shader Mask**: Procedural height-gated shader mask from `Y = 0.00m` to `Y = 0.35m` (`smoothstep(0.0, 0.35, localY)` modulated by world-space splash noise) darkening albedo by `~18%` and dropping roughness to `0.08–0.14` along the lower splitter, side skirts, fender bottoms, and rear diffuser to simulate Hong Kong rain-night road spray.
- **Lighting & Emissives (Aligned with `06` & `07` Low-Angle Rear Views)**:
  - **Front DRLs**: Crisp Huracán double-Y cool-white LEDs (`#F2F8FF`, emissive `3.5`).
  - **Widebody Rear Taillight Bar**: Sharp full-width angular crimson-red LED light signature (`#FF1424`, emissive `4.5` cruising / `9.0` braking) flanked by dark honeycomb vents, casting vibrant red reflections directly onto the wet asphalt beneath the rear diffuser as seen in `refs/06_central_footbridge.png` and `refs/07_cwb_hysan.jpg`.
  - **HK Rear License Plate**: Reflective Hong Kong amber-yellow rear plate (`#F2C220`) with crisp dark sans-serif registration characters, softly lit by dual white plate LEDs.
