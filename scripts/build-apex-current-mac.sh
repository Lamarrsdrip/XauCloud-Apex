#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
repo="${1:?Provide the local XauAI-Sniper repository path}"
git -C "$repo" fetch origin refs/heads/main
sha="$(git -C "$repo" rev-parse FETCH_HEAD)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
git -C "$repo" archive "$sha" backend/ea_code | tar -x -C "$work"
out="$(mktemp -d "$HOME/Downloads/Apex-candidate.XXXXXX")"
node "$root/scripts/build-apex-current.mjs" "$work/backend/ea_code" "$work/src" "$sha"
APEX_COMPILE_SOURCE="$work/src/Apex-V4.mq5" APEX_COMPILE_OUTPUT_DIR="$out" bash "$root/scripts/compile-apex4-mac.sh"
cp "$work/src/Apex-V4.source.json" "$out/"
shasum -a 256 "$out/Apex-V4.ex5" > "$out/Apex-V4.ex5.sha256"
