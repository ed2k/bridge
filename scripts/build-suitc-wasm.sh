#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SUITC_DIR="${SUITC_DIR:-$REPO_ROOT/../SuitC}"
OUT_DIR="$REPO_ROOT/web/assets/suitc"

if ! command -v emcc >/dev/null 2>&1; then
  if [ -f "$HOME/emsdk/emsdk_env.sh" ]; then
    # shellcheck disable=SC1091
    source "$HOME/emsdk/emsdk_env.sh" >/dev/null
  fi
fi

if ! command -v emcc >/dev/null 2>&1; then
  echo "Error: emcc not found in PATH and \$HOME/emsdk/emsdk_env.sh is unavailable." >&2
  exit 1
fi

if [ ! -f "$SUITC_DIR/src/suitc.c" ]; then
  echo "Error: SuitC source not found at $SUITC_DIR/src/suitc.c" >&2
  exit 1
fi

TMPDIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMPDIR"
}
trap cleanup EXIT

cp "$SUITC_DIR"/src/*.c "$SUITC_DIR"/src/*.h "$TMPDIR/"

# Generate extern.h from global.h, matching SuitC/src/Makefile
sed '/^[cCdils]/s/^/extern /' "$TMPDIR/global.h" > "$TMPDIR/extern.h"

# Patch pool sizes in temp header.h for WASM32 linear memory
python3 - "$TMPDIR/header.h" <<'PY'
import re
import sys
from pathlib import Path

header_path = Path(sys.argv[1])
text = header_path.read_text(encoding="utf-8")

replacements = {
    "NINDICES": "4000000L",
    "NNODES": "2000000L",
    "NQUIRKS": "2000000L",
}

for name, value in replacements.items():
    pattern = rf"^(#define\s+{name}\s+).*$"
    text, count = re.subn(pattern, rf"\g<1>{value}", text, count=1, flags=re.MULTILINE)
    if count != 1:
        raise SystemExit(f"Failed to patch {name} in {header_path}")

header_path.write_text(text, encoding="utf-8")
PY

mkdir -p "$OUT_DIR"

emcc -O3 \
  -std=c99 \
  -DBLANK=NO \
  -DSUITCAPP=NO \
  -sMODULARIZE=1 \
  -sEXPORT_NAME=createSuitCModule \
  -sENVIRONMENT=web,worker,node \
  -sINVOKE_RUN=0 \
  -sINCOMING_MODULE_JS_API=ENVIRONMENT,arguments,instantiateWasm,locateFile,noExitRuntime,noInitialRun,onAbort,onExit,onRuntimeInitialized,postRun,preInit,preRun,print,printErr,setStatus,thisProgram,wasm,wasmBinary \
  -sEXPORTED_RUNTIME_METHODS=callMain \
  -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=134217728 \
  -sMAXIMUM_MEMORY=1073741824 \
  -sSTACK_SIZE=8388608 \
  -sEXIT_RUNTIME=1 \
  -lm \
  "$TMPDIR"/*.c \
  -o "$OUT_DIR/suitc_web_wasm.js"

echo "Built $OUT_DIR/suitc_web_wasm.js and $OUT_DIR/suitc_web_wasm.wasm"
