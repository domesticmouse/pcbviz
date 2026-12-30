# KiCad Codebase Review: `pcbviz`

- **Perspective:** `/kicad` (KiCad 5–10 file-format semantics, PCB electrical/layout rules, copper pour behavior, DRC/LVS fidelity, and consistency with the 9 bundled KiCad 10 fixtures)
- **Scope:** `core/src/kicad.blood`, `core/src/sexpr.blood`, `core/src/pour.blood`, `core/src/router.blood`, `core/src/audit.blood`, `core/src/app.blood`, and `fixtures/kicad/*.{kicad_pcb,kicad_pro}`

---

## High Priority — KiCad Semantic Bugs

### 1. Inverted `connect_pads thru_hole_only` thermal-relief logic

- **Location:** [`core/src/pour.blood`](../core/src/pour.blood#L493-L500)
- **Issue:** In KiCad (`ZONE_CONNECTION::THT_THERMAL`, serialized as `(connect_pads thru_hole_only ...)`), `thru_hole_only` means **thermal reliefs for through-hole (PTH) pads and solid connections for SMD pads**. `pour.blood` implements the exact opposite:
  ```blood
  .ThruHoleOnly => if p.is_thru { ZonePadConnect.Solid } else { ZonePadConnect.Thermal }
  ```
- **Suggested fix:** Swap the branches (`if p.is_thru { ZonePadConnect.Thermal } else { ZonePadConnect.Solid }`) and update the corresponding pour test.

### 2. Boards with >4 copper layers silently drop/teleport `B.Cu` pads

- **Location:** [`core/src/router.blood`](../core/src/router.blood#L464-L465), [`core/src/router.blood`](../core/src/router.blood#L305-L309)
- **Issue:** `init_router_with_max_cells` clamps `if layers > 4 { layers = 4 }`. On a standard 6-layer KiCad board (`F.Cu, In1.Cu, In2.Cu, In3.Cu, In4.Cu, B.Cu`), `B.Cu` sits at bit index `5`. Masking with `all_mask = 0b1111` zeroes out `B.Cu` SMD pads in `pour.blood` and `audit.blood`, while `build_ratsnest` falls back to `pmask = 1` — silently teleporting bottom-side SMD pads onto `F.Cu` and dropping them from physical DRC/LVS.
- **Suggested fix:** Either support arbitrary copper layer counts up to 31 (matching the `u32` layer mask already used in `kicad.blood`), or reject `> 4`-layer boards cleanly at load time instead of silently corrupting `B.Cu`.

### 3. Keepout zones ignore `(vias not_allowed)` and lack copper clearance inflation

- **Location:** [`core/src/kicad.blood`](../core/src/kicad.blood#L1058-L1107), [`core/src/router.blood`](../core/src/router.blood#L564-L588), [`core/src/audit.blood`](../core/src/audit.blood#L714-L990)
- **Issues:**
  - `parse_keepout_zone` only inspects `(tracks ...)` and `(copperpour ...)`, ignoring `(vias not_allowed)` (present in all 9 bundled fixtures). A KiCad rule area that permits tracks (`(tracks allowed)`) while forbidding vias (`(vias not_allowed)`) is dropped completely, allowing the router to place vias inside it.
  - Keepout rasterization only tests `point_in_polygon(ko.pts, wx, wy)` at grid cell centers with zero margin. A track routed `0.20 mm` outside a keepout boundary protrudes `TRACE_RADIUS_MM` (`0.11 mm`) — and a via protrudes `VIA_RADIUS_MM` (`0.28 mm`) — into the keepout. `audit_physical_drc` does not check keepout clearance either.
- **Suggested fix:** Add `blocks_vias: bool` to `Keepout` (honored in via-transition checks), inflate keepout rasterization by track/via radius + clearance, and add keepout checks to `audit_physical_drc`.

### 4. Per-pad and per-footprint `(zone_connect N)` overrides are ignored

- **Location:** [`core/src/kicad.blood`](../core/src/kicad.blood#L1600-L1675), [`core/src/pour.blood`](../core/src/pour.blood#L490-L518)
- **Issue:** 7 of the 9 bundled fixtures (`combined_unit`, `drum_sequencer`, `drum_sequencer_riser`, `fm_drum`, `hi_hat`, `kick_drum`, `snare_drum`) set explicit `(zone_connect 2)` (solid connect) on footprints/pads. `kicad.blood` ignores both pad-level and footprint-level `(zone_connect ...)` (and pad-level `(clearance ...)`), so pads explicitly marked solid/none inherit the zone default instead.
- **Suggested fix:** Parse optional `zone_connect` (`0=None, 1=Thermal, 2=Solid, 3=Inherit`) on footprints and pads, letting pad override footprint override zone.

### 5. `Edge.Cuts` outer outline containment, non-circular cutouts, and edge clearance are unenforced

- **Location:** [`core/src/router.blood`](../core/src/router.blood#L590-L618), [`core/src/pour.blood`](../core/src/pour.blood#L367-L403), [`core/src/audit.blood`](../core/src/audit.blood#L714-L990)
- **Issues:**
  - The router and pour engine treat the board's AABB (`bounds`) as routable space and only carve circular `Edge.Cuts` cutouts. On non-rectangular boards (circular, L-shaped, notched), tracks, vias, and pours can be placed **outside the board outline** inside the AABB corners.
  - Non-circular internal cutouts on `Edge.Cuts` (milled slots, rectangular openings) are never blocked.
  - Copper-to-edge clearance (`min_copper_edge_clearance`, set to `0.4 mm` in all 9 `.kicad_pro` files) is neither enforced during routing/pouring nor audited in `audit_physical_drc`.
- **Suggested fix:** Reconstruct closed `Edge.Cuts` loops (outer outline + internal cutouts), mask cells outside the board outline or within `edge_clearance` of any `Edge.Cuts` primitive, and check copper-to-edge clearance in `audit_physical_drc`.

---

## Medium Priority — Design Rules, Geometry & Format Fidelity

### 6. Bundled `.kicad_pro` design rules and net classes are unused

- **Location:** [`core/src/audit.blood`](../core/src/audit.blood#L4-L7), [`fixtures/kicad/README.md`](../fixtures/kicad/README.md)
- **Issue:** Every bundled fixture ships with a sibling `.kicad_pro` specifying real DRC constraints (`min_copper_edge_clearance: 0.4 mm`, `min_hole_clearance: 0.25 mm`, `min_via_diameter: 0.45 mm`, `min_via_annular_width: 0.1 mm`) and net classes (`Default`: `0.2 mm` clearance / `0.25 mm` track / `0.6 mm` via / `0.3 mm` drill; `Power`: `0.5 mm` track; `PowerInput`: `0.8 mm` track). `pcbviz` ignores `.kicad_pro` and hardcodes a single global `TRACE_WIDTH_MM = 0.22`, `VIA_RADIUS_MM = 0.28` (`0.56 mm` dia), `MIN_CLEARANCE_MM = 0.127` (5 mil) — below the fixtures' own `Default` clearance and power-rail widths.

### 7. `Edge.Cuts` `gr_arc` and copper `(arc ...)` tracks are collapsed to 2 chords

- **Location:** [`core/src/kicad.blood`](../core/src/kicad.blood#L1487-L1495), [`core/src/kicad.blood`](../core/src/kicad.blood#L1877-L1893)
- **Issue:** Both `Edge.Cuts` `gr_arc` and copper `(arc ...)` tracks are approximated as two straight segments (`start → mid → end`), even though `kicad.blood` already has a 3-point circle arc tessellator (`push_graphic_arc` at [`core/src/kicad.blood`](../core/src/kicad.blood#L848-L895)). Across the bundled fixtures there are **7,827 copper `(arc ...)` segments** (3,315 in `combined_unit` alone), all rendered as V-shaped kinks; for `Edge.Cuts` arcs, missing arc extrema also underestimates `Board.bounds`.

### 8. `np_thru_hole` (NPTH) is conflated with plated `thru_hole` pads

- **Location:** [`core/src/kicad.blood`](../core/src/kicad.blood#L1636), [`core/src/app.blood`](../core/src/app.blood#L985-L1005)
- **Issue:** Non-plated through-holes (`np_thru_hole`, e.g., 19 alignment/mounting holes in `drum_sequencer_riser.kicad_pcb`) are stored with `is_thru = true`, causing:
  - `app.blood` to render them with gold copper plating (`rgb(234, 179, 8)`) instead of an unplated drill hole.
  - `router.blood` / `audit.blood` to enforce copper-to-copper clearance (`0.127 mm`) instead of KiCad's hole-to-copper clearance (`min_hole_clearance`, `0.25 mm` in the fixtures).

### 9. Pad shape, rotation, and layer wildcard gaps

- **Location:** [`core/src/kicad.blood`](../core/src/kicad.blood#L640-L655), [`core/src/kicad.blood`](../core/src/kicad.blood#L961-L971), [`core/src/kicad.blood`](../core/src/kicad.blood#L1622-L1635), [`core/src/audit.blood`](../core/src/audit.blood#L139)
- **Issues:**
  - `layer_mask_for_name` handles `"*.Cu"` but not KiCad's `"F&B.Cu"` wildcard (used on edge connectors / split pads); a pad with `(layers "F&B.Cu" ...)` falls back to `F.Cu` only.
  - `roundrect_rratio` is ignored and hardcoded to `0.25` in `audit.blood` (bundled fixtures use ratios from `0.139` to `0.25`).
  - `Pad` has no `rot_deg` field — `is_quarter_turn(prot)` handles 0°/90°/180°/270°, but any arbitrary-angle pad (e.g., 45°-rotated QFP/connector) is silently snapped to axis-aligned.
  - `trapezoid` and `custom` pad shapes silently fall back to `Rect`.

### 10. Copper zone fidelity gaps

- **Location:** [`core/src/kicad.blood`](../core/src/kicad.blood#L1158-L1185), [`core/src/kicad.blood`](../core/src/kicad.blood#L1670-L1675), [`core/src/pour.blood`](../core/src/pour.blood#L29-L39)
- **Issues:**
  - `min_thickness` is parsed into `CopperZone` but never forwarded to `PourZoneMeta` or enforced in `pour.blood`, so pours can leave copper slivers narrower than `min_thickness`.
  - `island_removal_mode 2` (remove islands smaller than `island_area_min`) is collapsed into `remove_islands = true` (always remove).
  - Footprint-embedded copper zones (e.g., RF/antenna/shielding footprints) are skipped because the `footprint` loop only calls `parse_keepout_zone`, never `parse_copper_zone`.

---

## Low Priority — Broader KiCad Compatibility

- **Reference via layer spans & types:** [`core/src/kicad.blood`](../core/src/kicad.blood#L1894-L1904) ignores `(layers "L1" "L2")` and `blind`/`buried`/`micro` tags on reference `(via ...)` blocks, treating all reference vias as through-hole.
- **KiCad 5 legacy format:** Only modern `(footprint ...)` is parsed; KiCad 5 `(module ...)` files (and `jumper` copper layer kinds) are not supported.

---

## Strengths Worth Preserving (KiCad Perspective)

- **KiCad 8–10 dual net syntax:** `resolve_net_id` cleanly handles both KiCad ≤9 numeric net declarations (including non-contiguous IDs) and KiCad 10 string net names (including numeric strings like `"0"` / `"1"`).
- **Accurate footprint transforms:** Correctly applies `-frot` in Y-down board coordinates for local pads/graphics while keeping footprint-embedded `(zone ...)` polygons in board-absolute coordinates (matching KiCad's serialization).
- **Teardrop filtering:** Properly skips KiCad 8–10 `(attr (teardrop ...))` zones (1,075 in `drum_sequencer.kicad_pcb`) so they don't pollute copper pours.
- **Independent physical DRC + geometry-only LVS:** `audit_physical_drc` and `audit_lvs_connectivity` verify continuous 2D clearances and copper connectivity without trusting router occupancy tables, and `pour.blood` handles dedicated power-plane awareness and dynamic plane-stitching cleanly.
