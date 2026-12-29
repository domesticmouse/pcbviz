# Research: Blood `0.0.25` WASM (`wasm32-unknown-unknown`) and `ui.web` Capabilities

**Issue:** `domesticmouse/pcbviz#2`  
**Toolchain verified:** `blood 0.0.25 (store vintage #e480e909)`  
**Primary sources:** `blood guide ui`, `blood guide ffi`, `blood build --help`, `anomalyco/blood@v0.0.25` (`docs/targets.md`, `pkg/ui/package.blood`, `pkg/ui/README.md`, `pkg/ui/view.blood`, `pkg/ui/linux/shaders.wgsl.inc`, `pkg/ui/web/*`, `tools/ui-preview/*`, `site/airlock/*`, `site/wasm-sizes.json`), and `domesticmouse/pcbviz` (`src/main.blood`, `src/sexpr.blood`, `src/kicad.blood`, `src/router.blood`, `package.blood`).

---

## Executive Summary

Blood `0.0.25` has first-class, CI-tested `wasm32-unknown-unknown` (`--emit cdylib`) support and ships a reusable, zero-import browser host package **`pkg/ui/web`** (`ui.web.Surface<Msg>` + zero-npm ES modules in `pkg/ui/web/js/`).

However, mapping `pcbviz` against `ui.web` reveals **two concrete gaps** that determine the web architecture:

1. **Stock `pkg/ui/web/js/render.js` does NOT render `ui.engine.TriInst` (`v.tris`)** — even though `Surface.copy_tris`, `window.js`, `abi.js` (`BINDING.triangles = 8`), and `pkg/ui/linux/shaders.wgsl.inc` (`tri_vs`/`tri_fs`) already support triangles. Because `pcbviz` renders the entire PCB viewport via `v.tris(build_board_tris(...))`, using `ui.web` requires either patching a local copy of `render.js` to wire up `tri_vs`/`tri_fs` (plus a Canvas 2D triangle fallback) or rendering the board directly in JS from a raw `@export` ABI.
2. **No `std.sys.Fs` on `wasm32-unknown-unknown`** — `wasm32-unknown-unknown` builds are zero-import freestanding modules. `src/main.blood` currently reads `fixtures/kicad/*.kicad_pcb` (33 MB total) via `std.sys.Fs.read_text`. On the web, fixtures must be fetched by JS over HTTP and passed into WASM via an `@export` function (while `sexpr.blood`, `kicad.blood`, and `router.blood` are already 100% pure outside `test` blocks).

---

## 1. How `ui.web.Surface<Msg>` Works in Blood `0.0.25`

**Sources:** `anomalyco/blood@v0.0.25`: `pkg/ui/web/README.md`, `pkg/ui/web/package.blood`, `pkg/ui/web/surface.blood`, `tools/ui-preview/frame.blood`, `tools/ui-preview/package.blood`.

### Architecture
- `ui.web.Surface<Msg>` wraps a retained headless `ui.Scene<Msg>` (`ui.Scene.open`), a headless `ui.Window` (`ui.Window.headless(.Dark)`), and reusable projection scratch buffers (`runs`, `controls`, `surfaces`, `mirror`).
- It requires **zero WebAssembly imports** (`WebAssembly.instantiate(bytes, {})`).
- Each frame is stepped by calling `Surface.step` (for types implementing `ui.App<Msg>`) or `Surface.step_with` (passing `draw` and `on` closures/functions directly).
- `ui.web.write_header(hdr, mut header_words)` serializes a **128-byte (32 × `u32`) `FrameHeader`** (`ABI_VERSION = 2`) containing flags (`FLAG_BUSY`, `FLAG_RING`, `FLAG_ANIMATING`, `FLAG_HAS_DEADLINE`, `FLAG_QUIT`, `FLAG_HAS_FOCUS_VALUE`, `FLAG_MODAL`), wakeup deadline (`deadline_ns: u64`), focus/selection state, and exact counts for **12 growable planes**:
  `quads` (80 B), `tris` (64 B), `icons` (48 B), `runs` (64 B), `glyphs` (32 B), `strokes` (64 B), `images` (64 B), `clips` (32 B), `text` (UTF-8 bytes), `controls` (`A11yNode`, 64 B), `names` (UTF-8 bytes), and `surfaces` (`SurfaceWire`, 64 B).
- JS reads the header, grows only the non-empty scratch buffers via `e.blood_alloc(bytes, 16)` / `e.blood_free(ptr, bytes)`, and pulls plane data via `Surface.copy_*` methods. Unused planes allocate nothing.

### Required WASM Exports (`tools/ui-preview/frame.blood`)
Because `ui.web` is a library package (it does not export symbols itself), the application package provides thin `@export` wrappers around an opaque `u64` handle managed with `std.hot.box_new<State>` / `try_box_take` / `box_put` / `try_box_drop`:
- `open_surface(width: f32, height: f32, reduced: bool) -> u64`
- `close_surface(handle: u64) -> bool`
- `step_surface(handle: u64, now_ns: u64, kind: u32, mods: u32, a: i32, b: i32, mut header: [u32]) -> u32`
- `edit_surface(handle: u64, id: u64, time_ns: u64, basis: u64, command: u32, anchor: u32, caret: u32, data: [u8]) -> bool`
- `read_surface_{text,quads,tris,icons,runs,glyphs,strokes,images,clips,controls,names,surfaces}(handle: u64, mut out: [T]) -> u32`

### `package.blood` Manifest & Grants
From `pkg/ui/web/package.blood`, `pkg/ui/package.blood`, and `tools/ui-preview/package.blood`:
```blood
Package {
    name: "pcbviz_web"
    deps: [
        Dep { name: "ui", source: .Blood, allow_ffi: true }
        Dep { name: "ui.web", source: .Blood }
    ]
    ffi: Ffi {
        symbols: [
            "open_surface", "close_surface", "step_surface", "edit_surface",
            "read_surface_*",
        ]
    }
}
```
- **Why `pkg/ui` links cleanly on `wasm32-unknown-unknown`:** `pkg/ui/package.blood` deliberately keeps `common: Link { include_dirs: ["."] }` with **no `c_sources`**, placing all native C/ObjC sources strictly under `macos`, `linux`, and `windows` blocks (comment in `pkg/ui/package.blood`: *"Common C sources would root desktop callbacks even in a zero-import WebAssembly build."*).
- Note that `ui.app` (`pkg/ui/app`) is for desktop (`ui.app.run` / `ui.app.Runner`); web builds depend on `ui` + `ui.web` instead.

---

## 2. Feature Matrix: `pcbviz` (`src/main.blood`) vs. Blood `0.0.25` `ui.web`

| `pcbviz` Feature (`src/main.blood`) | Blood `ui.web` (`surface.blood`) | Stock JS Host (`pkg/ui/web/js/`) | Status & Notes |
|---|---|---|---|
| **Layout & widgets** (`v.row`, `v.col`, `v.scroll`, `v.label`, `v.label_styled`, `v.button_styled`, `v.style`, `v.vp()`) | Full support | Full support (`quads`, `runs`, `#access` HTML buttons) | **Works out of the box.** |
| **Custom PCB canvas** (`v.tris(build_board_tris(...))`, `ui.engine.TriInst`) | **Supported:** `FrameHeader.tris` + `Surface.copy_tris` | **`window.js` pulls `frame.tris` (`triCount`), `abi.js` has `STRIDE.tri = 64` & `BINDING.triangles = 8`, `ui.wgsl` has `tri_vs`/`tri_fs` — BUT `render.js` NEVER draws `frame.tris`!** | **Gap in stock `render.js`.** Neither the WebGPU `shapePass` nor Canvas 2D fallback in `render.js` draws `tris` (nor `icons`, `glyphs`, `images`). Must either patch `render.js` or use a custom JS canvas renderer. |
| **Animation / playback timers** (`cmds.after(Duration { ns: 33000000 }, Msg.Tick)`) | **Supported:** `Surface.wakeup()` emits `ui.Wakeup.At { deadline_ns }` (`FLAG_BUSY \| FLAG_HAS_DEADLINE`) | **Supported:** `host.js` schedules `setTimeout(..., clampTimeoutMs(deadline - performance.now()))` (and `requestAnimationFrame` for `Wakeup.Now`) | **Works out of the box.** Clock comes from `performance.now()`. |
| **Mouse pan** (`v.on_drag { ev => .Some(Msg.Pan(ev.dx, ev.dy)) }`) | **Supported:** `ui.Scene` routes `EV_DOWN`/`EV_MOVE`/`EV_UP` into `v.on_drag` | **Supported:** `host.js` listens to primary left-button (`e.button === 0`) `pointerdown`/`pointermove`/`pointerup` with `setPointerCapture`, encoding coords in 1/16 pt | **Works out of the box** for left-drag pan. Right/middle buttons are ignored by `host.js`. |
| **Wheel / scroll / zoom** | **Supported:** `EV_SCROLL` reaches scroll containers and `v.on_input` | **Partial:** `host.js` forwards non-Ctrl/non-Meta `wheel` as `EV.scroll` (1/16 pt) | Sidebar `v.scroll` works. Ctrl/Meta+wheel (browser pinch-zoom) is intentionally skipped by `host.js`. `pcbviz` currently uses Zoom +/-/Fit buttons (which work); wheel-to-zoom would need `v.on_input` or custom JS. |
| **Keyboard events** | **Supported:** `EV_KEY` / `EV_TEXT` / `EV_HOTKEY` | **Partial:** `host.js` forwards `Escape`, `Tab`, `Enter`, `Space`, `PageUp`/`PageDown`, and single-char printable keys without modifiers | **Caveat:** `host.js` ignores `keydown` when `ctrlKey`, `metaKey`, or `altKey` is held (`!noMod`). |
| **Text rendering** (`v.label`, `v.label_styled`) | **Supported:** `Surface.copy_runs` + `Surface.copy_text`, measured via `ui.OutlineText` | **Supported:** `render.js` `labels()` draws onto 2D Canvas (`#labels` / `#overlay-labels`) using system fonts mapped from `FACE_*` | **Works out of the box.** Metrics are approximate (`OutlineText`). |
| **Signature of `on` handler** | `Surface.step_with` expects `on: \|mut A, move Msg, move ui.Cmds<Msg>\| -> ui.Cmds<Msg>` | N/A | `src/main.blood`'s `handle_msg` takes `mut cmds: ui.Cmds<Msg>` and returns `()` (matching `ui.app.run`). A 2-line wrapper (`handle_msg(mut s, move msg, mut cmds); move cmds`) adapts it. |
| **Fixture loading** (`std.sys.Fs.read_text("fixtures/kicad/$name.kicad_pcb")`) | **Not available** (no `std.sys.Fs` on `wasm32-unknown-unknown`) | Not provided by `host.js` | **Must change for web:** JS fetches `.kicad_pcb` over HTTP and passes UTF-8 bytes into an `@export` function (e.g., `load_pcb(handle, name, bytes)`). |

---

## 3. JS / HTML Host Glue Provided by `pkg/ui/web/js/`

**Sources:** `anomalyco/blood@v0.0.25`: `pkg/ui/web/js/{abi,window,render,host,editor,trap}.js`, `pkg/ui/linux/shaders.wgsl.inc`, `tools/ui-preview/{build.sh,index.html}`.

- **Zero npm dependencies:** Six plain browser ES modules (`abi.js`, `window.js`, `render.js`, `host.js`, `editor.js`, `trap.js`) plus `pkg/ui/linux/shaders.wgsl.inc` copied next to them as `ui.wgsl`.
- **Rendering pipeline (`render.js`):**
  - **Primary backend: WebGPU** (`navigator.gpu`), using `ui.wgsl` (`quad_vs`/`quad_fs` and `stroke_vs`/`stroke_fs`) with `navigator.gpu.getPreferredCanvasFormat() + '-srgb'` and `alphaMode: 'premultiplied'`. Storage and clip buffers grow dynamically by doubling.
  - **Automatic fallback: Canvas 2D** when `navigator.gpu` is absent or adapter/device creation fails (`drawQuads2d` + stroke 2D path emulation).
  - **Text layer:** Always rendered on a separate **Canvas 2D** (`#labels` and `#overlay-labels`) composited over the shape canvas (or interleaved per draw band via `drawImage` when overlays interleave with text).
  - **Accessibility / focus / IME (`host.js` + `editor.js`):** Hidden HTML `<button>` / `<input>` mirror in `#access` and `#access-overlay` with automatic `@layer blood-ui-host` CSS injection, `ResizeObserver` HiDPI scaling (clamped `devicePixelRatio <= 3`), and UTF-16 ↔ UTF-8 selection/IME translation.
- **Minimal required HTML skeleton (`host.js` `start()`):**
  ```html
  <div id="surface" data-height="auto" role="group" aria-label="PCBViz">
    <canvas id="back" aria-hidden="true"></canvas>
    <canvas id="labels" aria-hidden="true"></canvas>
    <div id="access"></div>
  </div>
  <script type="module" src="host.js"></script>
  ```
  (`host.js` auto-creates `#overlay`, `#overlay-labels`, `#access-overlay`, and ARIA live regions.)

### Adding `TriInst` Support to `render.js` (if using `ui.web`)
The shader and wire contract are **already in place**:
- `pkg/ui/linux/shaders.wgsl.inc` (lines 24–33, 796–820) defines `struct TriInst` (64 bytes: `a/b/c: vec2<f32>`, `ink_a/ink_b/ink_c: vec2<u32>` packed premultiplied linear `f16x4`, `info: vec4<u32>` where `info.x` is `clip_ix`), `@group(0) @binding(8) var<storage, read> triangles: array<TriInst>`, and entry points `tri_vs` (3 vertices per instance) / `tri_fs` (rounded `ClipRect` coverage).
- `window.js` already pulls `frame.tris` (`Uint8Array`) and `frame.triCount`.
- Extending a local copy of `render.js` requires:
  1. In WebGPU `shapePass`: create `triPipeline` (`tri_vs` / `tri_fs`), a growable `triStorage` buffer bound at `BINDING.triangles` (`8`) + `BINDING.uniforms` (`0`) + `BINDING.clips` (`3`), upload `frame.tris`, and issue `pass.draw(3, frame.triCount, 0, 0)`.
  2. In Canvas 2D fallback: loop over `frame.triCount`, read `a/b/c` (`Float32Array`) and `ink_a` (via existing `decodePremulColor`), apply `clip_ix` if `!== NO_CLIP`, and fill triangles (`beginPath`/`moveTo`/`lineTo`/`fill`).

---

## 4. `blood build --target wasm32-unknown-unknown` Flags, Linker & `0.0.25` Traps

**Sources:** `blood guide ffi`, `blood build --help`, `anomalyco/blood@v0.0.25`: `docs/targets.md`, `tools/ui-preview/build.sh`, `site/airlock/build.sh`, `site/wasm-sizes.json`.

### Build Command & Flags
```sh
blood build <pkg> --emit cdylib --target wasm32-unknown-unknown -o app.wasm
# Size-optimized release build:
blood build <pkg> --emit cdylib --target wasm32-unknown-unknown --opt z -o app.wasm
```
- Short target aliases: `wasm32` / `wasm32-unknown` → `wasm32-unknown-unknown`; `wasi` / `wasip1` / `wasm32-wasi` → `wasm32-wasip1`.
- Supported `--emit` values on `wasm32-unknown-unknown`: `exe`, `cdylib`, `ir` (no `staticlib` or `dylib`).
- `--opt 0|1|2|3|s|z` and `--lto off|thin|full` are supported (`site/wasm-sizes.json` shows Blood WASM modules gzip to ~52–70 KB for a 6-workload benchmark, smaller than equivalent Rust).

### Linker & Host Toolchain Requirements
- Linking (`exe` / `cdylib`, not `ir`) requires **both a `wasm32`-capable Clang (`BLOOD_CC`) and `wasm-ld` (`BLOOD_WASM_LD`)** (`docs/targets.md`).
- **macOS caveat (verified locally):** Apple's Xcode `/usr/bin/clang` does **not** ship `wasm-ld` (`which wasm-ld` → not found). On macOS, install via `brew install llvm lld` and point `BLOOD_CC` / `BLOOD_WASM_LD` at Homebrew LLVM if not on `PATH`. On Ubuntu CI runners, `llvm` + `lld` packages provide `clang` and `wasm-ld`.
- Allowed `ld_flags` in `package.blood` for WASM: `--allow-undefined`, `--export-memory`, `-L<dir>` (native flags like `-pthread` and `-Wl,-rpath` are rejected; pass extra linker flags via `BLOOD_WASM_LD` if needed).

### Known Limitations & Traps in Blood `0.0.25` WASM
1. **Single-threaded only:** `Tasks.width() == 1`; `PoolTasks` executes inline.
2. **SIMD128 enabled by default:** All modern browsers support WebAssembly SIMD128; pass `BLOOD_CPU=-mno-simd128` to disable if needed.
3. **No `std.sys.Fs` / `std.sys.Process` / `std.os`:** `wasm32-unknown-unknown` has zero host syscalls (`wasm32-wasip1` supports `std.sys.Stdio` only, with no syscalls linked per `docs/targets.md`).
4. **Module initialization:** Call `e.__wasm_call_ctors()` once after instantiation if exported.
5. **Linear memory detachment:** Any `blood_alloc` or WASM call can execute `memory.grow`, detaching existing `TypedArray` / `DataView` views over `e.memory.buffer`. Always recreate views after calls.
6. **JS integer coercions:** `u32` returns (including pointers from `blood_alloc`) arrive as signed 32-bit ints in JS — always coerce with `>>> 0`. `u64` crosses as JS `BigInt`. `bool` must be passed as `0`/`1`.
7. **Null pointer traps:** Passing `0` (`NULL`) for `CStr`, `Ptr`, `MutPtr`, or a non-empty slice (`len > 0`) traps on entry on `wasm32`. Use `Option<Ptr<T>>` if nullable.
8. **Trap poisoning & decoding:** A `WebAssembly.RuntimeError` poisons the WASM instance (re-instantiate to recover). Decode traps via `e.__blood_last_trap_ptr()` (`pkg/ui/web/js/trap.js` reads `{ u32 kind, u32 expr_id, u32 fn_ptr, u32 fn_len }`).
9. **`@export` restrictions:** Exported functions cannot be generic, cannot have `fails`, and cannot have `needs` (other than non-`@indirect` `extern service`s). When borrowing a `mut [T]` slice alongside `defer { std.hot.box_put(handle, move s) }`, reborrow as `mut out[0u64..len]` so the borrow scope ends before `defer` runs (`tools/ui-preview/frame.blood`).

---

## 5. Raw `@export` / Linear-Memory ABI Pattern (Alternative to `ui.web`)

**Sources:** `blood guide ffi`, `anomalyco/blood@v0.0.25`: `site/airlock/ink.blood`, `site/airlock/package.blood`, `tools/ui-preview/frame.blood`.

If `pcbviz` chooses a thin HTML/JS UI + Canvas2D/WebGL2/WebGPU renderer over a pure Blood WASM core (`sexpr.blood` + `kicad.blood` + `router.blood`), Blood `0.0.25` supports a clean, zero-import linear-memory ABI:

1. **Opaque state handle (`u64`):** Allocate heap state in Blood with `std.hot.box_new<RouterApp>(...)`, borrow across calls with `std.hot.try_box_take` + `defer { std.hot.box_put(...) }`, and free with `std.hot.try_box_drop`.
2. **Passing bytes/slices into WASM (`[u8]` / `mut [T]`):**
   - Blood `[T]` / `mut [T]` lowers to `(ptr: i32, len: i32)` in wasm32.
   - JS allocates scratch memory via `const ptr = e.blood_alloc(bytes.length, 16) >>> 0`, copies bytes into `new Uint8Array(e.memory.buffer, ptr, bytes.length)`, calls the `@export` function `(handle, ptr, bytes.length)`, and frees via `e.blood_free(ptr, bytes.length)`.
3. **Reading structured geometry/telemetry out of WASM:**
   - Define flat `@repr(C)` / `@repr(C, nopad)` `@derive(Copy)` structs (e.g., segments, vias, pads, wavefront cells, or `FrameStats`) and fill a caller-provided `mut [T]` slice (returning count `u32`), OR return a `(ptr, len)` pair into a persistent buffer owned by `State`.
   - JS reads directly from `new Float32Array(e.memory.buffer, ptr, ...)` / `DataView` with zero JSON serialization overhead.
4. **Manifest (`package.blood`):** No `ui` or `ui.web` dependency at all—just `ffi: Ffi { symbols: ["pcbviz_*"] }` and `--emit cdylib --target wasm32-unknown-unknown`.

### Architectural Trade-off for `pcbviz`
- **Option A (`ui.web` + patched `render.js` for `TriInst` + `@export` fixture loader):** Maximum Blood code reuse (`draw`, `handle_msg`, `build_board_tris` stay in Blood), WebGPU + Canvas 2D built in; requires maintaining a patched `render.js` (to add the `tri_vs`/`tri_fs` WebGPU pass + 2D triangle fallback) and accepting `ui.web`'s `host.js` input/layout/font constraints.
- **Option B (Pure Blood WASM core via `@export` + thin HTML/JS shell & Canvas2D/WebGL2/WebGPU board renderer):** Zero `pkg/ui` dependency, smaller `.wasm`, full browser UX (native wheel-to-zoom, keyboard shortcuts with modifiers, drag-and-drop `.kicad_pcb` upload, crisp native DOM sidebar, zero fork of `render.js`), while keeping 100% of KiCad parsing and Lee/A*/PathFinder routing in Blood.
