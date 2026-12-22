#!/usr/bin/env bash
# Builds mac/build/Workbench.app, a WKWebView shell around the local daemon.
# With --install, also copies it to /Applications and opens it.
set -euo pipefail

[ "$(uname -s)" = "Darwin" ] || { echo "The Mac app builds on macOS only."; exit 1; }
command -v swiftc >/dev/null || { echo "swiftc not found. Run: xcode-select --install"; exit 1; }

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-4173}"
OUT="$ROOT/mac/build"
APP="$OUT/Workbench.app"
ID="com.workbench.mac"

mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$OUT/icon.iconset"

swiftc -O -swift-version 5 -target "$(uname -m)-apple-macosx14.0" \
  -o "$APP/Contents/MacOS/Workbench" "$ROOT"/mac/Sources/*.swift

for s in 16 32 128 256 512; do
  sips -z $s $s "$ROOT/web/public/icons/icon-512.png" --out "$OUT/icon.iconset/icon_${s}x${s}.png" >/dev/null
  [ $s -eq 512 ] || sips -z $((s * 2)) $((s * 2)) "$ROOT/web/public/icons/icon-512.png" --out "$OUT/icon.iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$OUT/icon.iconset" -o "$APP/Contents/Resources/AppIcon.icns"

PLIST="$APP/Contents/Info.plist"
cp "$ROOT/mac/Info.plist" "$PLIST"
plutil -replace CFBundleIdentifier -string "$ID" "$PLIST"
plutil -replace CFBundleVersion -string "$(git -C "$ROOT" rev-list --count HEAD 2>/dev/null || echo 1)" "$PLIST"
plutil -replace WorkbenchPort -string "$PORT" "$PLIST"
plutil -replace WorkbenchRepo -string "$ROOT" "$PLIST"

# Ad-hoc signatures normally tie macOS permissions to one exact build. Pinning the requirement to the
# bundle id keeps the microphone grant across rebuilds. Set MAC_SIGN_IDENTITY to use a real certificate.
if [ -n "${MAC_SIGN_IDENTITY:-}" ]; then
  codesign --force --sign "$MAC_SIGN_IDENTITY" "$APP"
else
  codesign --force --sign - -r="designated => identifier \"$ID\"" "$APP"
fi
codesign --verify --strict "$APP"
echo "Built $APP"

if [ "${1:-}" = "--install" ]; then
  DEST="/Applications/Workbench.app"
  if [ -e "$DEST" ] && [ "$(plutil -extract CFBundleIdentifier raw "$DEST/Contents/Info.plist" 2>/dev/null)" != "$ID" ]; then
    echo "$DEST is a different app; not replacing it."; exit 1
  fi
  if pkill -x Workbench; then
    while pgrep -x Workbench >/dev/null; do sleep 0.2; done
  fi
  ditto "$APP" "$DEST"
  open "$DEST"
  echo "Installed $DEST"
fi
