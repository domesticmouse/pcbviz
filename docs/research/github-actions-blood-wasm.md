# Research: Blood 0.0.25 WASM Builds on GitHub Actions Linux Runners

**Ticket:** `domesticmouse/pcbviz#3`
**Date:** 2026-12-29
**Verdict:** **Yes** — standard GitHub-hosted Linux runners (`ubuntu-24.04` and `ubuntu-24.04-arm`) satisfy Blood `0.0.25`'s CPU, glibc, and Clang 16+ requirements out of the box. Compiling `wasm32-unknown-unknown` requires installing `lld` (`wasm-ld`) via `apt` (~1 package), and `pcbviz` requires separating its desktop `ui.app` / `std.sys.Fs` entry point from a `ui.web` WASM `cdylib` entry package. Headless `blood test` works on Linux runners with zero X11/Wayland/GPU libraries installed.

---

## 1. Blood `0.0.25` Linux Release Archives & Runner CPU/glibc Compatibility

### Release assets (`anomalyco/blood` `v0.0.25`)

From the `v0.0.25` GitHub Release (published `2026-12-27T06:47:00Z`) and its `SHA256SUMS.txt`:

- Release page: <https://github.com/anomalyco/blood/releases/tag/v0.0.25>
- Checksums: <https://github.com/anomalyco/blood/releases/download/v0.0.25/SHA256SUMS.txt>
- Official POSIX installer: <https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/tools/install/install.sh>

| Platform | Archive | Size | SHA-256 (`SHA256SUMS.txt`) |
| --- | --- | --- | --- |
| Linux x86_64 | [`blood-0.0.25-linux-x86_64.tar.gz`](https://github.com/anomalyco/blood/releases/download/v0.0.25/blood-0.0.25-linux-x86_64.tar.gz) | 140,098,080 B (~133.6 MiB) | `0c5e90877eda2a174500dbe02f37b35b0c5e771a7e60919b3eb42cb517fd7e84` |
| Linux arm64 | [`blood-0.0.25-linux-arm64.tar.gz`](https://github.com/anomalyco/blood/releases/download/v0.0.25/blood-0.0.25-linux-arm64.tar.gz) | 138,045,866 B (~131.7 MiB) | `68a0dd09f4386ee8a39c4120857e015fc94afa1830ca98341bb7a0fb294b2249` |

`install.sh` detects `Linux x86_64` (`linux-x86_64`) and `Linux aarch64` (`linux-arm64`) via `uname -sm`, verifies the archive's SHA-256 fail-closed against `SHA256SUMS.txt`, extracts `blood` and its precompiled `std-store/sysroot.k2` into `~/.blood/toolchains/v0.0.25/`, smoke-tests `blood --version`, and links `~/.blood/bin/blood -> ../default/blood` (`tools/install/install.sh`). It supports `--version 0.0.25` and `--root DIR` (defaulting to `$BLOOD_HOME` or `$HOME/.blood`).

### CPU & glibc requirements vs. GitHub-hosted Linux runners

Per [`docs/blood-defaults.md`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/docs/blood-defaults.md) and Blood's `SKILL.md` (`v0.0.25`):

- **glibc:** `>= 2.27` on both `linux-x86_64` and `linux-arm64`.
- **Linux x86_64 CPU:** **`x86-64-v3`** (AVX2, FMA3, BMI1, BMI2 — Intel Haswell / AMD Zen or newer).
- **Linux arm64 CPU:** **`armv8.2-a` with dot product (`dotprod`) and LSE atomics** (`BLOOD_CPU=generic` drops optional CPU flags for generated binaries).
- **WebAssembly CPU features:** Defaults to **SIMD128, bulk memory, mutable globals, sign extension, and saturating conversions**. `BLOOD_CPU=generic` drops `-msimd128` while keeping the other four; `BLOOD_CPU=no-simd128` also passes `-mno-simd128` to LLVM.

Compatibility with standard GitHub-hosted Linux runners:

| Runner label | Hardware (public repos) | CPU ISA | glibc | Compatible with Blood `0.0.25`? |
| --- | --- | --- | --- | --- |
| `ubuntu-24.04` | 4 vCPU, 16 GB RAM, 14 GB SSD (Azure x64 VMs, e.g. AMD EPYC / Intel Xeon) | Supports **AVX2 / BMI1 / BMI2 (`x86-64-v3`)** | 2.39 | **Yes** (`linux-x86_64`) |
| `ubuntu-24.04-arm` | 4 vCPU, 16 GB RAM, 14 GB SSD (Azure Cobalt 100 / Arm Neoverse N2) | **Armv9-A** (superset of `armv8.2-a` + `dotprod` + LSE) | 2.39 | **Yes** (`linux-arm64`) |
| `ubuntu-latest` | Transitioned to **Ubuntu 26.04** in Nov 2026 ([`actions/runner-images#14748`](https://github.com/actions/runner-images/issues/14748)) | `x86-64-v3` | `>= 2.39` | Yes, but **pin `ubuntu-24.04`** for toolchain reproducibility |

Sources:
- GitHub-hosted runners reference: <https://docs.github.com/en/actions/using-github-hosted-runners/using-github-hosted-runners/about-github-hosted-runners>
- `actions/runner-images` Ubuntu 24.04 spec: <https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md>
- `actions/partner-runner-images` Ubuntu 24.04 Arm spec: <https://github.com/actions/partner-runner-images/blob/main/images/arm-ubuntu-24-image.md>

---

## 2. Required System Packages & Environment Variables on Ubuntu Runners

### Preinstalled vs. required packages

- **Clang 16+ (preinstalled):**
  - `ubuntu-24.04` and `ubuntu-24.04-arm` ship with **Clang `16.0.6`, `17.0.6`, and `18.1.3`** preinstalled ([`Ubuntu2404-Readme.md`](https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md), [`arm-ubuntu-24-image.md`](https://github.com/actions/partner-runner-images/blob/main/images/arm-ubuntu-24-image.md)).
  - (`ubuntu-26.04` ships Clang `20.1.8`, `21.1.8`, `22.1.2`.)
- **`lld` / `wasm-ld` (NOT preinstalled — must install via `apt`):**
  - Neither `Ubuntu2404-Readme.md` nor `Ubuntu2604-Readme.md` includes `lld` or `wasm-ld`.
  - Per [`docs/targets.md`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/docs/targets.md), WebAssembly links (`exe`, `cdylib`; not `ir`) require `wasm32`-capable Clang and `wasm-ld`.
  - Install with:
    ```sh
    sudo apt-get update && sudo apt-get install -y --no-install-recommends lld
    ```
    On Ubuntu 24.04, `lld` installs `lld-18` (providing `/usr/bin/wasm-ld` and `/usr/bin/wasm-ld-18`), matching the preinstalled `clang-18`.
  - Blood's linker discovery in [`compiler/drive_core/toolchain/link_toolchain.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/compiler/drive_core/toolchain/link_toolchain.blood) probes `BLOOD_WASM_LD` first, then `wasm-ld-23`, then `wasm-ld-{22..16}` (`LLD_FALLBACK_VERSIONS`) on `PATH` and `/usr/bin`, then unversioned `wasm-ld`. No third-party LLVM apt repository is required. (Blood's own `ci.yml` `ui-preview` job installs `clang-23 lld-23 rsync` only because Blood's compiler CI tracks LLVM 23.)

### Environment variables

All verified in [`compiler/drive/env_knobs.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/compiler/drive/env_knobs.blood), [`compiler/drive_core/toolchain/link_toolchain.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/compiler/drive_core/toolchain/link_toolchain.blood), [`compiler/host/cache_paths.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/compiler/host/cache_paths.blood), and [`docs/blood-defaults.md`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/docs/blood-defaults.md):

| Variable | Required in CI? | Behavior / Recommendation |
| --- | --- | --- |
| `PATH` | **Yes** | Add `$HOME/.blood/bin` to `$GITHUB_PATH`. |
| `BLOOD_CC` | Optional | Overrides Clang discovery. Auto-discovery finds host Clang on `PATH`/`/usr/bin`; set `BLOOD_CC=clang-18` only if you want to pin explicitly to match `lld-18`. |
| `BLOOD_WASM_LD` | Optional | Overrides `wasm-ld` discovery. Unnecessary once `lld` is installed via `apt` (`wasm-ld-18` / `wasm-ld` is auto-discovered in `/usr/bin`). |
| `BLOOD_CPU` | Optional | Leave unset on `ubuntu-24.04` / `ubuntu-24.04-arm` (both support the default ISA). For WASM builds, leaving it unset enables **WASM SIMD128** (supported by Chrome 91+, Firefox 89+, Safari 16.4+); set `BLOOD_CPU=no-simd128` (or `BLOOD_CPU=generic`) only if targeting older non-SIMD128 browsers. |
| `BLOOD_CACHE_DIR` | Optional | Overrides Blood's per-user cache root (otherwise `$XDG_CACHE_HOME/blood` if absolute, else `$HOME/.cache/blood`). |

---

## 3. Headless `blood test`, WASM Builds, and `package.blood` Separation

### Headless `blood test` on Linux runners: works with zero GUI libraries

`pkg/ui` is explicitly engineered for headless Linux builds and tests without X11, Wayland, Vulkan/wgpu, HarfBuzz, or FreeType:

- In [`pkg/ui/package.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/pkg/ui/package.blood), every Linux desktop library in `Ffi.linux.libs` (`wayland-client`, `xkbcommon`, `xcb`, `xcb-randr`, `wgpu_native`, `harfbuzz`, `fontconfig`, `freetype`, `dbus-1`) is declared as `optional=<lib>`.
- In [`pkg/ui/linux/shell_linux.c`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/pkg/ui/linux/shell_linux.c), ELF `.deplibs` entries (`UI_LINUX_DEP_LIB(...)`) are emitted **only** when the corresponding headers exist via `__has_include`. When absent on a headless Linux runner, `pkg/ui` compiles with headless stubs and links no desktop/GPU libraries.
- Blood's own CI proves this in [`.github/workflows/ci.yml`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/.github/workflows/ci.yml) (`ui-preview` job, lines 1429–1451), which runs all `pkg/ui/*_tests.blood` headlessly via `blood test --engine native` on Ubuntu 24.04 with no display server (`xvfb` is not needed) and no GUI packages installed.
- `pcbviz`'s existing test suite (`src/ui_tests.blood`, `src/board_routing_tests.blood`) uses `ui.Scene.open`, `ui.FakeShell {}`, and `ui.OutlineText {}` (never calling `ui.app.run` or `ui.WindowHost`). Therefore `blood test` runs headlessly on `ubuntu-24.04` as-is.

### `blood build --target wasm32-unknown-unknown`: requires `package.blood` separation

`pkg/ui` itself supports zero-import WebAssembly builds: `pkg/ui/package.blood` deliberately leaves `Ffi.common.c_sources` empty (`// Common C sources would root desktop callbacks even in a zero-import WebAssembly build.`), and [`pkg/ui/web/package.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/pkg/ui/web/package.blood) depends on `ui` (`allow_ffi: true`) with `caps: []`.

However, `pcbviz`'s **current single-package manifest** (`package.blood`) cannot be compiled directly as a browser WASM module because:
1. `package.blood` sets `entry: "pcbviz.main"` and depends on `ui.app` (the desktop window runner over `ui.WindowHost`).
2. `src/main.blood` calls `provide { ui.WindowHost, std.sys.Host } { ui.app.run(...) }` and `load_board_by_name` reads fixtures via `std.sys.Fs.read_text(...)`, whereas `wasm32-unknown-unknown` browser modules built on `ui.web` have **zero Wasm imports** and no filesystem capability ([`tools/ui-preview/README.md`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/tools/ui-preview/README.md), [`docs/guide/ffi.md`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/docs/guide/ffi.md)).
3. Browser WASM modules are built as `cdylib` (`blood build <pkg> --emit cdylib --target wasm32-unknown-unknown -o surface.wasm`) exporting `ui.web.Surface<Msg>` entry points (`open_surface`, `close_surface`, `step_surface`, `edit_surface`, `read_surface_*`) declared in `ffi: Ffi { symbols: [...] }` ([`tools/ui-preview/package.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/tools/ui-preview/package.blood), [`tools/ui-preview/frame.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/tools/ui-preview/frame.blood)).

**Recommended workspace layout for `pcbviz`:**
- **Core library package** (e.g., `pcbviz` / `pcbviz.core`): S-expr parser, KiCad parser, autorouter, `AppState`, `Msg`, `draw`, `handle_msg` (accepting board text as `str` rather than calling `std.sys.Fs` directly), depending on `ui` only (`caps: []` in core logic).
- **Desktop binary package** (e.g., `pcbviz.desktop`): `ui.app.run` + `std.sys.Fs` fixture loading, depending on core + `ui` + `ui.app`.
- **Web/WASM `cdylib` package** (e.g., `pcbviz.web`): thin `@export` wrapper over `ui.web.Surface<Msg>` (following `tools/ui-preview/frame.blood`), depending on core + `ui` + `ui.web`, built in CI with:
  ```sh
  blood build pcbviz.web --emit cdylib --target wasm32-unknown-unknown -o dist/surface.wasm
  ```

---

## 4. GitHub Actions Caching & GitHub Pages Deployment

### Recommended caching (`actions/cache@v6`)

Blood separates its toolchain installation from its per-user package/store cache:
- **`~/.blood`**: Holds the installed `0.0.25` toolchain (`~/.blood/toolchains/v0.0.25/{blood,std-store}`, `~/.blood/default`, `~/.blood/bin/blood`) (~134 MiB compressed).
  - Cache key: `blood-toolchain-0.0.25-${{ runner.os }}-${{ runner.arch }}`
  - Skip running `install.sh` when `steps.cache-blood-toolchain.outputs.cache-hit == 'true'`.
- **`~/.cache/blood`**: Holds Blood's per-user cache root (`$XDG_CACHE_HOME/blood` or `$HOME/.cache/blood`, per [`compiler/host/cache_paths.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/compiler/host/cache_paths.blood)), including `~/.cache/blood/v1/pkgs` where fetched `package.lock` dependencies are stored and verified by BLAKE3 hash ([`docs/blood-defaults.md`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/docs/blood-defaults.md)). Caching this avoids re-fetching `anomalyco/blood` on every CI run.
  - Cache key: `blood-cache-0.0.25-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('package.lock') }}`
  - Restore keys: `blood-cache-0.0.25-${{ runner.os }}-${{ runner.arch }}-`

### GitHub Pages deployment mechanics

Per GitHub's official Pages Actions workflow pattern and latest verified action releases (checked 2026-12-29 via GitHub Releases API):

- `actions/checkout@v7` (`v7.0.1`)
- `actions/cache@v6` (`v6.1.0`)
- `actions/configure-pages@v6` (`v6.0.0`)
- `actions/upload-pages-artifact@v5` (`v5.0.1`)
- `actions/deploy-pages@v5` (`v5.0.1`)

Required repository/workflow configuration:
1. **Repository Settings -> Pages -> Source:** set to **GitHub Actions** (not "Deploy from a branch").
2. **Permissions:** `contents: read`, `pages: write`, `id-token: write`.
3. **Concurrency:** `group: "pages"` with `cancel-in-progress: false` (never cancel an in-flight production Pages deployment).
4. **Two-job split:** `build` compiles `surface.wasm`, stages static assets (`index.html`, `surface.wasm`, `ui.wgsl`, `pkg/ui/web/js/*.js`, fixtures if fetched at runtime) into `dist/`, runs `actions/configure-pages@v6` + `actions/upload-pages-artifact@v5` (`path: dist`); `deploy` targets `environment: { name: github-pages, url: ${{ steps.deployment.outputs.page_url }} }` and runs `actions/deploy-pages@v5`.

### Reference workflow skeleton

```yaml
name: Build and Deploy PCBviz WASM

on:
  push:
    branches: ["main"]
  pull_request:
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: "pages"
  cancel-in-progress: false

env:
  BLOOD_VERSION: "0.0.25"

jobs:
  build:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v7

      - name: Install lld (wasm-ld)
        run: |
          sudo apt-get update -qq
          sudo apt-get install -yqq --no-install-recommends lld

      - name: Cache Blood toolchain
        id: cache-blood
        uses: actions/cache@v6
        with:
          path: ~/.blood
          key: blood-toolchain-${{ env.BLOOD_VERSION }}-${{ runner.os }}-${{ runner.arch }}

      - name: Install Blood ${{ env.BLOOD_VERSION }}
        if: steps.cache-blood.outputs.cache-hit != 'true'
        run: |
          curl -fsSL "https://raw.githubusercontent.com/anomalyco/blood/v${BLOOD_VERSION}/tools/install/install.sh" -o /tmp/install-blood.sh
          sh /tmp/install-blood.sh --version "${BLOOD_VERSION}"

      - name: Add Blood to PATH
        run: echo "$HOME/.blood/bin" >> "$GITHUB_PATH"

      - name: Cache Blood packages and build cache
        uses: actions/cache@v6
        with:
          path: ~/.cache/blood
          key: blood-cache-${{ env.BLOOD_VERSION }}-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('package.lock') }}
          restore-keys: |
            blood-cache-${{ env.BLOOD_VERSION }}-${{ runner.os }}-${{ runner.arch }}-

      - name: Verify toolchain
        run: |
          blood --version
          clang --version | head -1
          wasm-ld --version | head -1

      - name: Run headless Blood tests
        run: blood test

      - name: Build WASM cdylib
        run: |
          mkdir -p dist
          blood build pcbviz.web --emit cdylib --target wasm32-unknown-unknown -o dist/surface.wasm
          # Stage index.html, ui.wgsl, pkg/ui/web/js/*.js, and fixtures into dist/

      - name: Configure Pages
        if: github.ref == 'refs/heads/main' && github.event_name != 'pull_request'
        uses: actions/configure-pages@v6

      - name: Upload Pages artifact
        if: github.ref == 'refs/heads/main' && github.event_name != 'pull_request'
        uses: actions/upload-pages-artifact@v5
        with:
          path: dist

  deploy:
    if: github.ref == 'refs/heads/main' && github.event_name != 'pull_request'
    needs: build
    runs-on: ubuntu-24.04
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - name: Deploy to GitHub Pages
        id: deployment
        uses: actions/deploy-pages@v5
```
