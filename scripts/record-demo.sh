#!/usr/bin/env bash
#
# Records the README's tour GIF end to end: scripts/record-demo.mjs drives the app in Playwright
# and records a WebM, then ffmpeg encodes an optimised GIF.
#
# Prerequisites:
#   - the dev stack with the sample team is up (README → Quick start)
#   - playwright-core:  npm i --no-save --prefix /tmp/ui-audit playwright-core
#                       and its video encoder:  node /tmp/ui-audit/node_modules/playwright-core/cli.js install ffmpeg
#   - ffmpeg on PATH:   sudo apt install ffmpeg   (gifsicle optional, for DEMO_LOSSY)
#
# Usage:
#   NODE_PATH=/tmp/ui-audit/node_modules DEMO_USER=jordan DEMO_PASSWORD=… \
#     CHROME_PATH=/path/to/chrome scripts/record-demo.sh docs/readme/tour.gif
#   DEMO_ENCODE_ONLY=1 scripts/record-demo.sh docs/readme/tour.gif   (re-encode the last take)
#
# Size knobs (GitHub shows README GIFs up to about 10 MB):
#   DEMO_WIDTH (960)  DEMO_FPS (10)  DEMO_COLORS (128)  DEMO_LOSSY (0; gifsicle --lossy level)
#   DEMO_SPEED (1.5; playback speed)
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:-$REPO_ROOT/docs/readme/tour.gif}"
VIDEO_DIR="${DEMO_VIDEO_DIR:-${TMPDIR:-/tmp}/openrituals-demo}"
WIDTH="${DEMO_WIDTH:-960}"
FPS="${DEMO_FPS:-10}"
MAX_COLORS="${DEMO_COLORS:-128}"
# Playback speed: 1.5 plays the tour half as fast again, so it keeps moving.
SPEED="${DEMO_SPEED:-1.5}"
LOSSY="${DEMO_LOSSY:-0}"

command -v ffmpeg >/dev/null || { echo "error: ffmpeg not found (sudo apt install ffmpeg)" >&2; exit 1; }
if [ "$LOSSY" != "0" ]; then
  command -v gifsicle >/dev/null || { echo "error: DEMO_LOSSY needs gifsicle" >&2; exit 1; }
fi

if [ "${DEMO_ENCODE_ONLY:-0}" != "1" ]; then
  echo "==> Recording the tour (Playwright)"
  node "$REPO_ROOT/scripts/record-demo.mjs" "$VIDEO_DIR"
fi

# The newest take; portable (no GNU find), and never fatal so the error below can explain.
WEBM="$(ls -t "$VIDEO_DIR"/*.webm 2>/dev/null | head -1 || true)"
[ -n "$WEBM" ] || { echo "error: no recording under $VIDEO_DIR" >&2; exit 1; }
echo "==> Encoding $WEBM (${WIDTH}px, ${FPS} fps, ${MAX_COLORS} colours, ${SPEED}x)"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
PALETTE="$WORK/palette.png"
FILTERS="setpts=PTS/${SPEED},fps=${FPS},scale=${WIDTH}:-1:flags=lanczos"
# Two passes: a palette tuned to this recording, then applied. stats_mode=full keeps colours
# that are on screen only briefly; dither=none keeps flat UI panels identical between frames,
# which GIF's frame diffing (diff_mode=rectangle) then skips.
ffmpeg -v error -y -i "$WEBM" -vf "${FILTERS},palettegen=max_colors=${MAX_COLORS}:stats_mode=full" "$PALETTE"
ffmpeg -v error -y -i "$WEBM" -i "$PALETTE" \
  -lavfi "${FILTERS}[x];[x][1:v]paletteuse=dither=none:diff_mode=rectangle" -loop 0 "$OUT"

if [ "$LOSSY" != "0" ]; then
  echo "==> gifsicle -O3 --lossy=${LOSSY}"
  gifsicle -O3 --lossy="$LOSSY" -b "$OUT"
fi

echo "==> Wrote $OUT ($(du -h "$OUT" | cut -f1))"
