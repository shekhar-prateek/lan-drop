#!/usr/bin/env bash
# Copies the shared app (src/) into the Chrome extension and the web version.
# Run after editing anything in src/.
set -euo pipefail
cd "$(dirname "$0")"
for d in extension web; do
  rm -rf "$d/vendor"
  cp -R src/vendor "$d/"
  cp src/app.js src/app.css "$d/"
  # Keep a config.js you've customised in place; seed it otherwise.
  [ -f "$d/config.js" ] || cp src/config.js "$d/"
done
cp src/app.html extension/app.html
cp src/app.html web/index.html
cp extension/icons/icon128.png web/icon.png
cp extension/icons/icon128.png extension/icon.png
echo "Built extension/ and web/"
