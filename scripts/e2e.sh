#!/bin/sh
# The browser tests (e2e/), in Chromium and WebKit, inside the Playwright Docker image: it has both browsers and the
# libraries they need. Its version, and the playwright package added to it, follow the pin in requirements-dev.txt;
# Docker keeps the result, so only the first run downloads it.
# Usage: sh scripts/e2e.sh [unittest options, such as -v]
set -e
cd "$(dirname "$0")/.."
version=$(sed -n 's/^playwright==//p' requirements-dev.txt)
image="beaglemusic-e2e:$version"
docker build -q -t "$image" - >/dev/null <<DOCKERFILE
FROM mcr.microsoft.com/playwright/python:v$version-noble
RUN pip install --no-cache-dir --break-system-packages playwright==$version
DOCKERFILE
exec docker run --rm --init --ipc=host -v "$PWD:/src:ro" -w /src -e PYTHONDONTWRITEBYTECODE=1 \
  "$image" python3 -m unittest discover -s e2e "$@"
