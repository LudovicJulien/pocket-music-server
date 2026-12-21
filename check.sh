#!/bin/sh
# Everything CI checks: CI runs this script, and so does the pre-push hook (.githooks/pre-push).
# ruff must be the version pinned in requirements-dev.txt: a newer one can bring new rules and fail CI.
# The nginx test and the browser tests (e2e.sh) need Docker. E2E=0 leaves the browser tests out; CI runs them
# in a job of their own.
# Usage: sh check.sh [unittest options, such as -v]
set -e
cd "$(dirname "$0")"
want=$(sed -n 's/^ruff==//p' requirements-dev.txt)
have=$(ruff --version 2>/dev/null | awk '{print $2}')
if [ "$have" != "$want" ]; then
  echo "ruff $want is needed, found ${have:-none}. Run: pip install -r requirements-dev.txt"
  exit 1
fi
ruff check .
ruff format --check .
sh -n install.sh
sh -n tune-board.sh
sh -n nginx-site.sh
sh -n e2e.sh
"${PYTHON:-python3}" -m unittest discover -s tests "$@"
if [ "${E2E:-1}" != 0 ]; then
  command -v docker >/dev/null || { echo "The browser tests need Docker (or run with E2E=0, CI still runs them)."; exit 1; }
  sh e2e.sh "$@"
fi
