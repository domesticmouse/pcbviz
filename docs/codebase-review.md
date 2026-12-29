# Codebase Review: `pcbviz`

- **Reviewed revision:** `0e85773` (`main`, matching `d30ca12`)
- **Scope:** Full workspace (`core`, `desktop`, `web`, `web/patches`, `web/smoke`, `.github/workflows`, `docs`)

Overall, `pcbviz` is a clean, well-structured 3-member Blood workspace (`core`, `desktop`, `web`) with strong verification practices: property and comparison tests (`pkg/verify`), fail-first mutation gates, `@budget` allocation ceilings, fail-closed (`-F 0`) `ui.web` patches, headless layout linting, Playwright smoke tests, and a nightly safety/canary workflow.

---

## High Priority — Bugs & Correctness

### 1. Startup auto-play can stall permanently in `desktop` if any UI event arrives before `boot_tick`

- **Location:** [`desktop/src/main.blood`](../desktop/src/main.blood#L50-L59)
- **Issue:** `a.needs_boot_tick = false` is cleared on *any* incoming `Msg`, not only `Msg.Tick`. If a drag (`Msg.Pan`), speed change (`Msg.SetSpeed`), or overlay toggle arrives before `sh.at("boot_tick", 0u64, ...)` fires, `boot_tick` is dropped on the next frame while `a.state.run_mode` stays `.Playing` (button shows `Pause`, no timer scheduled).
- **Suggested fix:** Clear `a.needs_boot_tick` only when handling `Msg.Tick` or when `a.state.run_mode != .Playing`.

### 2. Post-startup WASM/runtime traps are silent in the web UI

- **Location:** [`web/patches/03-host-board-loader.patch`](../web/patches/03-host-board-loader.patch#L220-L236), [`web/index.html`](../web/index.html#L111-L135)
- **Issue:** After `#splash` is hidden on initial board load, `failRuntime(err)` delegates to `fail(err)`, which updates `el('status')`, `el('error')`, and `if (splash && !splash.hidden)`. Because `web/index.html` defines neither `#status` nor `#error`, any mid-session WASM trap or renderer error leaves a frozen canvas with no visible error message or recovery path.
- **Suggested fix:** Surface the error banner/splash in `fail()` even when `splash.hidden` is `true`, with a Reload/Retry action.

### 3. Unbounded grid allocation and `NaN`/huge-coordinate hazards in `init_router`

- **Location:** [`core/src/router.blood`](../core/src/router.blood#L355-L373)
- **Issue:** `cols = (bw / pitch).to_u64() + 1` and `rows = (bh / pitch).to_u64() + 1` allocate 13+ `Vec.filled(cols * rows * layers, ...)` buffers with no upper cap and no finiteness/non-negative guard on `bw`/`bh`. Note that [`core/src/verify_tests.blood`](../core/src/verify_tests.blood#L1072-L1079) fuzzes `parse_kicad_pcb` but never passes fuzzed `Board` values into `init_router`, so malformed coordinates (e.g., `1e9` or `NaN`) can trigger OOM traps.
- **Suggested fix:** Validate `bounds` finiteness and ordering, and enforce a safe grid-cell cap (or adapt `pitch` when `cols * rows` exceeds a ceiling).

### 4. KiCad net resolution bugs (`resolve_net_id`)

- **Location:** [`core/src/kicad.blood`](../core/src/kicad.blood#L385-L423)
- **Issues:**
  - Uses a magic sentinel `999999999` instead of matching `try std.num.parse_u64(arg1)`.
  - Numeric KiCad 10 net names such as `(net "1")` or `(net "0")` are misclassified as KiCad 8 numeric IDs and **never inserted into `nets`**, causing [`build_ratsnest`](../core/src/router.blood#L252) to silently drop those nets from routing.
  - In KiCad 8 files with non-contiguous net IDs (common after deleting nets, or because `(net 0 "")` is pushed into `nets`), `let new_id = nets.len() + 1` can collide with an existing top-level net ID.
- **Suggested fix:** Track `next_net_id = max_seen_id + 1`, distinguish KiCad 8 vs. KiCad 10 based on whether top-level `(net ...)` declarations were parsed (or arity), and register any resolved non-zero net ID in `nets`.

### 5. `net_cell_key` collides when `net_id >= 65536`

- **Location:** [`core/src/router.blood`](../core/src/router.blood#L542-L544)
- **Issue:** Encoding `(idx, net_id)` as `idx * 65536 + net_id` collides across adjacent cells for any `net_id >= 65536` (possible in arbitrary KiCad 8 files), corrupting `occupancy`, `owner_xor`, and `overuse_cells` (and risking `overuse_cells -= 1` underflow).
- **Suggested fix:** Use a composite key struct (`@derive(Copy, Eq, Hash)`) or densely renumber nets (`1..=N`) during parse/init.

### 6. Same-net through-via barrel cells are not stamped in `same_net_gen` on >2-layer boards

- **Location:** [`core/src/router.blood`](../core/src/router.blood#L694-L704), [`core/src/router.blood`](../core/src/router.blood#L791-L798), [`core/src/router.blood`](../core/src/router.blood#L884-L896)
- **Issue:** `commit_found_path` adds occupancy on intermediate layers `l` for through-vias, but `mark_active_net_cells` only stamps `st.routes[ci].cells`. On 4-layer boards like `combined_unit`, when an intermediate via-barrel cell has `occupancy >= 2` during PathFinder negotiation, `foreign_occ` overcounts by 1 (treating the active net's own through-via barrel as foreign).
- **Suggested fix:** Also stamp intermediate through-via barrel cells in `mark_active_net_cells` when `st.layers > 2`.

### 7. Unreachable `RouterPhase.Idle` state and `step_net` edge-case mismatch

- **Location:** [`core/src/router.blood`](../core/src/router.blood#L487), [`core/src/router.blood`](../core/src/router.blood#L538), [`core/src/router.blood`](../core/src/router.blood#L1145-L1160)
- **Issues:**
  - `init_router` initializes `phase` to `.Idle` and immediately calls `begin_queue_item(mut st, 0)`, transitioning `phase` to `.Searching` (or `.Done` if empty). `RouterPhase.Idle` is unreachable, so `Reset` leaves telemetry displaying `State: Searching` rather than `Idle` (contradicting [`docs/verification.md`](verification.md#L45)).
  - `step_net` returns immediately without routing a net when `st.phase == .IterComplete`, and is a no-op if `st.phase == .Idle`.

---

## Medium Priority — Robustness, Rendering & Performance

### 8. Hand-rolled `sqrt_f32` / `sqrt_f64` diverge on large inputs; `cos_sin_deg` loses accuracy near `±180°`

- **Location:** [`core/src/app.blood`](../core/src/app.blood#L227-L234), [`core/src/kicad.blood`](../core/src/kicad.blood#L135-L155), [`core/src/kicad.blood`](../core/src/kicad.blood#L226-L233)
- **Issue:** `sqrt_f32` runs 10 fixed Newton iterations starting from `g = x`. When zoomed in on a large board, a 2,000 px segment has `dx² + dy² = 4e6`; 10 iterations from `4e6` stops near `4096` instead of `2000`, rendering zoomed-in lines at roughly half thickness. `sqrt_f64` has the same failure mode for very large/small magnitudes, and `cos_sin_deg` uses 6 Taylor terms (comment states 7) across `[-π, π]` (~0.2% error near `±π`).
- **Suggested fix:** Use Blood's `math` package (or range-reduce inputs into `[0.5, 2.0]` / `[-π/2, π/2]`).

### 9. KiCad parser permissiveness and format gaps

- **Location:** [`core/src/sexpr.blood`](../core/src/sexpr.blood#L141-L144), [`core/src/kicad.blood`](../core/src/kicad.blood#L330-L382), [`core/src/kicad.blood`](../core/src/kicad.blood#L437-L440), [`core/src/kicad.blood`](../core/src/kicad.blood#L698-L737)
- **Issues:**
  - `parse_sexpr` ignores trailing garbage after the first top-level expression (`"(a) )))"` parses as `.Ok`).
  - `parse_kicad_pcb` does not verify `root.is_tag("kicad_pcb")`, silently accepting any S-expression list (e.g., `(foo)`) as an empty 50×50 board.
  - Bounds calculation ignores `edge_circles`, and `(gr_poly ... (layer "Edge.Cuts"))` is not parsed.
  - Keepout polygons are collapsed to axis-aligned bounding boxes (over-blocking circular keepouts such as those in `envelope_follower.kicad_pcb`).

### 10. Per-frame triangulation and full-grid heatmap scans in `build_board_tris`

- **Location:** [`core/src/app.blood`](../core/src/app.blood#L329-L344), [`core/src/app.blood`](../core/src/app.blood#L353-L645), [`web/patches/01-render-tris.patch`](../web/patches/01-render-tris.patch#L53-L121)
- **Issues:**
  - `build_board_tris` allocates a fresh capacity-0 `Vec<TriInst>` and re-triangulates all static and dynamic geometry on every frame, while scanning the entire `cols × rows × layers` grid for the heatmap (729,000 cells/frame on `combined_unit`).
  - `push_round_rect` draws four full 16-triangle discs (68 triangles/pad instead of 20) with overlapping interior geometry, causing alpha double-blending spots on semi-transparent pads.
  - In Canvas 2D fallback (`emitTris2d`), issuing `beginPath() + fill()` per triangle is expensive on large boards and produces hairline anti-aliasing seams on shared interior edges of semi-transparent primitives.
- **Suggested fix:** Track non-zero history/overuse cells sparsely, pre-allocate `out` via `Vec.with_capacity`, use quarter-discs in `push_round_rect`, and batch consecutive same-color opaque triangles in `emitTris2d`.

### 11. Minor UI/FFI coupling, clamping, and heuristic details

- **FFI status coupling:** [`web/src/web.blood`](../web/src/web.blood#L255) checks `st.app.status_msg.starts_with("Loaded ")` instead of returning a `bool` from `apply_board_source`.
- **Re-clicking active board:** [`core/src/app.blood`](../core/src/app.blood#L794-L806) reloads/re-parses and resets routing when clicking the currently active board instead of treating it as a no-op.
- **Unbounded `ZoomIn` & truncation:** [`Msg.ZoomIn`](../core/src/app.blood#L868) has no upper clamp (unlike `ZoomOut` at `0.2`), risking `f32` overflow to `Infinity`; [`format_f64_1`](../core/src/app.blood#L199-L204) truncates instead of rounding (`1.99` -> `"1.9"`).
- **CWD-relative fixture path:** [`desktop/src/main.blood`](../desktop/src/main.blood#L8-L11) reads `fixtures/kicad/$name.kicad_pcb` relative to CWD and swallows the underlying `IoError` detail.
- **A\* admissibility on multi-pin nets:** [`heuristic_cost_mask`](../core/src/router.blood#L182-L189) assumes minimum step cost `1.0`, while [`step_cost`](../core/src/router.blood#L960-L962) discounts existing same-net cells to `0.2 * base`, making A\* slightly inadmissible on >2-pin nets.

---

## Low Priority — Tests, Build & CI Hygiene

### 12. Duplicated (and drifting) routing auditors across test suites

- **Location:** [`core/src/verify_tests.blood`](../core/src/verify_tests.blood#L7-L252), [`desktop/src/board_routing_tests.blood`](../desktop/src/board_routing_tests.blood#L8-L124)
- **Issue:** ~150 lines of grid and route auditing logic are duplicated, and `board_routing_tests.blood:12-13` omits the `rel <= 0.0` clamp present in `verify_tests.blood:13-14`.
- **Suggested fix:** Share a single auditor helper from `pcbviz.core` so desktop fixture tests reuse the mutation-tested checks.

### 13. Build, smoke server, CI, and doc polish

- **Atomic staging in `web/build.sh`:** [`web/build.sh`](../web/build.sh#L114) runs `rm -rf "$DIST_DIR"` before compiling WASM; staging into a temp directory and moving atomically preserves the prior `dist/` on failure.
- **CI DRY & supply-chain hardening:** [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) and [`.github/workflows/nightly.yml`](../.github/workflows/nightly.yml) repeat Blood toolchain parsing/caching/installation 3 times (extractable into a local composite action), and `nightly.yml:130` executes `install.sh` from mutable `HEAD` without checksum verification.
- **Smoke server error code:** [`web/smoke/server.mjs`](../web/smoke/server.mjs#L40) returns `500` (including `err.message`) instead of `400` on invalid `%`-encoding in request paths.
- **Documentation drift:** [`README.md`](../README.md#L10) lists `blood run` instead of `blood run pcbviz.main` and omits `./web/build.sh` and `web/smoke/`. [`fixtures/kicad/manifest.json`](../fixtures/kicad/manifest.json) appears unused by the codebase or tests.

---

## Strengths Worth Preserving

- **Clean architecture:** Pure `pcbviz.core` separated cleanly from thin native (`desktop`) and WASM (`web`) adapters, with monotonic `tick_gen` + cooperative `RunMode` chunking preventing main-thread lockups and timer races.
- **Verification rigor:** Fail-first mutation gates (`verify.breaks` / `verify.assert_all_break`), `@budget` ceilings, headless `ui.lint_layout` across narrow/floor/desktop viewports, and realistic Playwright smoke tests covering raw `.gz` delivery, JS cache hits, HTTP 500 recovery, and viewport floors.
- **Fail-closed patching:** Staging upstream `ui.web` modules from Blood's BLAKE3-verified cache with `-F 0` patches in `web/build.sh`, guarded by the nightly upstream canary.
