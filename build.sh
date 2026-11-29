#!/usr/bin/env bash
# Copies the shared app (src/) into the Chrome extension.
# Run after editing anything in src/.
set -euo pipefail
cd "$(dirname "$0")"
cp src/app.js src/app.css extension/
cp src/app.html extension/app.html
cp icons/icon128.png extension/icon.png 2>/dev/null || cp extension/icons/icon128.png extension/icon.png
echo "Built extension/"
