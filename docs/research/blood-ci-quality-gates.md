# Research: Blood CI Quality Gates (Nightly Canary, Coverage, Mutation Testing)

**Ticket:** `domesticmouse/pcbviz#7`
**Date:** 2026-12-29
**Toolchain verified:** `blood 0.0.25` (store vintage `#e480e909`) and `anomalyco/blood` `v0.0.25` / `v0.0.26`
**Verdict:**
- **Nightly latest-Blood canary:** **Feasible & high-value.** `anomalyco/blood` ships breaking pre-alpha releases nearly daily (`v0.0.22`–`v0.0.26` on consecutive days). A scheduled GitHub Actions workflow using `install.sh --version latest`, `BLOOD_TOOLCHAIN=local`, and `blood pkg update` (never `--frozen` against the pinned `package.lock`) can cleanly test `check`, `lint`, `test`, and the WASM `cdylib` build, preview `blood rewrite --to`, and manage a deduplicated GitHub Issue on breakage/recovery.
- **Test coverage:** **Not supported in Blood `0.0.25`.** Neither `blood test` nor `blood build` supports source-based coverage (`-fprofile-instr-generate` / `-fcoverage-mapping` / `llvm-cov`) or `gcov`. `--pgo generate` is release-only LLVM IR PGO (`-fprofile-generate`), not line/branch coverage.
- **Mutation testing & built-in gates:** **No automated AST-mutation tool** (like `cargo-mutants`) exists for Blood, **but** Blood's official `pkg/verify` ships **fail-first mutation gates** (`verify.breaks`, `verify.assert_all_break`) alongside rich built-in CI gates: `blood lint --dead` (already catches 4 dead items in `pcbviz`), `blood test --release`, `--guard[=underflow]`, `--asan`/`--tsan`/`--ubsan`, `--seeds`/`--fuzz`, `@budget(max_heap_allocs: ..)`, `verify.property`/`verify.compare`, and `blood bench --compare`.

---

## 1. Nightly Latest-Blood Canary Workflow

### Upstream release cadence & distribution channels

Inspecting `anomalyco/blood` GitHub Releases (`gh api repos/anomalyco/blood/releases?per_page=5`) and the update endpoint `https://anoma.ly/release/blood/cli/stable.json`:

| Release | Published (UTC) | Key assets |
| --- | --- | --- |
| `v0.0.26` | `2026-12-28T19:13:20Z` | `blood-0.0.26-{linux-x86_64,linux-arm64,macos-arm64}.tar.gz`, `windows-x86_64.zip`, `SHA256SUMS.txt`, `UPGRADE.md`, `api-diff.txt`, `api-sigs.tar.gz` |
| `v0.0.25` | `2026-12-27T06:47:00Z` | Same asset set |
| `v0.0.24` | `2026-12-26T19:17:25Z` | Same asset set |
| `v0.0.23` | `2026-12-25T08:48:55Z` | Same asset set |
| `v0.0.22` | `2026-12-24T05:33:25Z` | Same asset set |

Per `blood guide upgrading` and [`v0.0.26` `UPGRADE.md`](https://github.com/anomalyco/blood/releases/download/v0.0.26/UPGRADE.md), Blood is early pre-alpha with **no backward compatibility before 1.0** — even a single minor tick (`v0.0.25` → `v0.0.26`) includes language, `std`, `pkg/ui`, CLI, and lockfile breaking changes.

### `install.sh --version latest` vs. `blood update` in CI

- **`blood update`** (`blood update -h`, `blood guide upgrading`):
  - Queries `https://anoma.ly/release/blood/cli/stable.json` (which contains `rollout_percent` and per-target SHA-256 digests).
  - `--check` exits `0` when current, newer, paused, or **outside a phased rollout cohort**, `1` when an update is available, and `2` on error.
  - Requires an already-installed `blood` binary on the runner.
- **`tools/install/install.sh`** ([`tools/install/install.sh`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/tools/install/install.sh), lines 35–42 and 281–301):
  - Default `--version` is `latest` (or `$BLOOD_VERSION`).
  - `resolve_latest_version` first follows the HTTP redirect on `https://github.com/anomalyco/blood/releases/latest` (`curl -fsSLI -w '%{url_effective}'`) — which **avoids unauthenticated GitHub REST API rate limits** (60 req/hr on shared runners) — falling back to `api.github.com/repos/anomalyco/blood/releases/latest` and then `gh release view`.
  - Verifies the archive SHA-256 fail-closed against `SHA256SUMS.txt`, validates tar entries (rejecting path traversal/symlinks), smoke-tests `blood --version`, and installs `blood` + `std-store` into `~/.blood/toolchains/v<ver>/` (plus `share/migrations/{UPGRADE.md,api-diff.txt,to-*.blood}`).

**Recommendation:** Use `install.sh --version latest` in the nightly canary job rather than `blood update`. It works cleanly on a cold runner without needing a bootstrap toolchain and is unaffected by `stable.json` phased rollout cohorts.

### Critical subtlety: `package.lock` and `toolchain:` pins with `.Blood` deps

`pcbviz`'s `package.blood` declares Blood-bundled dependencies:
```blood
Dep { name: "ui", source: .Blood, allow_ffi: true, allow_callbacks: ["blood_ui_live_relayout_cb"] }
Dep { name: "ui.app", source: .Blood, allow_ffi: true }
```
And `package.lock` pins those `.Blood` deps to `ref: "refs/tags/v0.0.25"` (commit `427981f4d5a53da52eaa1f70b75170bd23c2de46` and BLAKE3 hashes).

Per `blood guide packages` and `blood guide upgrading`:
1. **`source: .Blood` locks to the compiler's `refs/tags/v<X.Y.Z>` tag.** Testing a newer `blood` toolchain against an older `v0.0.25` `package.lock` (or passing `--frozen`) will either reject the lockfile mismatch or compile stale `v0.0.25` `pkg/ui` against a `v0.0.26+` `std-store`.
2. **Manifest `toolchain: "X.Y.Z"` pin override:** If `package.blood` or `workspace.blood` specifies `toolchain: "0.0.25"`, invoking `blood` will try to auto-switch back to `0.0.25` (and fail in non-interactive CI unless `BLOOD_TOOLCHAIN_AUTO=1`). Setting **`BLOOD_TOOLCHAIN=local`** ignores the manifest pin and forces the newly installed latest toolchain.
3. **Mandatory canary sequence** (matching [`v0.0.26` `UPGRADE.md`](https://github.com/anomalyco/blood/releases/download/v0.0.26/UPGRADE.md)):
   ```sh
   export BLOOD_TOOLCHAIN=local
   blood pkg update               # rewrites package.lock in ephemeral runner workspace to v<latest>
   ```
   (Do **not** pass `--frozen` in the canary job; keep `--frozen` for pinned PR CI.)

### Diagnostics & migration preview on breakage

Each release archive bundles migration metadata under `~/.blood/toolchains/v<latest>/share/migrations/` (`UPGRADE.md`, `api-diff.txt`, `to-<ver>.blood`), also downloadable from GitHub Releases (`blood guide upgrading`). In the canary job, after `blood pkg update`:
1. Run **`blood rewrite --to "$LATEST" --from "$PINNED"`** (without `--apply`, so it previews diffs read-only and never modifies files) to show in the summary/issue whether bundled mechanical rewrites exist.
2. Run `blood check`, `blood lint`, `blood test`, and the WASM build (`blood build pcbviz.web --emit cdylib --target wasm32-unknown-unknown -o dist/surface.wasm` once the web package from `pcbviz#3` exists), capturing each step's exit code and stderr/stdout excerpt.
3. **Deduplicated issue reporting:** Use `gh issue list --label blood-canary --state open --json number --jq '.[0].number'` with `permissions: { contents: read, issues: write }`:
   - If any gate fails and no open `blood-canary` issue exists → `gh issue create --label blood-canary ...` with the failing step table, error output, `blood rewrite --to` preview, and direct links to `https://github.com/anomalyco/blood/releases/tag/v$LATEST` (`UPGRADE.md`, `api-diff.txt`).
   - If an open `blood-canary` issue already exists → `gh issue comment` (or update the body) only when the tested version or failure signature changes, preventing nightly issue spam.
   - If all gates pass and an open `blood-canary` issue exists → comment with the green run link and `gh issue close`.

### Reference canary workflow skeleton (`.github/workflows/blood-canary.yml`)

```yaml
name: Blood Latest Canary

on:
  schedule:
    - cron: '0 7 * * *' # daily 07:00 UTC
  workflow_dispatch:

permissions:
  contents: read
  issues: write

jobs:
  canary:
    runs-on: ubuntu-24.04
    env:
      BLOOD_TOOLCHAIN: local
      GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
    steps:
      - uses: actions/checkout@v4

      - name: Install lld (wasm-ld)
        run: sudo apt-get update && sudo apt-get install -y lld

      - name: Install latest Blood release
        id: install
        run: |
          curl -fsSL https://raw.githubusercontent.com/anomalyco/blood/HEAD/tools/install/install.sh -o /tmp/install-blood.sh
          sh /tmp/install-blood.sh --version latest
          echo "$HOME/.blood/bin" >> "$GITHUB_PATH"
          VER=$("$HOME/.blood/bin/blood" --version | awk '{print $2}')
          echo "version=$VER" >> "$GITHUB_OUTPUT"

      - name: Update lockfile & preview migrations
        id: prep
        run: |
          blood pkg update
          # Preview mechanical rewrites from pinned 0.0.25 -> latest (non-destructive)
          blood rewrite --to "${{ steps.install.outputs.version }}" --from 0.0.25 > /tmp/rewrite.diff 2>&1 || true

      - name: Run quality gates against latest Blood
        id: gates
        run: |
          set +e
          blood check > /tmp/check.log 2>&1; CHECK_RC=$?
          blood lint > /tmp/lint.log 2>&1; LINT_RC=$?
          blood test > /tmp/test.log 2>&1; TEST_RC=$?
          # Once pcbviz.web exists (pcbviz#3):
          # blood build pcbviz.web --emit cdylib --target wasm32-unknown-unknown -o dist/surface.wasm > /tmp/wasm.log 2>&1; WASM_RC=$?
          echo "check_rc=$CHECK_RC" >> "$GITHUB_OUTPUT"
          echo "lint_rc=$LINT_RC" >> "$GITHUB_OUTPUT"
          echo "test_rc=$TEST_RC" >> "$GITHUB_OUTPUT"
          if [ "$CHECK_RC" -ne 0 ] || [ "$LINT_RC" -ne 0 ] || [ "$TEST_RC" -ne 0 ]; then
            echo "failed=true" >> "$GITHUB_OUTPUT"
          else
            echo "failed=false" >> "$GITHUB_OUTPUT"
          fi

      - name: Report canary status to summary & GitHub Issue
        run: |
          VER="${{ steps.install.outputs.version }}"
          {
            echo "## Blood Canary (`v$VER`)"
            echo "- Release notes: https://github.com/anomalyco/blood/releases/tag/v$VER"
            echo "- \`blood check\`: exit \`${{ steps.gates.outputs.check_rc }}\`"
            echo "- \`blood lint\`: exit \`${{ steps.gates.outputs.lint_rc }}\`"
            echo "- \`blood test\`: exit \`${{ steps.gates.outputs.test_rc }}\`"
          } >> "$GITHUB_STEP_SUMMARY"

          OPEN_ISSUE=$(gh issue list --label blood-canary --state open --json number --jq '.[0].number')
          if [ "${{ steps.gates.outputs.failed }}" = "true" ]; then
            BODY="Blood canary against **v${VER}** failed (run: ${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}).

          - \`blood check\`: exit \`${{ steps.gates.outputs.check_rc }}\`
          - \`blood lint\`: exit \`${{ steps.gates.outputs.lint_rc }}\`
          - \`blood test\`: exit \`${{ steps.gates.outputs.test_rc }}\`
          - Release / \`UPGRADE.md\`: https://github.com/anomalyco/blood/releases/tag/v${VER}"
            if [ -n "$OPEN_ISSUE" ]; then
              gh issue comment "$OPEN_ISSUE" --body "$BODY"
            else
              gh issue create --label blood-canary --title "Blood canary broken on v${VER}" --body "$BODY"
            fi
            exit 1
          elif [ -n "$OPEN_ISSUE" ]; then
            gh issue close "$OPEN_ISSUE" --comment "Blood canary recovered on **v${VER}** (${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID})."
          fi
```

---

## 2. Test Coverage in Blood `0.0.25`

### Verdict: **Unsupported today**

Primary-source inspection of the `v0.0.25` CLI and compiler source confirms that **Blood `0.0.25` has no code coverage instrumentation**:

1. **No coverage flags in the CLI:**
   - [`compiler/drive/cli_parse.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/compiler/drive/cli_parse.blood) (lines 83–89) defines all flags for `blood test`, `blood build`, `blood profile`, and `blood lint`. None accept `--cov`, `--coverage`, `-fprofile-instr-generate`, `-fcoverage-mapping`, or `gcov` options.
2. **`blood build --pgo` is LLVM IR PGO, not source-based coverage:**
   - [`compiler/emit/cc/flags.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/compiler/emit/cc/flags.blood) (lines 390–400, `cc_pgo_flags`) passes `-fprofile-generate[=dir]` (LLVM IR-level PGO) and `-fprofile-use=<profdata>`, **not** Clang's frontend source-based coverage flags (`-fprofile-instr-generate -fcoverage-mapping`) that emit the `__llvm_covmap` sections required by `llvm-cov`.
   - [`compiler/drive/cli_parse.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/compiler/drive/cli_parse.blood) (lines 587–588) explicitly refuses `--pgo` on `--dev` builds (`--pgo requires a release build and cannot combine with --dev`), and `blood test` does not accept `--pgo`.
3. **`blood profile --profdata` is an execution-count viewer, not line/branch coverage:**
   - [`compiler/drive/profile/profdata.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/compiler/drive/profile/profdata.blood) (lines 1–15) merges `.profraw` files via `llvm-profdata merge -sparse` and runs `llvm-profdata show --instr --topn=<limit>` to display top function/block execution counts (always printing `"WARNING: PGO EXECUTION COUNTS — NOT CPU TIME"`). It does not report per-line or per-branch source coverage.
4. **DWARF line tables only:**
   - [`compiler/emit/cc.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/compiler/emit/cc.blood) (lines 68–74, `EMIT_CC_PROFILE_FLAGS`) emits `-gline-tables-only` for profilers and stack traces, not coverage mapping.

### What to do instead today

- **Do not** attempt to bolt on `llvm-cov` or `gcov` in CI (there is no `__llvm_covmap` or `.gcno` emission in Blood `0.0.25`, and manifest flags block raw Clang pass-through).
- Use **`blood lint --dead`** as a static reachability gate (it catches unreferenced definitions with no live callers — see §3).
- Revisit coverage when upstream Blood adds native coverage flags (tracked automatically via `api-diff.txt` in the nightly canary).

---

## 3. Mutation Testing & Built-in Blood Quality Gates

### Mutation testing: no automated AST mutator, but first-class fail-first mutation gates in `pkg/verify`

- **Automated AST-level mutation testing** (analogous to `cargo-mutants`, `mutmut`, or Stryker): **does not exist** in Blood `0.0.25` or its ecosystem.
- **Built-in fail-first mutation gates (`pkg/verify`):** Blood's official `verify` package ([`pkg/verify/break_gate.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/pkg/verify/break_gate.blood), [`pkg/verify/README.md`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/pkg/verify/README.md), `blood guide testing`) provides explicit mutation-gate primitives built around the principle *"a check you have never seen fail proves nothing"*:
  - `verify.breaks(mutant, proof, BreakOptions { op, kind }) -> BreakVerdict` (`Caught`, `WrongFailure`, or `Survived { Proved | Bounded | Sampled | Unknown }`)
  - `verify.all_break(checks) -> Result<u64, str>` / `verify.assert_all_break(checks)`
  - Instead of automatic AST rewriting, you instantiate a deliberately broken mutant (e.g., a bug flag on a model/oracle or a mutated helper) and assert that the verification spec catches the exact expected `FailureKind` and `op`.

### Complete inventory of built-in Blood `0.0.25` CI quality gates

All flags and behaviors below were verified directly against `blood 0.0.25` CLI help (`blood <verb> -h`), `blood guide {testing,perf,traps,upgrading}`, and `anomalyco/blood` `v0.0.25` source:

| Gate | Command / Mechanism | What it catches | Recommended CI cadence for `pcbviz` |
| --- | --- | --- | --- |
| **Type, ownership & effect check** | `blood check` | Type errors, ownership/view escapes, ungranted capabilities, totality violations | **Every PR** (blocking) |
| **Soundness & style lints** | `blood lint` (optional `blood-lint.json` with `{"lexicon": true}`) | Soundness warnings, unnecessary clones/copies (`needless_clone`, `redundant_self_copy`, `dead_provide_arena`, `needless_get_cloned`), naming rules | **Every PR** (blocking) |
| **Dead-code gate** | `blood lint --dead` | Definitions with no live callers (exits `1` on findings). **Empirical check on `pcbviz` today:** currently reports 4 dead definitions / 35 lines (`pcbviz.Pt2`, `pcbviz.Board.net_name`, `pcbviz.find_child_u64`, `pcbviz.Speed.label`). | **Every PR** (blocking once the 4 existing items are cleaned up) |
| **Dev & release test parity** | `blood test` + `blood test --release` | Logic regressions + `-O3` optimizer-exposed bugs (release builds keep overflow checks, `blood guide perf`) | **Every PR** (blocking) |
| **Guard-page allocator** | `blood test --guard` (and `--guard=underflow`) | Out-of-bounds heap reads/writes via guard pages (`BLOOD_RT_GUARD=1`); combines with `--dev` or `--release` (mutually exclusive with `--fuzz` and sanitizers) | **Every PR** or **Nightly** |
| **Sanitizers & memory scrub** | `blood test --asan`, `--tsan`, `--ubsan`; `BLOOD_RT_SCRUB=1` | Memory errors / races / C FFI UB (`compiler/emit/sanitizer.blood`; note `--ubsan` checks C/ObjC companion code only — Blood checks its own arithmetic/bounds). Particularly valuable once `pkg/ui` C FFI or native helpers are linked. | **Nightly** (or PR if fast enough on `pcbviz`) |
| **Deterministic property sweeps** | `blood test --seeds 0:64` + `pkg/verify` (`verify.property`, `verify.compare`, `verify.spec`, `verify.breaks`) | Edge cases in S-expr/KiCad parsing, differential agreement across `pcbviz`'s 3 autorouters, state-machine invariants, and fail-first mutation gates | **Every PR** (fast deterministic seed sweep) |
| **Timed VM fuzzing** | `blood test --fuzz 30s` (with `(seed: u64, mut t: std.Tape)` tests) | Deep randomized search with automatic shrinking and reproducible `bt1_` replay tokens (`blood test --replay TOKEN`, `--trace`) | **Nightly** (upload any `bt1_` replay tokens in summary/artifacts) |
| **Deterministic alloc/step budgets** | `@budget(max_steps: .., max_heap_allocs: .., max_buffer_copies: ..)` on private test wrappers | Hot-path allocation or buffer-copy regressions (traps with `heap_budget_exceeded` / `buffer_copy_budget_exceeded` in `blood test`; hardware-independent, zero CI flakiness!) | **Every PR** (runs inside `blood test`) |
| **Microbenchmarks & profiling** | `blood bench --compare REF` / `blood profile ENTRY --alloc --compare TAG` | Throughput regressions (`bench_*` fns; exits `2` on `profile --compare` if instructions/allocs/copies rise; note `v0.0.26` makes `bench --compare` exit `1` on 0 hits) | **Nightly / informational** (wall-clock timing is noisy on shared runners; prefer `@budget` for blocking PR gates) |

### Recommended phased adoption for `pcbviz`

1. **Immediate PR CI (pinned `blood 0.0.25`, `--frozen`):**
   - `blood check --frozen`
   - `blood lint --frozen`
   - `blood lint --dead --frozen` (after removing/wiring the 4 dead definitions currently in `src/kicad.blood` and `src/main.blood`)
   - `blood test --frozen` and `blood test --release --frozen`
   - `blood build pcbviz.web --emit cdylib --target wasm32-unknown-unknown -o dist/surface.wasm` (once the web package is split out per `pcbviz#3`)
2. **Next PR / test-suite enrichment:**
   - Add `test_deps: [Dep { name: "verify", source: .Blood }]` to `package.blood`.
   - Add `verify.property` tests for `sexpr`/`kicad` parsing and `verify.compare` / `verify.breaks` fail-first mutation gates for the autorouter (`src/router.blood`), plus `@budget(max_heap_allocs: ..)` test wrappers on hot routing/rendering paths.
   - Run `blood test --seeds 0:64` on PRs.
3. **Nightly CI (`.github/workflows/blood-canary.yml` + extended checks):**
   - Latest-Blood canary (`install.sh --version latest`, `BLOOD_TOOLCHAIN=local`, `blood pkg update`, `blood rewrite --to` preview, full check/lint/test/WASM build, deduplicated `blood-canary` issue).
   - Extended safety/fuzzing on pinned `0.0.25`: `blood test --guard`, `BLOOD_RT_SCRUB=1 blood test --asan`, and `blood test --fuzz 30s` (once tape-based tests exist).

---

## Primary Sources

- Local `blood 0.0.25` CLI help (`blood --help-all`, `blood test -h`, `blood lint -h`, `blood build -h`, `blood profile -h`, `blood bench -h`, `blood update -h`, `blood toolchain -h`, `blood pkg -h`, `blood rewrite -h`).
- Local `blood 0.0.25` built-in guides (`blood guide testing`, `blood guide upgrading`, `blood guide perf`, `blood guide traps`, `blood guide packages`).
- `anomalyco/blood` GitHub Releases (`v0.0.22`–`v0.0.26`): <https://github.com/anomalyco/blood/releases> and [`v0.0.26` `UPGRADE.md`](https://github.com/anomalyco/blood/releases/download/v0.0.26/UPGRADE.md).
- Blood stable update manifest: <https://anoma.ly/release/blood/cli/stable.json>.
- Official POSIX installer: [`tools/install/install.sh`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/tools/install/install.sh).
- Blood compiler CLI & codegen source (`v0.0.25`):
  - [`compiler/drive/cli_parse.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/compiler/drive/cli_parse.blood)
  - [`compiler/emit/cc/flags.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/compiler/emit/cc/flags.blood)
  - [`compiler/emit/cc.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/compiler/emit/cc.blood)
  - [`compiler/emit/sanitizer.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/compiler/emit/sanitizer.blood)
  - [`compiler/drive/profile/profdata.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/compiler/drive/profile/profdata.blood)
- Blood verification library (`v0.0.25`):
  - [`pkg/verify/README.md`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/pkg/verify/README.md)
  - [`pkg/verify/break_gate.blood`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/pkg/verify/break_gate.blood)
- Blood runtime & std defaults (`v0.0.25`): [`docs/blood-defaults.md`](https://raw.githubusercontent.com/anomalyco/blood/v0.0.25/docs/blood-defaults.md).
- Sibling research note: `docs/research/github-actions-blood-wasm.md` (`domesticmouse/pcbviz#3`).
