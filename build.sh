#!/usr/bin/env bash
# Builds the Chrome extension and the userscript from src/.
# Usage: ./build.sh   (bump the version in extension/manifest.json and userscript-header.txt first)
set -euo pipefail
cd "$(dirname "$0")"
VERSION=$(python3 -c "import json;print(json.load(open('extension/manifest.json'))['version'])")
mkdir -p dist
{ echo "/* IO Domain Allowlist Tools v$VERSION by Aditya Anmol */"; cat src/bulk-add.js; } > extension/content.js
cp src/editor-check.js extension/editor-check.js
{ cat userscript-header.txt; cat src/bulk-add.js src/editor-check.js; } > dist/io-domain-allowlist-tools.user.js
rm -f dist/io-domain-allowlist-tools-extension.zip
(cd extension && zip -qr ../dist/io-domain-allowlist-tools-extension.zip .)
echo "Built v$VERSION -> dist/"
