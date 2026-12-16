#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/pin.ts
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
app="$build/iphone-use.app"
destination="/Applications/iphone-use.app"
previous="$destination"
legacy="/Applications/iPhone Use.app"
if [[ ! -e "$destination" && -e "$legacy" ]]; then previous="$legacy"; fi
if [[ -e "$previous" ]]; then
  [[ "$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$previous/Contents/Info.plist")" = local.iphone-use.panel ]] || exit 1
  if pgrep -x iPhoneUse >/dev/null; then echo "Quit iphone-use before rebuilding."; exit 1; fi
fi
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$build/Icon.iconset"
cp native/Info.plist "$app/Contents/"
# Finder launches do not inherit the shell's version manager.
for tool in node appium codex idevice_id; do
  path=$(command -v "$tool") || { echo "Missing $tool" >&2; exit 1; }
  dirname "$path"
done > "$app/Contents/Resources/runtime-paths"
cp -R lib skills package.json bridge.ts tests/sample.wav "$app/Contents/Resources/"
swiftc -swift-version 5 -O native/*.swift -o "$app/Contents/MacOS/iPhoneUse"
swift scripts/icon.swift "$build/Icon.iconset"
iconutil -c icns "$build/Icon.iconset" -o "$app/Contents/Resources/iPhoneUse.icns"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
if [[ -e "$previous" ]]; then mv "$previous" "$build/old.app"; fi
if ! mv "$app" "$destination"; then
  if [[ -e "$build/old.app" ]]; then mv "$build/old.app" "$previous"; fi
  exit 1
fi
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$destination"
echo "Installed $destination"
