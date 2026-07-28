#!/usr/bin/env bash
set -euo pipefail

rust_version="1.85.1"
ripgrep_commit="4649aa9700619f94cf9c66876e9549d83420e16c"
source_date_epoch="1725848100"
package_root="$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")"
output="${1:-$package_root/src/runtime/fixtures/ripgrep.wasm}"
notices="${2:-$package_root/public/THIRD_PARTY_NOTICES.txt}"
work="$(mktemp -d "${TMPDIR:-/tmp}/opencode-ripgrep-wasi.XXXXXX")"
trap 'rm -rf "$work"' EXIT

if ! command -v rustup >/dev/null || ! command -v cargo >/dev/null; then
  printf '%s\n' "rustup and Cargo are required to rebuild ripgrep WASI" >&2
  exit 1
fi
if [[ "$(RUSTUP_TOOLCHAIN="$rust_version" rustc --version)" != "rustc 1.85.1 (4eb161250 2025-03-15)" ]]; then
  printf '%s\n' "Rust $rust_version is required to rebuild ripgrep WASI" >&2
  exit 1
fi
if [[ "$(rustup target list --toolchain "$rust_version" --installed)" != *"wasm32-wasip1"* ]]; then
  printf '%s\n' "The wasm32-wasip1 target for Rust $rust_version is required" >&2
  exit 1
fi

git init --quiet "$work/source"
git -C "$work/source" remote add origin https://github.com/BurntSushi/ripgrep.git
git -C "$work/source" fetch --quiet --depth 1 origin "$ripgrep_commit"
git -C "$work/source" checkout --quiet --detach FETCH_HEAD
if [[ "$(git -C "$work/source" rev-parse HEAD)" != "$ripgrep_commit" ]]; then
  printf '%s\n' "Fetched ripgrep commit does not match the pin" >&2
  exit 1
fi

cargo_path="${CARGO_HOME:-$HOME/.cargo}"
cargo_root="$(realpath "$cargo_path")"
source_path="$work/source"
source_root="$(realpath "$source_path")"
rustflags=(
  "--remap-path-prefix=$source_path=/source/ripgrep"
  "--remap-path-prefix=$cargo_path=/source/cargo"
)
if [[ "$source_root" != "$source_path" ]]; then
  rustflags+=("--remap-path-prefix=$source_root=/source/ripgrep")
fi
if [[ "$cargo_root" != "$cargo_path" ]]; then
  rustflags+=("--remap-path-prefix=$cargo_root=/source/cargo")
fi
rustflags+=("-C" "link-arg=--max-memory=268435456")
encoded_rustflags="$(IFS=$'\x1f'; printf '%s' "${rustflags[*]}")"
LC_ALL=C \
TZ=UTC \
SOURCE_DATE_EPOCH="$source_date_epoch" \
RUSTUP_TOOLCHAIN="$rust_version" \
CARGO_INCREMENTAL=0 \
CARGO_TARGET_DIR="$work/target" \
CARGO_ENCODED_RUSTFLAGS="$encoded_rustflags" \
  cargo build \
    --manifest-path "$work/source/Cargo.toml" \
    --locked \
    --profile release-lto \
    --target wasm32-wasip1 \
    --bin rg

install -m 0644 "$work/target/wasm32-wasip1/release-lto/rg.wasm" "$output"
RUSTUP_TOOLCHAIN="$rust_version" cargo metadata \
  --manifest-path "$work/source/Cargo.toml" \
  --locked \
  --format-version 1 \
  > "$work/metadata.json"
rust_doc="$(RUSTUP_TOOLCHAIN="$rust_version" rustc --print sysroot)/share/doc/rust"
bun "$package_root/script/build-ripgrep-notices.ts" \
  "$work/metadata.json" \
  "$rust_doc" \
  "$package_root/node_modules/@bjorn3/browser_wasi_shim" \
  "$notices"
printf 'Generated %s (%s bytes)\n' "$output" "$(wc -c < "$output" | tr -d ' ')"
