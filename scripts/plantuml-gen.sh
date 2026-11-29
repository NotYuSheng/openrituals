#!/usr/bin/env bash
# Render PlantUML files to PNG with the official PlantUML image (the C4 library needs a
# recent PlantUML, newer than most distro packages).
# Usage: scripts/plantuml-gen.sh docs/c4-container.puml [more.puml ...]
set -euo pipefail

if [ "$#" -eq 0 ]; then
  echo "usage: $0 <file.puml> [...]" >&2
  exit 1
fi

for f in "$@"; do
  dir=$(cd "$(dirname "$f")" && pwd)
  name=$(basename "$f")
  docker run --rm -u "$(id -u):$(id -g)" -v "$dir":/data plantuml/plantuml:latest -tpng "/data/$name"
  echo "rendered ${f%.puml}.png"
done
