#!/usr/bin/env bash
set -euo pipefail
# Node resolves ESM paths physically; use the real checkout path on macOS (/tmp is a symlink).
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
pin="fc91b97e2ee88eae6b9d4e24c6d74ef522c1ec4c"
mode="${1:-}"
if [[ $# -gt 1 || ( -n "$mode" && "$mode" != "--production" && "$mode" != "--candidate-119" ) ]]; then
  printf '%s\n' 'Usage: bash scripts/build-apex4-native-pullback-mac.sh [--production|--candidate-119]' >&2
  exit 1
fi
work="$(mktemp -d "${TMPDIR:-/tmp}/apex-native.XXXXXX")"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/pinned/lease"
if [[ -n "${XAUCLOUD_REPO:-}" ]]; then
  source_repo="$XAUCLOUD_REPO"
elif git -C "$HOME/XauAI-Sniper" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  source_repo="$HOME/XauAI-Sniper"
else
  source_repo="$work/xaucloud"
  git init -q "$source_repo"
  git -C "$source_repo" remote add origin "${XAUCLOUD_GIT_URL:-https://github.com/Lamarrsdrip/XauAI-Sniper.git}"
fi
if ! git -C "$source_repo" cat-file -e "$pin^{commit}" 2>/dev/null; then
  git -C "$source_repo" fetch --depth=1 origin "$pin"
fi
for name in XauCloud.mq5 lease/XauCloudLeaseClient.mqh lease/XauCloudLeaseCrypto.mqh lease/XauCloudLeaseSha256.mqh; do
  git -C "$source_repo" show "$pin:backend/ea_code/$name" > "$work/pinned/$name"
done
if [[ "$mode" == "--candidate-119" ]]; then
  # Never overwrite or advertise the currently approved release.
  dest="${APEX_COMPILE_OUTPUT_DIR:-$HOME/Downloads/Apex-4.119-Candidate}"
  mkdir -p "$dest"
  if [[ -e "$dest/Apex-V4.119-Candidate.ex5" ]]; then
    printf '%s\n' 'Candidate already exists; use a new output directory.' >&2
    exit 1
  fi
  node "$root/scripts/build-apex-v4-119.mjs" "$work/pinned" "$work/generated"
  APEX_COMPILE_OUTPUT_DIR="$work/compiled" APEX_COMPILE_SOURCE="$work/generated/Apex-V4.mq5" \
    bash "$root/scripts/compile-apex4-mac.sh"
  mkdir -p "$dest/Source"
  cp -R "$work/generated/." "$dest/Source/"
  cp "$work/compiled/Apex-V4.ex5" "$dest/Apex-V4.119-Candidate.ex5"
  cp "$work/compiled/Apex-V4.compile.log" "$dest/Apex-V4.119-Candidate.compile.log"
  (cd "$dest" && shasum -a 256 Apex-V4.119-Candidate.ex5 Apex-V4.119-Candidate.compile.log Source/Apex-V4.source.json > Apex-V4.119-Candidate.sha256)
  printf 'Unpublished v4.119 candidate compiled in %s\n' "$dest"
  exit 0
fi
if [[ "$mode" == "--production" ]]; then
  # Production = Apex V4.118: V4.116 (the verified 4.115 build plus STRONG + 3 blocks pullbacks and the
  # dashboard stop loss) plus the XauCloud 6.30.1 entry gates (flat H1, choppy Monday, weak BUY).
  node "$root/scripts/build-apex-v4-118.mjs" "$work/pinned" "$work/generated"
  APEX_COMPILE_OUTPUT_DIR="$work/compiled" APEX_COMPILE_SOURCE="$work/generated/Apex-V4.mq5" \
    bash "$root/scripts/compile-apex4-mac.sh"
  dest="${APEX_COMPILE_OUTPUT_DIR:-$HOME/Downloads}"
  mkdir -p "$dest/Apex-V4-Source/lease"
  cp "$work/generated/"*.mq5 "$work/generated/"*.mqh "$work/generated/Apex-V4.source.json" "$dest/Apex-V4-Source/"
  cp "$work/generated/lease/"*.mqh "$dest/Apex-V4-Source/lease/"
  cp "$work/compiled/Apex-V4.ex5" "$work/compiled/Apex-V4.compile.log" "$dest/"
  (
    cd "$dest"
    shasum -a 256 Apex-V4.ex5 Apex-V4.compile.log Apex-V4-Source/Apex-V4.source.json > Apex-V4.sha256
  )
  printf 'Apex V4 compiled in %s\nSource and includes: %s\n' "$dest" "$dest/Apex-V4-Source"
  exit 0
fi
node "$root/scripts/build-apex4-native-basket.mjs" "$work/pinned" "$work/generated"
# Preserve the editable source and its includes before the temporary build is removed.
dest="${APEX_COMPILE_OUTPUT_DIR:-$HOME/Downloads}"
mkdir -p "$dest"
bundle="$(mktemp -d "$dest/Apex4-native-source.XXXXXX")"
cp "$work/generated/XauCloud-Apex-v4-NativeBasket-TESTER.mq5" "$work/generated/Apex4-NativeBasket-Tester.mqh" "$work/generated/Apex4-M10-Observer-Safety.mqh" "$bundle/"
cp -R "$work/generated/lease" "$bundle/lease"
printf 'MQ5 source and includes: %s\n' "$bundle"
APEX_COMPILE_OUTPUT_DIR="${APEX_COMPILE_OUTPUT_DIR:-$HOME/Downloads}" \
APEX_COMPILE_SOURCE="$work/generated/XauCloud-Apex-v4-NativeBasket-TESTER.mq5" \
bash "$root/scripts/compile-apex4-mac.sh"
printf '%s\n' 'Use the checksum-stamped EX5 from Downloads in the MT5 Strategy Tester. Native pullbacks require no backend, license, or replay CSV.'
