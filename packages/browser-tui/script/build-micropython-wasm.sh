#!/usr/bin/env bash
set -euo pipefail

micropython_commit="e0e9fbb17ed6fd06bb76e266ae554784c9c80804"
emscripten_version="4.0.23"
source_date_epoch="1775481169"
package_root="$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")"
output_mjs="${1:-$package_root/src/runtime/fixtures/micropython.mjs}"
output_wasm="${2:-$package_root/src/runtime/fixtures/micropython.wasm}"
work="$(mktemp -d "${TMPDIR:-/tmp}/opencode-micropython.XXXXXX")"
trap 'rm -rf "$work"' EXIT

if ! command -v emcc >/dev/null; then
  printf '%s\n' "Emscripten $emscripten_version is required to rebuild MicroPython" >&2
  exit 1
fi
emcc_version="$(emcc --version | { IFS= read -r line; printf '%s' "$line"; })"
if [[ "$emcc_version" != "emcc (Emscripten gcc/clang-like replacement + linker emulating GNU ld) $emscripten_version (7a5d93b50f6a3a35e85a0d2fc9e667b8498e6aed)" ]]; then
  printf '%s\n' "Unexpected Emscripten compiler: $emcc_version" >&2
  exit 1
fi

git init --quiet "$work/source"
git -C "$work/source" remote add origin https://github.com/micropython/micropython.git
git -C "$work/source" fetch --quiet --depth 1 origin "$micropython_commit"
git -C "$work/source" checkout --quiet --detach FETCH_HEAD
if [[ "$(git -C "$work/source" rev-parse HEAD)" != "$micropython_commit" ]]; then
  printf '%s\n' "Fetched MicroPython commit does not match the pin" >&2
  exit 1
fi

install -m 0644 "$package_root/script/micropython/Makefile" "$work/source/ports/webassembly/Makefile"
install -m 0644 "$package_root/script/micropython/library.js" "$work/source/ports/webassembly/library.js"
install -m 0644 "$package_root/script/micropython/mphalport.c" "$work/source/ports/webassembly/mphalport.c"
install -m 0644 "$package_root/script/micropython/opencode_main.c" "$work/source/ports/webassembly/opencode_main.c"
mkdir "$work/source/ports/webassembly/variants/opencode"
install -m 0644 "$package_root/script/micropython/manifest.py" "$work/source/ports/webassembly/variants/opencode/manifest.py"
install -m 0644 "$package_root/script/micropython/mpconfigvariant.h" "$work/source/ports/webassembly/variants/opencode/mpconfigvariant.h"
install -m 0644 "$package_root/script/micropython/mpconfigvariant.mk" "$work/source/ports/webassembly/variants/opencode/mpconfigvariant.mk"

LC_ALL=C TZ=UTC SOURCE_DATE_EPOCH="$source_date_epoch" PYTHONHASHSEED=0 \
  make -C "$work/source/ports/webassembly" VARIANT=opencode submodules
LC_ALL=C TZ=UTC SOURCE_DATE_EPOCH="$source_date_epoch" PYTHONHASHSEED=0 \
  make -j"${JOBS:-4}" -C "$work/source/ports/webassembly" VARIANT=opencode

install -m 0644 "$work/source/ports/webassembly/build-opencode/micropython.mjs" "$output_mjs"
install -m 0644 "$work/source/ports/webassembly/build-opencode/micropython.wasm" "$output_wasm"
printf 'Generated %s (%s bytes, sha256 %s)\n' \
  "$output_mjs" \
  "$(wc -c < "$output_mjs" | tr -d ' ')" \
  "$(shasum -a 256 "$output_mjs" | cut -d ' ' -f 1)"
printf 'Generated %s (%s bytes, sha256 %s)\n' \
  "$output_wasm" \
  "$(wc -c < "$output_wasm" | tr -d ' ')" \
  "$(shasum -a 256 "$output_wasm" | cut -d ' ' -f 1)"
