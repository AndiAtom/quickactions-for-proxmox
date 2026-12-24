#!/usr/bin/env bash
# Builds a Chrome Web Store / Chromium upload ZIP with a Chromium-clean manifest at archive root.
# The repo manifest.json stays Firefox-compatible (AMO); the staged Chromium manifest drops
# Firefox-only keys and uses only background.service_worker (no MV2-looking background.scripts).
# Only runtime files are included — no docs, screenshots, dev helpers or .git.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$PWD"

VERSION=$(python3 -c 'import json; print(json.load(open("manifest.json"))["version"])')
OUT="${1:-web-ext-artifacts/quickactions-for-proxmox-chromium-${VERSION}.zip}"
case "$OUT" in
  /*) ;;
  *) OUT="$ROOT/$OUT" ;;
esac

mkdir -p "$(dirname "$OUT")"
rm -f "$OUT"

STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT

cp manifest.json background.js popup.html popup.css popup.js \
   options.html options.css options.js icons.js "$STAGE/"
cp -r icons "$STAGE/icons"

python3 - "$STAGE/manifest.json" <<'PY'
import json, sys

path = sys.argv[1]
with open(path, encoding="utf-8") as f:
    manifest = json.load(f)

# Keys Firefox needs that Chromium treats as unrecognized manifest keys.
manifest.pop("browser_specific_settings", None)
manifest.pop("license", None)

# Chromium MV3 only understands service_worker; background.scripts triggers MV2 warnings.
manifest["background"] = {"service_worker": "background.js"}

with open(path, "w", encoding="utf-8") as f:
    json.dump(manifest, f, indent=2, ensure_ascii=False)
    f.write("\n")
PY

(cd "$STAGE" && zip -r -q "$OUT" \
  manifest.json \
  background.js \
  popup.html popup.css popup.js \
  options.html options.css options.js \
  icons.js icons)

echo "$OUT"
unzip -l "$OUT"
