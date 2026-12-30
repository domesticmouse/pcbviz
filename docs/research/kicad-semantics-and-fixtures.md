# Research: KiCad 8–10 DRC/Format Semantics, Blood `0.0.26` `std.json`, and 9-Fixture Empirical Audit

**Issue:** `domesticmouse/pcbviz#46` (Map: `domesticmouse/pcbviz#45`)  
**Toolchain verified:** `blood 0.0.26 (#26b18274, store vintage #33f2e756)`  
**Fixtures audited:** All 9 bundled KiCad `10.0` (`version 20260206`) `.kicad_pcb` + `.kicad_pro` pairs under `fixtures/kicad/`  
**Primary sources:**
- Upstream KiCad source (`gitlab.com/kicad/code/kicad`, `master`):
  - `pcbnew/board_design_settings.cpp`, `common/project/net_settings.cpp`, `include/netclass.h`
  - `pcbnew/zones.h`, `pcbnew/zone_settings.h`, `pcbnew/zone_filler.cpp`, `pcbnew/pad.cpp`, `pcbnew/padstack.h`, `pcbnew/padstack.cpp`, `pcbnew/footprint.cpp`, `pcbnew/board.cpp`, `pcbnew/convert_shape_list_to_polygon.cpp`
  - `pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr_parser.cpp`, `pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.cpp`
  - `pcbnew/drc/drc_engine.cpp`, `pcbnew/drc/drc_provider_edge_clearance.cpp`, `pcbnew/drc/drc_provider_disallow.cpp`, `pcbnew/drc/drc_provider_copper_clearance.cpp`
- Official KiCad documentation (`docs.kicad.org`, `dev-docs.kicad.org`)
- Blood `0.0.26` stdlib (`blood map --sig 'std.json.*'`, `blood show --docs std.json.Cursor std.json.decode`)

---

## Executive Summary

1. **Two KiCad S-expression traps caught directly in upstream C++ source:**
   - **`(zone_connect 3)` is `THT_THERMAL`, NOT `Inherit`:** In `pcbnew/zones.h`, `enum class ZONE_CONNECTION` defines `INHERITED = -1` (omitted when serialized), `0 = NONE`, `1 = THERMAL`, `2 = FULL` (solid), and **`3 = THT_THERMAL`** (thermal relief for PTH pads, solid for SMD). Assuming `3 = Inherit` would misparse footprint/pad `THT_THERMAL` overrides.
   - **Pad `(at x y angle)` has footprint-relative `(x, y)` but board-frame ABSOLUTE `angle`:** In `pcb_io_kicad_sexpr_parser.cpp`, `parsePAD()` explicitly documents that pad `angle` is board-absolute, and when omitted the pad is `0°` board-absolute regardless of parent footprint rotation (confirmed empirically on all 9 KiCad 10 fixtures).
2. **Pad `(clearance ...)` applies to ALL copper clearances (tracks, vias, pads, pours) AND hole clearances**, not pours alone — and 8 of the 9 bundled fixtures use `(clearance 0.6)` on `FID1`–`FID3` fiducials.
3. **Keepout rule areas test exact copper-body intersection (`clearance = 0`)**, NOT copper-body + netclass clearance inflation: tracks/vias/pads/pours simply must not intersect the keepout polygon (`zoneOutline->Collide(shape, 0)`).
4. **Blood `0.0.26` stdlib already ships a pure, zero-capability (`caps: []`) RFC 8259 JSON suite (`std.json`):** `std.json.Cursor` (zero-allocation streaming navigator), `std.json.Doc`, `std.json.Value`, and `std.json.decode<T: std.Json>` all work in `pcbviz.core` on both desktop and `wasm32-unknown-unknown` with **no custom JSON parser needed**.
5. **Critical `0.40 mm` grid routability finding for `#48`:** Under `.kicad_pro` `Default` rules (`track_width = 0.25 mm`, `clearance = 0.20 mm`), minimum track-to-track center spacing is **`0.45 mm` > `0.40 mm`**. On a `0.40 mm` grid, enforcing `0.20 mm` clearance forces a 2-cell (`0.80 mm`) pitch for every `Default` net — halving routing density compared to the current hardcoded `0.22 + 0.127 = 0.347 mm` (1-cell pitch). Meanwhile, `Power` (`0.50 + 0.20 = 0.70 mm`) also needs 2 cells (`0.80 mm`) and `PowerInput` (`0.80 + 0.20 = 1.00 mm`) needs 3 cells (`1.20 mm`).
6. **Empirical fixture cleanliness vs synthetic test need:** Across all 9 bundled fixtures, existing pads and reference copper cleanly pass `0.40 mm` edge clearance, keepouts, and `0.25 mm` hole clearance. Conversely, several spec features appear **zero times** in the 9 fixtures (`Edge.Cuts` arcs/non-rectangular outlines/internal cutouts, `F&B.Cu` pads, non-quarter-turn pad rotations, `trapezoid`/`custom` pads, `island_removal_mode 2`, footprint-embedded copper zones, `netclass_patterns`), so dedicated synthetic fixtures will be mandatory for verification.

---

## 1. Primary-Source KiCad 8–10 Specification & DRC Semantics

### 1.1 `.kicad_pro` Schema: `board.design_settings.rules` & `net_settings`

#### Board DRC Constraints (`board.design_settings.rules`)
**Sources:**
- [`pcbnew/board_design_settings.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/board_design_settings.cpp) (lines 152–165, 293–360, 1673–1682)
- [`pcbnew/drc/drc_engine.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/drc/drc_engine.cpp) (lines 241–250, 1224–1247)
- [KiCad Board Setup — Design Rules / Constraints](https://docs.kicad.org/master/en/pcbnew/pcbnew.html#board_setup)

All distance fields under `board.design_settings.rules` are serialized in **millimeters** via `PARAM_SCALED<int>(..., pcbIUScale.MM_PER_IU)`:

| JSON key (`board.design_settings.rules.*`) | C++ member | Allowed range (mm) | Semantic role in DRC |
|---|---|---|---|
| `min_clearance` | `m_MinClearance` | `[0.00, 25.0]` | Hard board-wide floor on `CLEARANCE_CONSTRAINT` (even overrides pad/footprint local `(clearance ...)` when higher; `drc_engine.cpp:1226`). Value `0.0` defers to netclass clearance. |
| `min_track_width` | `m_TrackMinWidth` | `[0.00, 25.0]` | Hard board-wide minimum copper track width. |
| `min_via_diameter` | `m_ViasMinSize` | `[0.00, 25.0]` | Hard board-wide minimum through-via outer pad diameter. |
| `min_via_annular_width` | `m_ViasMinAnnularWidth` | `[0.00, 25.0]` | Hard minimum radial annular ring `(via_diameter - via_drill) / 2`. |
| `min_through_hole_diameter` | `m_MinThroughDrill` | `[0.00, ...]` | Hard minimum through-hole drill diameter. |
| `min_hole_clearance` | `m_HoleClearance` | `[0.00, 100.0]` | Minimum distance from drilled hole wall (NPTH, PTH, via) to copper (`HOLE_CLEARANCE_CONSTRAINT`; hard floor in `drc_engine.cpp:242, 1238`). |
| `min_hole_to_hole` | `m_HoleToHoleMin` | `[0.00, ...]` | Minimum wall-to-wall spacing between adjacent drilled holes. |
| `min_copper_edge_clearance` | `m_CopperEdgeClearance` | `[-0.01, 25.0]` | Minimum distance from copper items to `Edge.Cuts` centerlines (`EDGE_CLEARANCE_CONSTRAINT`; `drc_engine.cpp:247`). |

#### Net Classes, Assignments, Patterns & Null Inheritance (`net_settings`)
**Sources:**
- [`common/project/net_settings.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/common/project/net_settings.cpp) (lines 76–150, 323–375, 604–639, 1033–1295)
- [`include/netclass.h`](https://gitlab.com/kicad/code/kicad/-/blob/master/include/netclass.h) (lines 93–96, 141–168, 282–290)

- **`net_settings.classes`**: JSON array of netclass objects (`name`, `priority`, `clearance`, `track_width`, `via_diameter`, `via_drill`, `microvia_diameter`, `microvia_drill`, `diff_pair_width`, `diff_pair_gap`, `diff_pair_via_gap`, colors, schematic widths). All PCB dimensions are in **mm** and modeled as `std::optional<int>` (`null` in JSON means **unset / inherit**).
- **`net_settings.netclass_assignments`**: JSON object mapping exact net name (`str`) to an **array of netclass names** (`["Power"]`, migrated from single strings in schema 3→4, `net_settings.cpp:621-636`). A net may belong to multiple netclasses simultaneously.
- **`net_settings.netclass_patterns`**: JSON array of `{"pattern": "<wildcard/regex>", "netclass": "<name>"}` entries (`net_settings.cpp:364-375`). Matches are evaluated via `EDA_COMBINED_MATCHER` and **collected into the same `resolvedNetclasses` set** alongside explicit `netclass_assignments` (`net_settings.cpp:1085-1145`).
- **Priority & `null` field inheritance (`NET_SETTINGS::makeEffectiveNetclass`, `net_settings.cpp:1246-1295`):**
  1. `<no net>` (empty net name) is forced to `Default` (`net_settings.cpp:1072`).
  2. All matching netclasses (from `netclass_assignments` + `netclass_patterns`) are sorted by ascending integer `priority` (**smaller integer = higher priority**; ties broken alphabetically by class name via `nc1->GetName().Cmp(nc2->GetName()) < 0`).
  3. `Default` always has `priority = INT_MAX` (`2147483647`, `net_settings.cpp:614`) — the lowest priority fallback. Implicit (unconfigured) netclasses get `INT_MAX - 1`.
  4. `makeEffectiveNetclass` appends `Default` if any field remains unset, then iterates from **lowest priority to highest priority** (`rbegin()` → `rend()`), overwriting each field (`clearance`, `track_width`, `via_diameter`, `via_drill`, etc.) **only if `nc->Has*()` is true (non-`null`)**.
  5. Consequently, a net assigned to `Power` (`priority: 0`, `track_width: 0.5`, `clearance: null`, `via_diameter: null`, `via_drill: null`) resolves to `track_width = 0.5 mm`, while inheriting `clearance = 0.20 mm`, `via_diameter = 0.60 mm`, `via_drill = 0.30 mm` from `Default`.

---

### 1.2 `(zone_connect N)` Precedence & Pad `(clearance ...)` Scope

#### `(zone_connect N)` Enum Values & Precedence
**Sources:**
- [`pcbnew/zones.h`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/zones.h) (lines 42–50)
- [`pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr_parser.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr_parser.cpp) (lines 6812–6815, 7833–7836, 9715, 9799–9807)
- [`pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.cpp) (lines 1652–1656, 2302–2306)
- [`pcbnew/pad.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/pad.cpp) (lines 2150–2167)
- [`pcbnew/drc/drc_engine.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/drc/drc_engine.cpp) (lines 1002–1033, 1255–1271, 2068–2089)
- [`pcbnew/zone_filler.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/zone_filler.cpp) (lines 2421–2495)

The exact C++ enum (`pcbnew/zones.h:42-50`) serialized verbatim as `(zone_connect N)` on footprints and pads is:

| Integer `N` | C++ `ZONE_CONNECTION` | S-expr representation (pad/footprint) | S-expr representation (zone `connect_pads`) | Meaning |
|---:|---|---|---|---|
| `-1` / omitted | `INHERITED` | Omitted (`pcb_io_kicad_sexpr.cpp:1652, 2302`) | N/A | Inherit from parent (`pad` → `footprint` → `zone`) |
| `0` | `NONE` | `(zone_connect 0)` | `(connect_pads no ...)` | No connection (zone clears around pad) |
| `1` | `THERMAL` | `(zone_connect 1)` | `(connect_pads ...)` *(default when keyword omitted)* | Thermal relief spokes for all pads |
| `2` | `FULL` | `(zone_connect 2)` | `(connect_pads yes ...)` | Solid copper fill connection |
| `3` | `THT_THERMAL` | `(zone_connect 3)` | `(connect_pads thru_hole_only ...)` | **Thermal relief for PTH (`thru_hole`) pads only; Solid (`FULL`) for SMD / non-PTH pads** |

> **Important correction:** `3` is `ZONE_CONNECTION::THT_THERMAL`, **not** `Inherit`. `INHERITED` is `-1` and is omitted during serialization.

**Exact resolution order:**
1. **Pad local `(zone_connect N)`** (if present and `!= -1`).
2. **Parent footprint local `(zone_connect N)`** (if present and `!= -1`; `PAD::GetZoneConnectionOverrides`, `pad.cpp:2150-2167`, and `DRC_ENGINE::EvalRules` parent inheritance, `drc_engine.cpp:2068-2089`).
3. **Copper zone `(connect_pads ...)`** (defaults to `THERMAL` when no keyword precedes `(clearance ...)`).
4. **Dynamic `THT_THERMAL` resolution (`DRC_ENGINE::EvalZoneConnection`, `drc_engine.cpp:1011-1030`):** If the resolved mode is `THT_THERMAL`, a pad with `PAD_ATTRIB::PTH` (`thru_hole`) resolves to `THERMAL`; any other pad (SMD) resolves to `FULL` (solid).
5. **Unflashed layer guard (`zone_filler.cpp:2426, 2474`):** If resolved mode is `THERMAL` but `!pad->CanFlashLayer(aLayer)`, KiCad downgrades to `NONE`.

#### Pad & Footprint `(clearance ...)` Scope
**Sources:**
- [`pcbnew/pad.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/pad.cpp) (lines 1931–1949)
- [`pcbnew/drc/drc_engine.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/drc/drc_engine.cpp) (lines 1184–1254)

`PAD::GetClearanceOverrides()` returns the pad's local `(clearance ...)` if set, otherwise falls back to `parentFootprint->GetClearanceOverrides()`. In `DRC_ENGINE::EvalRules()` (`drc_engine.cpp:1185-1254`):
- It applies to **BOTH `CLEARANCE_CONSTRAINT` (ALL copper-to-copper pairs: pads, tracks, arcs, vias, AND copper pours) AND `HOLE_CLEARANCE_CONSTRAINT`**.
- When two items both have local overrides, **`max(overrideA, overrideB)`** wins (`drc_engine.cpp:1218`).
- Local overrides take precedence over netclasses and custom rules, **except** they are still floored by board `min_clearance` (for `CLEARANCE_CONSTRAINT`) or `min_hole_clearance` (for `HOLE_CLEARANCE_CONSTRAINT`).
- **Not pours-only:** Fiducials (`FID1`–`FID3` in 8 of 9 bundled fixtures) carry `(clearance 0.6)` specifically to keep tracks, vias, AND copper pours at least `0.60 mm` away from the optical target.

---

### 1.3 `min_copper_edge_clearance`, `Edge.Cuts`, Keepout Rule Areas, and `min_hole_clearance`

#### `min_copper_edge_clearance` & `Edge.Cuts` Outlines / Cutouts
**Sources:**
- [`pcbnew/drc/drc_provider_edge_clearance.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/drc/drc_provider_edge_clearance.cpp) (lines 234–268, 300–340, 384–392, 497–558)
- [`pcbnew/zone_filler.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/zone_filler.cpp) (lines 1026–1028, 2861–2876)
- [`pcbnew/board.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/board.cpp) (lines 3685–3710)
- [`pcbnew/convert_shape_list_to_polygon.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/convert_shape_list_to_polygon.cpp) (lines 1324–1343, 1388–1524)

- **Items subject to `min_copper_edge_clearance`:** **ALL copper items** — pads (`PCB_PAD_T`), tracks (`PCB_TRACE_T`), copper arcs (`PCB_ARC_T`), vias (`PCB_VIA_T`), and copper zone fills (`PCB_ZONE_T`, excluding rule areas).
- **Explicit pad exemptions (`drc_provider_edge_clearance.cpp:515-524`):** Pads with `PAD_PROP::CASTELLATED` or `PAD_ATTRIB::CONN` (edge-connector fingers) are exempt from `DRCE_EDGE_CLEARANCE` (and tracks/arcs inside castellated pad holes are also exempt, lines 236–244).
- **Measurement geometry (`drc_provider_edge_clearance.cpp:390-391`, `zone_filler.cpp:2861-2865`):** `Edge.Cuts` stroke widths are forced to **0** (`stroke.SetWidth(0)` / `ignoreLineWidths = true`). Edge clearance is always measured from the **centerline** of every `Edge.Cuts` primitive (both outer perimeter and internal cutouts).
- **Copper zones vs `Edge.Cuts`:** `ZONE_FILLER` both clips zone fills to the board polygon outline (`m_boardOutline`) AND subtracts knockouts around every `Edge.Cuts` primitive inflated by `EDGE_CLEARANCE_CONSTRAINT` (`zone_filler.cpp:2861-2875`).
- **Copper outside board (`DRCE_COPPER_OUTSIDE_BOARD`):** `testCopperOutsideBoard` (`drc_provider_edge_clearance.cpp:300-340`) checks all non-zone copper items against the fractured `GetBoardPolygonOutlines` polygon set.
- **Outline & cutout reconstruction (`BuildBoardPolygonOutlines`, `convert_shape_list_to_polygon.cpp:1324-1524`):** Collects all `Edge.Cuts` primitives from both the board (`gr_*`) and footprints (`fp_*`), chains open primitives (`line`, `arc`, `bezier`) into closed contours using `GetOutlinesChainingEpsilon()`, and classifies contours by polygon containment (outer boundary loops vs inner hole/cutout loops via `AddHole` / `BooleanSubtract`).

#### Keepout Rule Areas (`tracks`, `vias`, `copperpour`, `pads`, `footprints`)
**Sources:**
- [`pcbnew/drc/drc_engine.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/drc/drc_engine.cpp) (lines 618–697)
- [`pcbnew/drc/drc_provider_disallow.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/drc/drc_provider_disallow.cpp) (lines 73–100, 278–291)
- [`pcbnew/zone_filler.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/zone_filler.cpp) (lines 514–521)

- Each keepout zone (board-level or footprint-level) creates an implicit `DISALLOW_CONSTRAINT` rule scoped to `zone->GetLayerSet()` with independent flags: `tracks`, `vias`, `pads`, `copperpour` (`GetDoNotAllowZoneFills()`), and `footprints`.
- **Exact boundary collision (`clearance = 0`), NO extra copper clearance inflation:**
  - `DRC_PROVIDER_DISALLOW` tests `zoneOutline->Collide(shape.get(), 0, &dummyActual, &pos)` (`drc_provider_disallow.cpp:281`), where `shape` is the item's **full copper geometry** (track capsule of radius `width / 2`, via circle of radius `via_diameter / 2`, pad copper polygon, or filled zone polygon).
  - A track whose edge sits `0.01 mm` outside a keepout boundary is **valid** in KiCad; a track whose centerline sits `0.05 mm` outside a keepout with `width = 0.25 mm` (`radius = 0.125 mm`) **violates** the keepout because its copper body penetrates by `0.075 mm`.
  - Similarly, `ZONE_FILLER` knocks out keepout polygons with `0` extra clearance (clipped cleanly at the keepout boundary).

#### `min_hole_clearance` (`np_thru_hole` vs plated `thru_hole` and vias)
**Sources:**
- [`pcbnew/drc/drc_provider_copper_clearance.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/drc/drc_provider_copper_clearance.cpp) (lines 237–260, 348–400)
- [`pcbnew/drc/drc_engine.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/drc/drc_engine.cpp) (lines 241–244, 1237–1246, 3447–3455)
- [`pcbnew/zone_filler.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/zone_filler.cpp) (lines 2385–2388)

- **`np_thru_hole` (`PAD_ATTRIB::NPTH`):**
  - Has **no plated copper** (`!pad->FlashLayer(aLayer)`). `DRC_PROVIDER_COPPER_CLEARANCE` explicitly sets `testClearance = testShorting = false` (`drc_provider_copper_clearance.cpp:248-249`) and tests **only `HOLE_CLEARANCE_CONSTRAINT`** (`min_hole_clearance`, floored at `0` for direct intersection) from the **drill hole shape** to all copper items (tracks, vias, pads, zones) on **every copper layer**, regardless of net.
  - `ZONE_FILLER` explicitly includes `npthWithHole` (`pad->GetDrillSize().x > 0`, `zone_filler.cpp:2385-2388`) on every copper layer even if the pad's layer set is `*.Cu` or non-copper, knocking out the pour by `HOLE_CLEARANCE_CONSTRAINT`.
- **Plated `thru_hole` (`PAD_ATTRIB::PTH`) and through-vias:**
  - Tested against **both**:
    1. `CLEARANCE_CONSTRAINT` from the **copper pad/annular ring** to different-net copper on flashed layers, AND
    2. `HOLE_CLEARANCE_CONSTRAINT` (`min_hole_clearance`) from the **drilled hole wall** to different-net copper on **every copper layer** (`drc_provider_copper_clearance.cpp:348-399`) — which matters on un-flashed inner layers or whenever `min_hole_clearance > annular_ring + copper_clearance`.

---

### 1.4 Copper Zone Semantics: `min_thickness`, `island_removal_mode`, and Footprint-Embedded Copper Zones

**Sources:**
- [`pcbnew/zone_settings.h`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/zone_settings.h) (lines 103–108)
- [`pcbnew/zone_filler.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/zone_filler.cpp) (lines 502–512, 702–723, 2021–2054, 3280–3326)
- [`pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr_parser.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr_parser.cpp) (lines 7152–7178)

- **`min_thickness` sliver removal (`ZONE_FILLER::postKnockoutMinWidthPrune`, `zone_filler.cpp:3280-3326`):**
  KiCad implements exact **morphological opening**:
  1. Snapshot `preDeflate = aFillPolys` (temporarily unioning a tiny `epsilon = 0.001 mm` same-net apron so abutting edges don't notch).
  2. `Deflate(min_thickness / 2 - epsilon)` (erodes away any neck or peninsula narrower than `min_thickness`).
  3. Fracture and delete any surviving remnant whose bounding-box `max(width, height) < min_thickness`.
  4. `Inflate(min_thickness / 2 - epsilon)` with round corners, then intersect with `preDeflate` (`BooleanIntersection`) so original outer contours are preserved without expanding into clearances.
  5. Additionally, an isolated-blob check (`zone_filler.cpp:2024`) treats any blob with area `< 3 * min_thickness²` as non-useful.
- **`island_removal_mode` (`zone_settings.h:103-108`, `zone_filler.cpp:703-717`):**
  - `0` (`ISLAND_REMOVAL_MODE::ALWAYS`): Always remove copper fill outlines disconnected from any pad/via/track of the zone's net.
  - `1` (`ISLAND_REMOVAL_MODE::NEVER`): Retain all disconnected copper islands.
  - `2` (`ISLAND_REMOVAL_MODE::AREA`): Remove disconnected outlines strictly smaller than `island_area_min` (`outline.Area(true) < minArea`, where `island_area_min` in `.kicad_pcb` is in **mm²**).
  - *Note:* If every outline on a zone layer is initially isolated (e.g., netless/unconnected pour), KiCad preserves them rather than deleting the entire pour (`zone_filler.cpp:1939-1948`).
- **Footprint-embedded copper zones (`zone_filler.cpp:502-512`, `pcb_io_kicad_sexpr_parser.cpp:7152-7178`):**
  - `forEachBoardAndFootprintZone` iterates both `m_board->Zones()` and every `footprint->Zones()`, so footprint-embedded copper zones participate identically in zone filling, priority ordering, knockouts, and DRC.
  - **Coordinate-frame note:** In KiCad 8, 9, and 10.0 (`version 20260206`, i.e., `< FIRST_FP_AFFINE_TRANSFORM`), footprint-embedded `(zone ...)` polygon vertices are serialized in **board-absolute coordinates** (verified directly in `combined_unit.kicad_pcb` where footprint `F_XS1` at `(189.5, 142.77)` contains keepout vertices at `(191.01, 149.25)`). Post-`FIRST_FP_AFFINE_TRANSFORM` (future KiCad dev format) stores them in footprint-local coordinates.

---

### 1.5 Pad Geometry Specifications

**Sources:**
- [`pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr_parser.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr_parser.cpp) (lines 7489–7522, 7855–7910)
- [`pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.cpp) (lines 2097–2100, 2338–2418)
- [`pcbnew/padstack.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/padstack.cpp) (lines 975–991)
- [`pcbnew/pad.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/pad.cpp) (lines 1065–1082, 1361–1489, 3113–3126)

- **`roundrect_rratio`:**
  - Clamped to `[0.0, 0.5]` (`PAD::SetRoundRectRadiusRatio`, `pad.cpp:1079`).
  - Corner radius = **`min(size.x, size.y) * roundrect_rratio`** (`PADSTACK::RoundRectRadius`, `padstack.cpp:989-990`).
  - `0.0` degenerates to a sharp rectangle (`padstack.cpp:127`); `0.5` produces full semicircular ends along the shorter dimension (stadium/capsule).
- **Pad `(at x y [angle])` semantics (KiCad 8–10):**
  - `(x, y)` is **footprint-relative** (`pad->SetFPRelativePosition(pt)`, `pcb_io_kicad_sexpr_parser.cpp:7492`), transformed into board space via footprint position and `-footprint_angle` in Y-down coordinates.
  - **`angle` is BOARD-FRAME ABSOLUTE** (`pad->SetOrientation(EDA_ANGLE(parseDouble(), DEGREES_T))`, lines 7495–7506):
    > *"The pad angle in the file is a board frame absolute value. If it is missing, the pad is axis aligned regardless of the parent footprint orientation, matching the pre affine transform behavior."*
  - Verified empirically on our KiCad 10 fixtures: e.g., `F_SW3` (`SW_PUSH-12mm`) has footprint `(at ... 90)` and pad `"1"` has `(at ... 90)` with `(size 3.2 1.9)`; `R41` (`R_0603`) has footprint `(at ... 90)` and pads `(at ... 90)` with `(size 0.8 0.95)`; `U2` (`SOIC-14`) has footprint `(at ... 90)` and pads `(at ... 90)` with `(size 1.95 0.6)`. Therefore `pcbviz` MUST rotate pad shapes by **`prot` directly** (never `frot + prot`), and if `angle` is absent, pad rotation is **`0°`**!
- **`trapezoid` pads:**
  - Defined by `(size W H)` and `(rect_delta dx dy)` (`pcb_io_kicad_sexpr_parser.cpp:7514-7522`).
  - Exact 4-corner polygon before rotating by pad orientation (`pad.cpp:1405-1416`, with `half_size = (W/2, H/2)` and `trap_delta = (dx/2, dy/2)`):
    - `(-half_size.x - trap_delta.y,  half_size.y + trap_delta.x)`
    - `( half_size.x + trap_delta.y,  half_size.y - trap_delta.x)`
    - `( half_size.x - trap_delta.y, -half_size.y + trap_delta.x)`
    - `(-half_size.x + trap_delta.y, -half_size.y - trap_delta.x)`
- **`custom` pads:**
  - Composed of an **anchor pad** (`(options (clearance outline|convexhull) (anchor rect|circle))`) of size `(size W H)` unioned with a `(primitives ...)` list of local shapes (`gr_line`, `gr_arc`, `gr_circle`, `gr_rect`, `gr_poly`, `gr_curve`) stored in pad-local coordinates (`pcb_io_kicad_sexpr.cpp:2338-2418`).
  - Transformed into board space by rotating each primitive by pad `GetOrientation()` and translating by pad center (`pad.cpp:1478-1489`).

---

## 2. Blood `0.0.26` Stdlib JSON Verification

**Verified directly via `blood --version`, `blood map --sig 'std.json.*'`, and `blood show --docs std.json.Cursor std.json.decode`:**

- **Toolchain:** `blood 0.0.26 (#26b18274, store vintage #33f2e756)`.
- **Result:** **Blood `0.0.26` stdlib ships a complete, RFC 8259-compliant `std.json` module usable directly from `pcbviz.core` (`caps: []`) on both native desktop and `wasm32-unknown-unknown`. No custom JSON parser is needed.**
- **Zero-capability APIs available in `std.json` (no `needs { ... }` clause):**
  1. **`std.json.Cursor`** (`std/json/cursor.blood`): Zero-allocation, zero-copy streaming navigator over `[u8]` (`Cursor.new`, `.field(key)`, `.opt_field(key)`, `.get_field(key)`, `.opt_f64(key)`, `.f64_or(key, fb)`, `.opt_i64(key)`, `.opt_str(key)`, `.next_field()`, `.next_elem()`, `.kind()`, `.as_f64()`, `.as_i64()`, `.as_str()`, `.as_null()`). Strictly validates RFC 8259 and nesting depth (`std.json.MAX_DEPTH`). Ideal for parsing `.kicad_pro` inside `@budget`-constrained `pcbviz.core` because it skips unknown keys (`pcbnew`, `schematic`, `teardrop_parameters`, etc.) with zero intermediate DOM allocations.
  2. **`std.json.Doc` / `std.json.DocNode`** (`std/json/doc.blood`): Flat tape-based DOM (`Doc.parse(text)`, `.root()`, `.get(key)`, `.fields()`, `.elems()`, `.as_f64()`, `.is_null()`).
  3. **`std.json.Value`** (`std/json/dom.blood`, `std/json/value.blood`): Owned DOM (`Value.parse(text)`).
  4. **`std.json.decode<T: std.Json>(text: str) -> T fails { std.json.Bad }`** + `@derive(std.Json)`.
- **Only capability-gated function in `std.json`:** `std.json.decode_secure_map` (`needs { std.sys.Random }`) — not needed for `.kicad_pro`.

---

## 3. Empirical Audit of All 9 Bundled Fixtures

All 9 `.kicad_pcb` + `.kicad_pro` pairs under `fixtures/kicad/` are KiCad `10.0` (`version 20260206`).

### 3.1 Board Outline (`Edge.Cuts`) & Copper-to-Edge Distances

| Fixture | Layers | Size (mm) | `Edge.Cuts` Prims | Loops / Cutouts / Open | Min Pad→Edge (mm) | Min Ref Seg→Edge (mm) | Min Ref Via→Edge (mm) | Items `< 0.40 mm` |
|---|---:|---|---|---|---:|---:|---:|---:|
| `combined_unit` | 4 (`F,In1,In2,B`) | 270.0 × 108.0 | `gr_rect: 1` | 1 rect / 0 / 0 | 1.525 (`K_C6.1`) | 0.625 | 0.950 | 0 |
| `drum_sequencer` | 2 (`F,B`) | 170.38 × 108.0 | `gr_rect: 1` | 1 rect / 0 / 0 | 1.350 (`R2.1`) | 0.625 | 1.200 | 0 |
| `drum_sequencer_riser` | 2 (`F,B`) | 97.8 × 27.6 | `gr_rect: 1` | 1 rect / 0 / 0 | 2.700 (`J_MX.1`) | 1.875 | 1.700 | 0 |
| `envelope_follower` | 2 (`F,B`) | 30.0 × 108.0 | `gr_rect: 1` | 1 rect / 0 / 0 | 1.250 (`TP3.1`) | 0.625 | 0.950 | 0 |
| `fm_drum` | 2 (`F,B`) | 78.9 × 108.0 | `gr_rect: 1` | 1 rect / 0 / 0 | 1.300 (`TP_TRIG.1`) | 1.125 | 1.700 | 0 |
| `hi_hat` | 2 (`F,B`) | 38.3 × 108.0 | `gr_rect: 1` | 1 rect / 0 / 0 | **0.600** (`SW1.1`) | 0.625 | 0.950 | 0 |
| `kick_drum` | 2 (`F,B`) | 48.5 × 108.0 | `gr_rect: 1` | 1 rect / 0 / 0 | 0.900 (`VD1.1`) | 0.850 | 0.950 | 0 |
| `output_mixer_2` | 2 (`F,B`) | 58.6 × 108.0 | `gr_rect: 1` | 1 rect / 0 / 0 | 1.300 (`FID1`) | 1.850 | 1.700 | 0 |
| `snare_drum` | 2 (`F,B`) | 48.5 × 108.0 | `gr_rect: 1` | 1 rect / 0 / 0 | 0.900 (`VD1.1`) | 0.850 | 0.950 | 0 |

- **Key takeaways:** All 9 fixtures have single axis-aligned `gr_rect` outlines with **0 `gr_arc`**, **0 `gr_line`**, **0 `gr_poly`**, **0 `gr_circle`**, and **0 internal cutouts**. Every single existing pad, reference track, and reference via sits ≥ `0.60 mm` from `Edge.Cuts` — strictly satisfying `min_copper_edge_clearance = 0.40 mm` with at least `0.20 mm` margin.

### 3.2 Keepout Rule Areas

| Fixture | Total Keepouts | Board-level (5×5 mm) | Footprint-level (3.5mm jacks) | Layers | Flags (`tracks`/`vias`/`copperpour`/`pads`/`fp`) | Min Pad→KO (mm) | Min Ref Seg→KO (mm) | Min Ref Via→KO (mm) |
|---|---:|---:|---:|---|---|---:|---:|---:|
| `combined_unit` | 30 | 1 (`F.Cu`) | 29 (`F.Cu`) | `F.Cu` | all disallow `t,v,p,cp`; fp also disallows `fp` | 0.815 | **0.240** | **0.350** |
| `drum_sequencer` | 17 | 1 (`F.Cu`) | 16 (`F.Cu`) | `F.Cu` | same | 0.815 | 0.270 | 0.428 |
| `drum_sequencer_riser` | 1 | 1 (`B.Cu`) | 0 | `B.Cu` | board: `t,v,p,cp` disallowed, `fp` allowed | 4.051 | *(none on B.Cu near KO)* | *(none)* |
| `envelope_follower` | 4 | 0 | 4 (`F.Cu`) | `F.Cu` | fp: `t,v,p,cp,fp` disallowed | 0.815 | 0.348 | 0.350 |
| `fm_drum` | 6 | 1 (`F.Cu`) | 5 (`F.Cu`) | `F.Cu` | same | 0.815 | 0.391 | 0.728 |
| `hi_hat` | 6 | 1 (`F.Cu`) | 5 (`F.Cu`) | `F.Cu` | same | 0.815 | 0.274 | 0.392 |
| `kick_drum` | 5 | 1 (`F.Cu`) | 4 (`F.Cu`) | `F.Cu` | same | 0.815 | 0.625 | 0.647 |
| `output_mixer_2` | 11 | 1 (`F.Cu`) | 10 (`F.Cu`) | `F.Cu` | same | 0.815 | 1.070 | 1.008 |
| `snare_drum` | 6 | 1 (`F.Cu`) | 5 (`F.Cu`) | `F.Cu` | same | 0.815 | 0.317 | 0.554 |

- **Key takeaways:**
  - **86 keepouts total** (78 footprint-embedded circular polygons in `Jack_3.5mm_QingPu_WQP-PJ398SM_Vertical_CircularHoles` and `WQP-PJ366ST_Vertical` on `F.Cu`, plus 8 board-level `5×5 mm` square keepouts — 7 on `F.Cu`, 1 on `B.Cu`).
  - **100% of keepouts set `(vias not_allowed)`, `(tracks not_allowed)`, `(pads not_allowed)`, and `(copperpour not_allowed)`**.
  - Notice `Min Ref Seg→KO = 0.240 mm` and `Min Ref Via→KO = 0.350 mm` (measured from copper outer edge to keepout polygon): **zero existing pads, reference tracks, or reference vias intersect any keepout**.

### 3.3 `.kicad_pro` Design Rules, Net Classes & `0.40 mm` Grid Routability

All 9 `.kicad_pro` files share identical board-level DRC constraints:
- `min_copper_edge_clearance: 0.4 mm`
- `min_hole_clearance: 0.25 mm`
- `min_hole_to_hole: 0.25 mm`
- `min_via_diameter: 0.45 mm`
- `min_via_annular_width: 0.1 mm`
- `min_track_width: 0.127 mm`
- `min_clearance: 0.0 mm` (defers to netclass clearance)
- `netclass_patterns: []` (empty across all 9 fixtures)

All 9 share the same `Default` class (`priority: 2147483647`, `clearance: 0.20 mm`, `track_width: 0.25 mm`, `via_diameter: 0.60 mm`, `via_drill: 0.30 mm`), while `Power` (`priority: 0`) and `PowerInput` (`priority: 1`) set **only `track_width`** (all other numeric fields are `null`, inheriting from `Default`):

| Fixture | `Power` width / nets | `PowerInput` width / nets | Tightest Pad-to-Pad Gap: `Default` (mm) | Tightest Gap: `Power` (mm) | Tightest Gap: `PowerInput` (mm) | Reference Track Widths Used (mm) |
|---|---|---|---:|---:|---:|---|
| `combined_unit` | 0.50 mm / 12 | 0.80 mm / 4 | **0.220** (`S_VT2_THT` TO-92) | **0.400** (`C_PWR_F_P`) | **0.650** (`C_ENT_P`) | 0.25 (5277), 0.50 (829), 0.80 (207) |
| `drum_sequencer` | 0.50 mm / 2 | 0.80 mm / 4 | 0.400 (`C4`) | 0.400 (`C4`) | 0.840 (`J_PWR`) | 0.25 (2794), 0.50 (400), 0.80 (24) |
| `drum_sequencer_riser` | 0.50 mm / 1 | *(absent)* | 0.740 (`SW13`) | 0.840 (`J_MX`) | — | 0.25 (79), 0.50 (21) |
| `envelope_follower` | **0.30 mm** / 3 | **0.40 mm** / 4 | 0.500 (`RV3`↔`D5`) | 0.650 (`C5`) | 0.830 (`D2`↔`D4`) | 0.25 (562), 0.30 (120), 0.40 (21) |
| `fm_drum` | 0.50 mm / 2 | 0.80 mm / 4 | 0.400 (`D_TRIG`↔`VT15`) | 0.400 (`C4`) | 0.771 (`VD7`↔`R2.MP`) | 0.25 (1383), 0.50 (167), 0.80 (24) |
| `hi_hat` | 0.50 mm / 2 | 0.80 mm / 4 | 0.400 (`C13`) | 0.400 (`C13`) | 0.840 (`J_PWR`) | 0.25 (1348), 0.35 (1), 0.50 (228), 0.80 (64) |
| `kick_drum` | 0.50 mm / 2 | 0.80 mm / 4 | 0.400 (`C2`) | 0.400 (`C2`) | 0.840 (`J_PWR`) | 0.25 (701), 0.50 (115), 0.80 (29) |
| `output_mixer_2` | 0.50 mm / 4 | 0.80 mm / 4 | 0.400 (`R3`↔`U1`) | 0.400 (`C1B`) | 0.840 (`J_PWR`) | 0.25 (682), 0.50 (186), 0.80 (30) |
| `snare_drum` | 0.50 mm / 2 | 0.80 mm / 4 | **0.220** (`VT2_THT` TO-92) | 0.400 (`C7`) | 0.840 (`J_PWR`) | 0.25 (900), 0.50 (158), 0.80 (29) |

#### Critical `0.40 mm` Grid Pitch Routability Assessment
Comparing current hardcoded constants (`TRACE_WIDTH_MM = 0.22`, `VIA_RADIUS_MM = 0.28`, `MIN_CLEARANCE_MM = 0.127`) against `.kicad_pro` rules on `init_router_with_max_cells`'s `0.40 mm` grid (`MAX_GRID_CELLS = 1_000_000`):

| Track / Via Class | Width / Dia (mm) | Clearance (mm) | Center-to-Center vs Self (mm) | Cells Needed at `0.40 mm` Pitch | Effective Pitch at `0.40 mm` (mm) | Center-to-Center vs `Default` Track (mm) |
|---|---:|---:|---:|---:|---:|---:|
| Current hardcoded track | 0.22 | 0.127 | **0.347** | **1 cell** | 0.40 | 0.347 (1 cell) |
| `.kicad_pro` `Default` track | 0.25 | 0.200 | **0.450** | **2 cells** | **0.80** | 0.450 (2 cells) |
| `.kicad_pro` `Power` (`envelope_follower`) | 0.30 | 0.200 | 0.500 | 2 cells | 0.80 | 0.475 (2 cells) |
| `.kicad_pro` `Power` (other 8 boards) | 0.50 | 0.200 | 0.700 | 2 cells | 0.80 | 0.575 (2 cells) |
| `.kicad_pro` `PowerInput` (`envelope_follower`) | 0.40 | 0.200 | 0.600 | 2 cells | 0.80 | 0.525 (2 cells) |
| `.kicad_pro` `PowerInput` (other 8 boards) | 0.80 | 0.200 | **1.000** | **3 cells** | **1.20** | 0.725 (2 cells) |
| Current hardcoded via | 0.56 | 0.127 | 0.687 | 2 cells | 0.80 | 0.517 (2 cells) |
| `.kicad_pro` `Default` via | 0.60 | 0.200 | 0.800 | 2 cells | 0.80 | 0.625 (2 cells) |
| `.kicad_pro` `Default` via vs `PowerInput` | 0.60 / 0.80 | 0.200 | — | — | — | **0.900** (3 cells) |

- **Crucial insight:**
  - All 9 fixtures' tightest pad-to-pad gaps (`0.22 mm` on TO-92 `1.27 mm` pitch, `0.40 mm` on radial caps, `0.65–0.84 mm` on `PowerInput`) **exceed** the `0.20 mm` netclass clearance — so there are **zero inherent pad-to-pad DRC violations**.
  - However, on a `0.40 mm` grid, `0.25 + 0.20 = 0.45 mm` exceeds `0.40 mm` by **`0.05 mm`**, meaning two parallel `Default` tracks **cannot** occupy adjacent `0.40 mm` cells! Leaving grid pitch at `0.40 mm` with a 2-cell neighbor halo cuts `Default` routing channel density in half (to `0.80 mm`) and blocks fanout between `1.27 mm`-pitch SOIC-14 / TO-92 pads.
  - Conversely, raising grid pitch slightly to **`0.45 mm`** (or `0.46 mm` for `1e-3` margin) restores 1-cell `Default` track packing (`combined_unit` drops from `729k` to `576k` cells, well under `1M`), **OR** dropping grid pitch to `0.225–0.25 mm` allows 2-cell `Default` packing (`0.45–0.50 mm` actual spacing) at ~2.5× cell count (`combined_unit` ~`1.87M` cells at `0.25 mm`). Ticket `#48` must explicitly choose how grid pitch and per-net-class track width / halo interact to preserve 0-conflict routing across all 9 fixtures.

### 3.4 NPTH, Overrides, Pad Geometry, Copper Arcs & Copper Zones Inventory

| Fixture | NPTH Count (drills mm) | Min NPTH→Pad / →Track (mm) | Pad `zone_connect` | Pad `clearance` | `F&B.Cu` / Non-QT / Trap / Custom | `roundrect_rratio` Range | Copper Arcs (max 2-chord sagitta) | Copper Zones (`min_thickness`, `irm`, `connect_pads`) |
|---|---:|---|---:|---:|---|---|---|---:|
| `combined_unit` | 2 (`3.2×2`) | 1.809 / 0.525 | 8 (`=2`, GND) | 3 (`0.6`, FID1–3) | 0 / 0 / 0 / 0 | `0.1389`–`0.25` (6 vals) | 3,315 (`0.1005 mm`) | 4 (`F,B:0.25`, `In1,In2:0.20`; all `irm=0`; `In2=yes`) |
| `drum_sequencer` | 4 (`3.2×4`) | 2.359 / 1.475 | 5 (`=2`, GND) | 3 (`0.6`, FID1–3) | 0 / 0 / 0 / 0 | `0.1471`–`0.25` (5 vals) | 1,518 (`0.0812 mm`) | 2 (`0.20`; `irm=0`; thermal) + 1,075 teardrops |
| `drum_sequencer_riser` | **19** (`1.7×10, 4.0×5, 3.2×4`) | **0.890** / 0.575 | 2 (`=2`, GND) | 0 | 0 / 0 / 0 / 0 | *(none)* | 53 (`0.0270 mm`) | 2 (`0.20`; `irm=0`; thermal) |
| `envelope_follower` | 0 | — | 0 | 3 (`0.6`, FID1–3) | 0 / 0 / 0 / 0 | `0.1471`–`0.25` (5 vals) | 0 | 2 (`0.20`; `irm=0`; thermal) |
| `fm_drum` | 0 | — | 2 (`=2`, GND) | 3 (`0.6`, FID1–3) | 0 / 0 / 0 / 0 | `0.1471`–`0.25` (5 vals) | 711 (`0.1005 mm`) | 2 (`0.20`; `irm=0`; thermal) |
| `hi_hat` | 0 | — | 2 (`=2`, GND) | 3 (`0.6`, FID1–3) | 0 / 0 / 0 / 0 | `0.1471`–`0.25` (5 vals) | 899 (`0.0761 mm`) | 2 (`0.20`; `irm=0`; thermal) |
| `kick_drum` | 0 | — | 2 (`=2`, GND) | 3 (`0.6`, FID1–3) | 0 / 0 / 0 / 0 | `0.1471`–`0.25` (4 vals) | 382 (`0.0556 mm`) | 2 (`0.20`; `irm=0`; thermal) |
| `output_mixer_2` | 0 | — | 0 | 3 (`0.6`, FID1–3) | 0 / 0 / 0 / 0 | `0.1471`–`0.25` (4 vals) | 437 (`0.0786 mm`) | 2 (`0.20`; `irm=0`; thermal) |
| `snare_drum` | 0 | — | 2 (`=2`, GND) | 3 (`0.6`, FID1–3) | 0 / 0 / 0 / 0 | `0.1471`–`0.25` (5 vals) | 512 (`0.0787 mm`) | 2 (`0.20`; `irm=0`; thermal) |
| **Total (9 fixtures)** | **25** | min **0.890** / **0.525** | **23** (0 fp) | **24** (0 fp) | **0 / 0 / 0 / 0** | 7 distinct (`0.1389`–`0.25`) | **7,827** (`r=0.154–1.0 mm`, `40.7°–137.3°`) | **20 board zones** (0 fp copper zones) |

- **Additional copper-arc sagitta data (for `#51`):**
  - All 7,827 copper `(arc ...)` elements are rounded 45°/90°/135° trace bends with radii `0.154 mm`–`1.000 mm` and sweeps `40.7°`–`137.3°`.
  - Collapsing to 2 chords (`start → mid → end`) produces up to **`0.1005 mm` sagitta error** (`r = 1.0 mm, sweep = 137.3°`) — nearly half a `0.25 mm` track width!
  - Using an error-bounded chord tessellator with sagitta tolerance `ε = 0.01 mm` (`N = ceil(sweep / (2 * acos(1 - ε / r)))`, clamped `>= 2`):
    - For `r = 0.5 mm, sweep = 90°`: `N = 4` chords (max sagitta `0.0096 mm`).
    - For `r = 1.0 mm, sweep = 90°`: `N = 6` chords (max sagitta `0.0085 mm`).
    - For `r = 1.0 mm, sweep = 137.3°`: `N = 9` chords (max sagitta `0.0088 mm`).
    - Average across the 7,827 arcs would be ~4–6 chords/arc (~35k–45k `RefSeg`s total across all 9 boards, ~15k–20k in `combined_unit`), vs ~63k–125k if fixed at 8–16 chords unconditionally.

---

## 4. Concrete Implications for Downstream Decision Tickets

### Ticket `#48` — `.kicad_pro` Design Rules, Net-Class Model & Desktop/WASM Loading
1. **Zero custom JSON parser needed:** Use Blood `0.0.26` `std.json.Cursor` directly in `pcbviz.core` (`caps: []`) to parse `board.design_settings.rules` and `net_settings` (`classes`, `netclass_assignments`, `netclass_patterns`) with zero heap overhead on skipped sections.
2. **Exact inheritance model:** Store `BoardDesignRules` (hard floors: `min_clearance`, `min_track_width`, `min_via_diameter`, `min_via_annular_width`, `min_hole_clearance`, `min_copper_edge_clearance`) plus resolved per-net `NetClassRules` using ascending integer `priority` (`Default = 2147483647`), `null` field inheritance from lower-priority classes / `Default`, and `netclass_assignments` + `netclass_patterns` union.
3. **Must resolve the `0.40 mm` grid pitch clash:** `Default` `0.25 + 0.20 = 0.45 mm > 0.40 mm` breaks 1-cell track packing on the current `0.40 mm` grid. Ticket `#48` should decide among: (a) adaptive grid pitch (e.g., `max(0.45, default_w + default_cl)` for 1-cell `Default` packing + multi-cell halos for `Power`/`PowerInput`), (b) finer pitch (`0.225–0.25 mm`) with raised `MAX_GRID_CELLS`, or (c) decoupling DRC audit rules from grid cell pitch with per-net clearance halos.

### Ticket `#49` — `Edge.Cuts` Outline/Cutout Reconstruction, Edge Clearance & Keepout Zones
1. **All 9 fixtures are safe for strict `0.40 mm` edge clearance:** Minimum pad-to-edge is `0.60 mm` (`hi_hat` `SW1.1`), so enforcing `min_copper_edge_clearance` on routed tracks, vias, pours, AND fixed pads (exempting `castellated` and `edge_connect` / `CONN` pads per KiCad) produces **0 false positives** on all 9 fixtures.
2. **Measure `Edge.Cuts` from centerline (`stroke width = 0`):** Matches `drc_provider_edge_clearance.cpp:390-391` and `zone_filler.cpp:2861-2865`. Collect both board-level (`gr_*`) and footprint-level (`fp_*`) `Edge.Cuts` primitives, chain with endpoint tolerance (KiCad's `GetOutlinesChainingEpsilon`), and separate outer loop(s) from internal cutout loops by polygon containment.
3. **Keepout inflation = copper radius ONLY (`clearance = 0`), NOT copper radius + netclass clearance:** Matches `drc_provider_disallow.cpp:281` (`Collide(shape, 0)`). Rasterize keepout blocking inflated by `track_width / 2` for `blocks_tracks`, `via_diameter / 2` for `blocks_vias`, and `0` (exact boundary) for `blocks_pour`. Checking all 9 fixtures confirms existing pads (`≥ 0.815 mm`) and reference copper (`≥ 0.240 mm`) easily pass.
4. **Synthetic fixtures required:** None of the 9 bundled fixtures have non-rectangular outlines, `Edge.Cuts` arcs, internal cutouts, or `tracks=allowed + vias=not_allowed` keepouts.

### Ticket `#50` — NPTH Holes, Pad/Footprint Overrides & Non-Trivial Pad Geometry
1. **NPTH (`np_thru_hole`) modeling:** Separate `is_npth: bool` (or distinct `PadKind` enum: `Smd | ThruHole | Npth`) from plated `ThruHole`. Render NPTH as an unplated drill cutout (no copper ring), exempt it from copper-to-copper shorting/net connectivity, and enforce `min_hole_clearance` (`0.25 mm`) from the drill wall on **all copper layers** (matching all 25 NPTH holes in the fixtures, whose tightest existing gap is `0.890 mm` to pads and `0.525 mm` to tracks). Also decide whether plated `thru_hole` pads and vias check `min_hole_clearance` against their drill holes on all layers (per KiCad `drc_provider_copper_clearance.cpp:348-399`).
2. **Fix `(zone_connect N)` mapping:** Implement `-1/omitted = Inherit`, `0 = None`, `1 = Thermal`, `2 = Solid`, **`3 = ThruHoleOnly` (`THT_THERMAL`)**, with precedence `pad > footprint > zone`, and resolve `ThruHoleOnly` per pad (`PTH → Thermal`, `SMD → Solid`). This immediately activates all 23 `(zone_connect 2)` overrides across 7 bundled fixtures.
3. **Apply pad/footprint `(clearance ...)` to ALL copper clearances (not pours only):** Matches `drc_engine.cpp:1185-1254` and protects all 24 `FID1`–`FID3` fiducials (`(clearance 0.6)`) in 8 of 9 fixtures from routed tracks, vias, AND pours.
4. **Pad `(at x y angle)` is board-absolute:** Store `rot_deg = prot` (default `0.0` if omitted) directly — do **not** add `frot`. Store `roundrect_rratio` clamped to `[0.0, 0.5]` (`r = min(w, h) * rratio`), fixing all 7 distinct ratios (`0.1389`–`0.25`) present in the fixtures. Synthetic fixtures are needed for arbitrary-angle (`45°`), `trapezoid` (`rect_delta`), and `custom` (`primitives`) pads (0 instances in the 9 bundled fixtures).

### Ticket `#51` — Copper Zone Fidelity & Arc Tessellation Budget
1. **Error-bounded arc tessellation over fixed segment counts:** Across 7,827 copper arcs (`r = 0.154–1.000 mm`, `sweep = 40.7°–137.3°`), a sagitta-bounded chord tessellator (`ε = 0.01–0.02 mm`) eliminates the `0.1005 mm` 2-chord kink while keeping `combined_unit`'s `RefSeg` and WASM triangle counts modest (~4–6 segments/arc vs 16 fixed). Reuse the exact same tessellator for `Edge.Cuts` `gr_arc` so arc extrema are included in `Board.bounds` and outline polygons.
2. **`min_thickness` morphological opening on the pour grid:** KiCad's `postKnockoutMinWidthPrune` is a morphological opening with structuring radius `min_thickness / 2` (`0.10–0.125 mm` across the 20 fixture zones) followed by small-remnant removal and intersection with the pre-eroded fill. Because `pour.blood` already operates on a uniform 2D grid, Ticket `#51` must align pour grid resolution (`≤ 0.10 mm` or radius-aware morphological open) with `@budget` limits so `0.20 mm` / `0.25 mm` `min_thickness` doesn't erase valid pours on a coarse grid.
3. **`island_removal_mode 2` & footprint-embedded copper zones:** Mode `2` simply compares each disconnected pour component's area (`cell_count * cell_area_mm2`) against `island_area_min`. Footprint-embedded copper zones are already in **board-absolute coordinates** in KiCad 8–10.0 (`version 20260206`), so parsing them via `parse_copper_zone` inside the `footprint` loop integrates directly with board-level zone priority and filling (synthetic fixtures required since the 9 bundled boards have 0 `island_removal_mode 2` and 0 footprint-embedded copper zones).
