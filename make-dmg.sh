#!/bin/bash
# Packs "Ink Bot Lite.app" into dist/Ink-Bot-Lite-<version>-mac.dmg (drag-to-Applications window).
set -e
cd "$(dirname "$0")"
APP="Ink Bot Lite.app"; VER=1.0.0
[ -d "$APP" ] || bash build-app.sh
rm -rf build-dmg && mkdir -p build-dmg dist
cp -R "$APP" build-dmg/
ln -s /Applications build-dmg/Applications
rm -f "dist/Ink-Bot-Lite-$VER-mac.dmg"
hdiutil create -volname "Ink Bot Lite" -srcfolder build-dmg -ov -format UDZO "dist/Ink-Bot-Lite-$VER-mac.dmg" >/dev/null
rm -rf build-dmg
echo "Made $(pwd)/dist/Ink-Bot-Lite-$VER-mac.dmg"
