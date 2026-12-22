#!/bin/sh
# Everything CI checks: CI runs this script, and so does the pre-push hook (.githooks/pre-push).
# ruff and mypy must be the versions pinned in requirements-dev.txt: a newer one can bring new rules and fail CI.
# The nginx test and the browser tests (e2e.sh) need Docker. E2E=0 leaves the browser tests out; CI runs them
# in a job of their own.
# Usage: sh check.sh [unittest options, such as -v]
set -e
cd "$(dirname "$0")"
for tool in ruff mypy; do
  want=$(sed -n "s/^$tool==//p" requirements-dev.txt)
  have=$($tool --version 2>/dev/null | awk '{print $2}')
  if [ "$have" != "$want" ]; then
    echo "$tool $want is needed, found ${have:-none}. Run: pip install -r requirements-dev.txt"
    exit 1
  fi
done
ruff check .
ruff format --check .
mypy
[ -d node_modules ] || { echo "Prettier and ESLint are missing. Run: npm ci"; exit 1; }
npx --no-install prettier --check site lint-js.js
node lint-js.js
for script in install.sh local-tls.sh tune-board.sh nginx-site.sh e2e.sh check.sh; do sh -n "$script"; done
if command -v shellcheck >/dev/null; then
  shellcheck -s sh install.sh local-tls.sh tune-board.sh nginx-site.sh e2e.sh check.sh
else
  echo "shellcheck not found: the shell scripts were only checked for syntax (CI runs shellcheck)."
fi
"${PYTHON:-python3}" -m unittest discover -s tests "$@"
if [ "${E2E:-1}" != 0 ]; then
  command -v docker >/dev/null || { echo "The browser tests need Docker (or run with E2E=0, CI still runs them)."; exit 1; }
  sh e2e.sh "$@"
fi
