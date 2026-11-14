#!/bin/bash
# Upload stories + reader app to the Espruino ePaper Badge over USB.
# 1. Hold SIDE + BACK buttons together while the badge boots (SYNC MODE screen).
# 2. Plug in USB if needed, then run:  ./tools/upload.sh [port]
# Faster refresh (app + cover only, stories stay): ./tools/upload.sh --app-only [port]
set -euo pipefail
cd "$(dirname "$0")/.."
APP_ONLY=0
if [ "${1:-}" = "--app-only" ]; then APP_ONLY=1; shift; fi

# Keep npm/npx away from the (possibly root-owned) ~/.npm cache.
export NPM_CONFIG_CACHE="${NPM_CONFIG_CACHE:-$PWD/.npm-cache}"

if [ ! -d out ] || [ ! -f out/sb_idx.json ]; then
  echo "out/ missing - packing stories first..."
  node tools/pack.js
fi

PORT="${1:-}"
if [ -z "$PORT" ]; then
  PORT="$(ls /dev/tty.usbmodem* 2>/dev/null | head -n 1 || true)"
  if [ -z "$PORT" ]; then
    PORT="$(ls /dev/cu.usbmodem* 2>/dev/null | head -n 1 || true)"
  fi
fi
if [ -z "$PORT" ]; then
  echo "ERROR: no USB modem port found. Plug in the badge in SYNC MODE and retry,"
  echo "or pass the port explicitly: ./tools/upload.sh /dev/cu.usbmodemXXXX"
  exit 1
fi
echo "Port: $PORT"

ARGS=()
if [ "$APP_ONLY" = "0" ]; then
  for f in out/sb[0-9]*; do
    name="$(basename "$f")"
    ARGS+=(--storage "$name:$f")
  done
  ARGS+=(--storage "sb_idx.json:out/sb_idx.json")
  ARGS+=(--storage "sb_state.json:out/sb_state.json")
fi
if [ "${WITH_STRIPS:-1}" = "1" ]; then
  for f in out/cover[0-9]*; do
    [ -e "$f" ] || continue
    ARGS+=(--storage "$(basename "$f"):$f")
  done
fi
ARGS+=(--storage ".bootcde:-")

echo "Uploading ${#ARGS[@]} storage args + reader app..."
if [ -x tools/.dl/node_modules/.bin/espruino ]; then
  ESPBIN=tools/.dl/node_modules/.bin/espruino
else
  ESPBIN="npx --yes espruino"
fi
$ESPBIN -p "$PORT" "${ARGS[@]}" "${APP_FILE:-app/storybook.js}"
echo "Done. Press BACK on the badge to start reading."
