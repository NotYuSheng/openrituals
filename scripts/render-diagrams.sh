#!/usr/bin/env bash
# Renders the diagrams (docs/*.puml) to SVG next to each source (#198).
#
#   scripts/render-diagrams.sh           render
#   scripts/render-diagrams.sh --check   fail if a committed SVG doesn't match its .puml (CI)
#
# A pinned PlantUML image, so no Java is needed and every machine draws the same SVG. The
# diagrams use the C4 library bundled inside PlantUML (!include <C4/...>), and the container
# runs with no network, so rendering never fetches anything.
set -euo pipefail

IMAGE="plantuml/plantuml:1.2025.4"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$ROOT/docs"

render() {
  local out="$1"
  docker run --rm --network none -u "$(id -u):$(id -g)" -e JAVA_TOOL_OPTIONS=-Duser.home=/tmp \
    -v "$out:/w" "$IMAGE" -tsvg '/w/*.puml' >/dev/null
}

if [[ "${1:-}" == "--check" ]]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  cp "$DIR"/*.puml "$tmp"/
  chmod a+rwx "$tmp"
  render "$tmp"
  stale=0
  for svg in "$tmp"/*.svg; do
    name="$(basename "$svg")"
    if ! cmp -s "$svg" "$DIR/$name"; then
      echo "stale: docs/$name doesn't match its .puml"
      stale=1
    fi
  done
  # A diagram whose source was renamed or removed mustn't linger.
  for svg in "$DIR"/*.svg; do
    [ -e "$svg" ] || continue
    if [ ! -e "${svg%.svg}.puml" ]; then
      echo "orphaned: docs/$(basename "$svg") has no .puml"
      stale=1
    fi
  done
  if [[ $stale -ne 0 ]]; then
    echo "Run scripts/render-diagrams.sh and commit the SVGs."
    exit 1
  fi
  echo "Diagrams are up to date."
else
  render "$DIR"
  echo "Rendered: $(cd "$DIR" && ls ./*.svg | tr '\n' ' ')"
fi
