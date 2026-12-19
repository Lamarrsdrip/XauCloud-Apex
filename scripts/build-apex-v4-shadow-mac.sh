#!/usr/bin/env bash
# Builds Apex V4 Shadow (Strategy Tester only) from the pinned XauCloud
# sources: regenerate and verify production 4.115, apply the shadow hooks,
# compile with MetaEditor under Wine and copy the results to ~/Downloads
# (or APEX_COMPILE_OUTPUT_DIR). Optional: --outlook-replay, --install
# (also copies Apex-V4-Shadow.ex5 into the Mac MT5 MQL5/Experts folder).
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
pin="fc91b97e2ee88eae6b9d4e24c6d74ef522c1ec4c"
outlook=""
install=0
for arg in "$@"; do
  case "$arg" in
    --outlook-replay) outlook="--outlook-replay" ;;
    --install) install=1 ;;
    *) printf '%s\n' 'Usage: bash scripts/build-apex-v4-shadow-mac.sh [--outlook-replay] [--install]' >&2; exit 1 ;;
  esac
done
work="$(mktemp -d "${TMPDIR:-/tmp}/apex-shadow.XXXXXX")"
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
node "$root/scripts/build-apex-v4-shadow.mjs" "$work/pinned" "$work/generated" $outlook
APEX_COMPILE_OUTPUT_DIR="$work/compiled" APEX_COMPILE_SOURCE="$work/generated/Apex-V4-Shadow.mq5" \
  bash "$root/scripts/compile-apex4-mac.sh"
dest="${APEX_COMPILE_OUTPUT_DIR:-$HOME/Downloads}"
mkdir -p "$dest/Apex-V4-Shadow-Source/lease"
cp "$work/generated/"*.mq5 "$work/generated/"*.mqh "$work/generated/Apex-V4-Shadow.source.json" "$dest/Apex-V4-Shadow-Source/"
cp "$work/generated/lease/"*.mqh "$dest/Apex-V4-Shadow-Source/lease/"
cp "$work/compiled/Apex-V4-Shadow.ex5" "$work/compiled/Apex-V4-Shadow.compile.log" "$dest/"
(
  cd "$dest"
  shasum -a 256 Apex-V4-Shadow.ex5 Apex-V4-Shadow.compile.log Apex-V4-Shadow-Source/Apex-V4-Shadow.source.json > Apex-V4-Shadow.sha256
)
printf 'Apex V4 Shadow compiled in %s\nSource and includes: %s\n' "$dest" "$dest/Apex-V4-Shadow-Source"
if [[ "$install" == 1 ]]; then
  prefix="${APEX_MT5_PREFIX:-$HOME/Library/Application Support/net.metaquotes.wine.metatrader5}"
  experts="${APEX_MT5_EXPERTS_DIR:-$prefix/drive_c/Program Files/MetaTrader 5/MQL5/Experts}"
  [[ -d "$experts" ]] || { printf 'MT5 Experts folder not found: %s\n' "$experts" >&2; exit 1; }
  cp "$dest/Apex-V4-Shadow.ex5" "$experts/Apex-V4-Shadow.ex5"
  printf 'Installed %s\n' "$experts/Apex-V4-Shadow.ex5"
fi
