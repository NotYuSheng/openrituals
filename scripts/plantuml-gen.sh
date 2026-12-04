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
  # No passwd entry for this uid, so give Java a home inside the container; otherwise it writes
  # a font cache to "?/.java" in the mounted folder.
  docker run --rm -u "$(id -u):$(id -g)" -e JAVA_TOOL_OPTIONS=-Duser.home=/tmp \
    -v "$dir":/data plantuml/plantuml:latest -tpng "/data/$name"
  echo "rendered ${f%.puml}.png"
done
