# Verification Checklist

Manual sign-off checklist for native macOS Metal desktop rendering and hardware browser WebGPU rendering, paired with the automated CI gates in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) and [`.github/workflows/nightly.yml`](../.github/workflows/nightly.yml).

## 1. Automated Pre-Flight (Reference)

CI runs these automatically on PRs and `main` (pinned Blood toolchain from [`workspace.blood`](../workspace.blood)):

```sh
blood check --frozen
blood lint --frozen
blood lint --dead --frozen
blood test --frozen
blood test --release --skip-tag fuzz --frozen
blood test --tag seeded --seeds 0:64 --frozen
blood build pcbviz.main --frozen
./web/build.sh
(cd web/smoke && npm ci && npm test)
```

Optional local run of the nightly safety and fuzzing lanes:

```sh
blood test --guard --skip-tag fuzz --frozen
BLOOD_RT_SCRUB=1 blood test --asan --skip-tag fuzz --frozen
blood test --tag fuzz --fuzz 30s --frozen
```

## 2. macOS Desktop (Metal)

Launch the native Cocoa/Metal desktop app from the repository root:

```sh
blood run pcbviz.main
```

Or launch a built binary from outside the repository root (resolves fixtures automatically relative to the executable, or via `PCBVIZ_FIXTURES_DIR=/path/to/fixtures/kicad`).

Sign-off checklist:

- [ ] **Startup auto-route:** Window opens (`Blood PCB Autorouter Lab`, `1280×820`), loads `kick_drum`, and starts routing immediately (`Pause` button active, telemetry advancing, board outline/pads/traces/vias rendering crisply).
- [ ] **Playback & speed controls:**
  - `Pause` stops auto-routing and flips back to `Play`; `Play` resumes cleanly.
  - `Step` advances one micro-step batch and stays paused.
  - `Net` routes the active connection to completion and pauses (clicking `Net` while active cancels).
  - `Solve All` toggles to `Stop` while routing all remaining nets, completes cleanly with `Routed (0 conflicts)` (or cancels immediately when `Stop` is clicked).
  - `Reset` clears routed traces/metrics and returns to `Idle`.
  - `Slow`, `Med`, and `Fast` noticeably change playback cadence.
- [ ] **Board switching:** Selecting another KiCad fixture (e.g. `drum_sequencer_riser`, `envelope_follower`, `combined_unit`) switches immediately and **lands paused in `Idle`** (`Play` shown, not auto-routing).
- [ ] **Algorithm switcher:** Switching between `Lee (BFS Wavefront)`, `A* (Octilinear Heuristic)`, and `PathFinder (Congestion)` resets the board cleanly to **`Idle`** (`Play` shown) and routes with accurate telemetry (`PF Iter` and `Overuse` displayed for PathFinder) once started.
- [ ] **Camera controls:** `Zoom +`, `Zoom -`, `Fit`, and click-drag panning over the PCB canvas respond smoothly with no clipping or offset drift.
- [ ] **All 4 overlays:** Toggling `Wavefront`, `Heatmap`, `Ref PCB`, and `Ratsnest` updates the canvas accurately both individually and combined.
- [ ] **Live window resize:** Dragging the window smaller, wider, and back to default reflows the sidebar and PCB viewport crisply with zero flicker, artifacts, or crash.

## 3. Browser Hardware WebGPU (macOS Chrome & Safari)

CI executes `web/smoke/` on headless Chromium's **Canvas 2D** backend (`--disable-gpu --disable-features=Vulkan,WebGPU`) to avoid Linux SwiftShader WebGPU flakiness. Real-GPU WebGPU shader verification (`TriInst` pipeline: `tri_vs` / `tri_fs` in `ui.wgsl`) is signed off locally in **both macOS Chrome and macOS Safari**.

### Targets to verify

1. **Local staged bundle (`dist/`):**
   ```sh
   ./web/build.sh && node web/smoke/server.mjs
   ```
   Open <http://127.0.0.1:4173/pcbviz/> (serves `dist/` at `/pcbviz/` with raw `.kicad_pcb.gz` bytes matching GitHub Pages).
2. **Live GitHub Pages:**
   Open <https://domesticmouse.github.io/pcbviz/>.

### Sign-off checklist (run against both targets in Chrome and Safari)

- [ ] **WebGPU pipeline active:** `Boolean(navigator.gpu)` evaluates to `true` in DevTools Console, no Canvas 2D fallback warning occurs, and the `TriInst` pipeline (`tri_vs` / `tri_fs`) renders the PCB viewport smoothly.
- [ ] **Visual parity with Metal:** Routed traces (per-layer copper colors), non-overlapping rounded KiCad pads (circle, oval, roundrect, rect, and thru-hole drills), polygon Keepout Zones, round vias (annular ring with dark drill center), yellow `Edge.Cuts` outline, and `Wavefront` / `Heatmap` / `Ref PCB` / `Ratsnest` overlays render crisply and match macOS Desktop.
- [ ] **Zero console & network errors:** DevTools Console has zero JS exceptions or WebGPU validation errors; Network tab reports HTTP `200` for `surface.wasm` (`application/wasm`), `host.js`, `render.js`, `ui.wgsl`, and `fixtures/kicad/*.kicad_pcb.gz`.
- [ ] **Interactive & cache parity:**
  - Startup splash hides once `kick_drum.kicad_pcb.gz` loads and auto-routes.
  - `Pause`/`Play`, `Step`, `Net`, `Solve All` (`Stop`), `Reset` (returns to `Idle`), `Lee`/`A*`/`PathFinder` (resets to `Idle`), zoom/pan, and all 4 overlays work cleanly.
  - Switching to `drum_sequencer_riser` loads its `.kicad_pcb.gz` and lands paused in `Idle`; switching back to `kick_drum` issues **zero** additional network request (served from in-memory JS cache).
  - Resizing the viewport below `640×480` preserves the minimum usable canvas floor with clean scrolling and zero errors.
