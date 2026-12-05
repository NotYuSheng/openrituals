#!/usr/bin/env bash
# Renders PlantUML files to SVG next to each source, with the same pinned, offline PlantUML image
# as scripts/render-diagrams.sh (#198). Kept for tools that call it with file names; for the
# docs' diagrams, use scripts/render-diagrams.sh (and --check, as CI does).
# Usage: scripts/plantuml-gen.sh docs/c4-container.puml [more.puml ...]
set -euo pipefail

IMAGE="plantuml/plantuml:1.2025.4"
if [ "$#" -eq 0 ]; then
  echo "usage: $0 <file.puml> [...]" >&2
  exit 1
fi

for f in "$@"; do
  dir=$(cd "$(dirname "$f")" && pwd)
  name=$(basename "$f")
  docker run --rm --network none -u "$(id -u):$(id -g)" -e JAVA_TOOL_OPTIONS=-Duser.home=/tmp \
    -v "$dir":/data "$IMAGE" -tsvg "/data/$name" >/dev/null
  echo "rendered ${f%.puml}.svg"
done
