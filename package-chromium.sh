#!/usr/bin/env bash
# Builds a Chrome Web Store / Chromium upload ZIP with manifest.json at archive root.
# Only runtime files are included — no docs, screenshots, dev helpers or .git.
set -euo pipefail
cd "$(dirname "$0")"

VERSION=$(python3 -c 'import json; print(json.load(open("manifest.json"))["version"])')
OUT="${1:-web-ext-artifacts/quickactions-for-proxmox-chromium-${VERSION}.zip}"

mkdir -p "$(dirname "$OUT")"
rm -f "$OUT"

zip -r -q "$OUT" \
  manifest.json \
  background.js \
  popup.html popup.css popup.js \
  options.html options.css options.js \
  icons.js icons

echo "$OUT"
unzip -l "$OUT"
