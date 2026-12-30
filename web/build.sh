#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
DIST_DIR="$REPO_ROOT/dist"
LOCK_FILE="$REPO_ROOT/package.lock"

# Ensure blood is on PATH when installed in the default user location.
if ! command -v blood >/dev/null 2>&1 && [[ -x "$HOME/.blood/bin/blood" ]]; then
  export PATH="$HOME/.blood/bin:$PATH"
fi
if ! command -v blood >/dev/null 2>&1; then
  echo "error: 'blood' not found on PATH (and $HOME/.blood/bin/blood is absent)" >&2
  exit 1
fi

# On macOS, Apple's Xcode toolchain does not ship wasm-ld or a wasm32-capable clang.
# Auto-discover Homebrew lld/llvm when BLOOD_WASM_LD or BLOOD_CC is not explicitly set.
if [[ "$(uname -s)" == "Darwin" ]]; then
  if [[ -z "${BLOOD_WASM_LD:-}" ]] && ! command -v wasm-ld >/dev/null 2>&1; then
    for cand in \
      /usr/local/opt/lld@*/bin/wasm-ld \
      /usr/local/opt/lld/bin/wasm-ld \
      /opt/homebrew/opt/lld@*/bin/wasm-ld \
      /opt/homebrew/opt/lld/bin/wasm-ld; do
      if [[ -x "$cand" ]]; then
        BLOOD_WASM_LD="$cand"
      fi
    done
    if [[ -n "${BLOOD_WASM_LD:-}" ]]; then
      export BLOOD_WASM_LD
    fi
  fi
  if [[ -z "${BLOOD_CC:-}" ]]; then
    for cand in \
      /usr/local/opt/llvm@*/bin/clang \
      /usr/local/opt/llvm/bin/clang \
      /opt/homebrew/opt/llvm@*/bin/clang \
      /opt/homebrew/opt/llvm/bin/clang; do
      if [[ -x "$cand" ]]; then
        BLOOD_CC="$cand"
      fi
    done
    if [[ -n "${BLOOD_CC:-}" ]]; then
      export BLOOD_CC
    fi
  fi
fi

# Resolve Blood's BLAKE3-verified local package cache directory.
if [[ -n "${BLOOD_PKG_CACHE:-}" ]]; then
  PKG_CACHE="$BLOOD_PKG_CACHE"
elif [[ -n "${BLOOD_CACHE_DIR:-}" ]]; then
  PKG_CACHE="$BLOOD_CACHE_DIR/v1/pkgs"
elif [[ -d "${XDG_CACHE_HOME:-$HOME/.cache}/blood/v1/pkgs" ]]; then
  PKG_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/blood/v1/pkgs"
elif [[ -d "$HOME/Library/Caches/blood/v1/pkgs" ]]; then
  PKG_CACHE="$HOME/Library/Caches/blood/v1/pkgs"
else
  PKG_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/blood/v1/pkgs"
fi

lock_hash_for() {
  local pkg_name="$1"
  local hash
  hash="$(awk -v target="$pkg_name" '
    /LockedDep[[:space:]]*\{/ { in_dep = 1; name = ""; hash = ""; next }
    in_dep && /^[[:space:]]*\}/ {
      if (name == target && hash != "") {
        print hash
        exit 0
      }
      in_dep = 0
      next
    }
    in_dep && /^[[:space:]]*name:[[:space:]]*"/ {
      line = $0
      sub(/^[[:space:]]*name:[[:space:]]*"/, "", line)
      sub(/".*$/, "", line)
      name = line
      next
    }
    in_dep && /^[[:space:]]*hash:[[:space:]]*"/ {
      line = $0
      sub(/^[[:space:]]*hash:[[:space:]]*"/, "", line)
      sub(/".*$/, "", line)
      sub(/^blake3:/, "", line)
      hash = line
      next
    }
  ' "$LOCK_FILE")"
  if [[ -z "$hash" ]]; then
    echo "error: package '$pkg_name' not found in $LOCK_FILE" >&2
    exit 1
  fi
  printf '%s\n' "$hash"
}

UI_HASH="$(lock_hash_for "ui")"
UI_WEB_HASH="$(lock_hash_for "ui.web")"
UI_DIR="$PKG_CACHE/$UI_HASH"
UI_WEB_DIR="$PKG_CACHE/$UI_WEB_HASH"

if [[ ! -d "$UI_DIR" ]]; then
  echo "error: cached 'ui' package not found at $UI_DIR (run 'blood pkg fetch' first)" >&2
  exit 1
fi
if [[ ! -d "$UI_WEB_DIR" ]]; then
  echo "error: cached 'ui.web' package not found at $UI_WEB_DIR (run 'blood pkg fetch' first)" >&2
  exit 1
fi

STAGE_DIR="$(mktemp -d "$REPO_ROOT/.dist.stage.XXXXXX")"
chmod 0755 "$STAGE_DIR"
BACKUP_DIR=""

cleanup() {
  if [[ -n "${STAGE_DIR:-}" && -d "$STAGE_DIR" ]]; then
    rm -rf "$STAGE_DIR"
  fi
  if [[ -n "${BACKUP_DIR:-}" && -d "$BACKUP_DIR" ]]; then
    if [[ ! -e "$DIST_DIR" ]]; then
      mv "$BACKUP_DIR" "$DIST_DIR" || true
    else
      rm -rf "$BACKUP_DIR"
    fi
  fi
}
trap cleanup EXIT

mkdir -p "$STAGE_DIR/fixtures/kicad"

# 1. Build pcbviz.web WASM cdylib.
BUILD_ARGS=(build pcbviz.web --emit cdylib --target wasm32-unknown-unknown --release)
if [[ "${BLOOD_FROZEN:-1}" != "0" ]]; then
  BUILD_ARGS+=(--frozen)
fi
BUILD_ARGS+=(-o "$STAGE_DIR/surface.wasm")
(cd "$REPO_ROOT" && blood "${BUILD_ARGS[@]}")

# 2. Stage upstream ui WGSL shader and ui.web ES modules from Blood's package cache.
cp "$UI_DIR/linux/shaders.wgsl.inc" "$STAGE_DIR/ui.wgsl"
chmod 0644 "$STAGE_DIR/ui.wgsl"

for js_file in abi.js window.js render.js host.js editor.js trap.js; do
  cp "$UI_WEB_DIR/js/$js_file" "$STAGE_DIR/$js_file"
  chmod 0644 "$STAGE_DIR/$js_file"
done

# 3. Apply local ui.web patches fail-closed (zero fuzz).
shopt -s nullglob
PATCHES=("$REPO_ROOT"/web/patches/*.patch)
if [[ ${#PATCHES[@]} -eq 0 ]]; then
  echo "error: no patches found in $REPO_ROOT/web/patches" >&2
  exit 1
fi
for patch_file in "${PATCHES[@]}"; do
  patch -d "$STAGE_DIR" -p1 -N -t -F 0 -r - -i "$patch_file"
done

# 4. Stage index.html and GitHub Pages .nojekyll marker.
cp "$REPO_ROOT/web/index.html" "$STAGE_DIR/index.html"
chmod 0644 "$STAGE_DIR/index.html"
: > "$STAGE_DIR/.nojekyll"

# 5. Deterministically pre-gzip KiCad .kicad_pcb and sibling .kicad_pro files.
PCB_FILES=("$REPO_ROOT"/fixtures/kicad/*.kicad_pcb)
if [[ ${#PCB_FILES[@]} -eq 0 ]]; then
  echo "error: no .kicad_pcb fixtures found in $REPO_ROOT/fixtures/kicad" >&2
  exit 1
fi
for pcb in "${PCB_FILES[@]}"; do
  base="$(basename -- "$pcb")"
  gzip -n -9 -c "$pcb" > "$STAGE_DIR/fixtures/kicad/$base.gz"
done

PRO_FILES=("$REPO_ROOT"/fixtures/kicad/*.kicad_pro)
for pro in "${PRO_FILES[@]}"; do
  base="$(basename -- "$pro")"
  gzip -n -9 -c "$pro" > "$STAGE_DIR/fixtures/kicad/$base.gz"
done

# 6. Atomically swap the staged bundle into dist/, preserving any prior dist/ on failure.
if [[ -e "$DIST_DIR" ]]; then
  BACKUP_DIR="$(mktemp -d "$REPO_ROOT/.dist.prev.XXXXXX")"
  rmdir "$BACKUP_DIR"
  mv "$DIST_DIR" "$BACKUP_DIR"
fi
mv "$STAGE_DIR" "$DIST_DIR"
STAGE_DIR=""
if [[ -n "$BACKUP_DIR" ]]; then
  rm -rf "$BACKUP_DIR"
  BACKUP_DIR=""
fi

echo "Staged web bundle in $DIST_DIR (${#PCB_FILES[@]} compressed boards)."
