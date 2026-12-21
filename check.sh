#!/bin/sh
# Everything CI checks, in the same order: CI runs this script, and so does the pre-push hook (.githooks/pre-push).
# ruff must be the version pinned in requirements-dev.txt: a newer one can bring new rules and fail CI.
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
"${PYTHON:-python3}" -m unittest discover -s tests "$@"
