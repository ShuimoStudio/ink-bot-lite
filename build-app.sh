#!/bin/bash
# Builds "Ink Bot Lite.app" next to this script (macOS 13+, Xcode command line tools).
set -e
cd "$(dirname "$0")"
APP="Ink Bot Lite.app"
# the page reader and small icons shared with the InkRelay extension: ./ext in the public source, .. on the author's Mac
if [ -d ext ]; then EXT=ext; else EXT=..; fi

rm -rf build "$APP" "Ink Bot.app" "Cyrabit Agent.app"
mkdir -p build/AppIcon.iconset "$APP/Contents/MacOS" "$APP/Contents/Resources/web"

swiftc -O -swift-version 5 main.swift -o "$APP/Contents/MacOS/InkBotLite" \
  -framework AppKit -framework WebKit -framework UniformTypeIdentifiers \
  -framework AVFoundation -framework NaturalLanguage -framework Security -framework MediaPlayer

cp ui/index.html ui/style.css ui/app.js ui/face.js ui/games.js ui/games-play.js ui/busic.html ui/qm.js ui/vinyl-noise.mp3 "$APP/Contents/Resources/web/"
cp "$EXT/content.js" "$EXT/icon16.png" "$EXT/icon48.png" "$EXT/icon128.png" "$APP/Contents/Resources/web/"

# app icon from icon.png (1024 x 1024)
for s in 16 32 128 256 512; do
  sips -z $s $s icon.png --out "build/AppIcon.iconset/icon_${s}x${s}.png" >/dev/null
  d=$((s * 2)); sips -z $d $d icon.png --out "build/AppIcon.iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns build/AppIcon.iconset -o "$APP/Contents/Resources/AppIcon.icns"

cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Ink Bot Lite</string>
  <key>CFBundleDisplayName</key><string>Ink Bot Lite</string>
  <key>CFBundleIdentifier</key><string>com.inkrelay.desktop</string>
  <key>CFBundleExecutable</key><string>InkBotLite</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>NSMicrophoneUsageDescription</key><string>Busic Player records from the microphone when you press REC.</string>
  <key>NSHumanReadableCopyright</key><string>© 2026 shuimo.com · MIT License</string>
  <key>CFBundleShortVersionString</key><string>1.0.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST

codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || true
rm -rf build
echo "Built $(pwd)/$APP"
