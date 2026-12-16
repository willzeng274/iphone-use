#!/bin/bash
# Repackage the existing local XCTest host, preserving the test, entitlements,
# profile, developer identity and application identifier. No provisioning calls.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
root="$HOME/Library/Application Support/iPhone Use"
mkdir -p "$root"
src=( "$HOME"/Library/Developer/Xcode/DerivedData/WebDriverAgent-*/Build/Products/Debug-iphoneos/WebDriverAgentRunner-Runner.app )
if [[ -n "${WDA_RUNNER:-}" ]]; then src=( "$WDA_RUNNER" ); fi
if [[ ${#src[@]} != 1 || ! -d "$src" ]]; then echo 'Expected one locally built WebDriverAgentRunner.' >&2; exit 1; fi
bundle=$(/usr/bin/plutil -extract CFBundleIdentifier raw "$src/Info.plist")
[[ "$bundle" = *.xctrunner ]] || { echo 'Expected an XCTest runner identifier.' >&2; exit 1; }
codesign --verify --strict "$src"
tmp=$(mktemp -d "$root/kap-build.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/Kap/Build" "$tmp/Assets.xcassets/AppIcon.appiconset" "$tmp/compiled"
ditto "$(dirname "$(dirname "$src")")" "$tmp/Kap/Build/Products"
app="$tmp/Kap/Build/Products/Debug-iphoneos/WebDriverAgentRunner-Runner.app"
icons="$tmp/Assets.xcassets/AppIcon.appiconset"
swift scripts/kap-icon.swift assets/kap.png "$icons/Kap.png"
echo '{"images":[{"filename":"Kap.png","idiom":"universal","platform":"ios","size":"1024x1024"}],"info":{"author":"xcode","version":1}}' > "$icons/Contents.json"
echo '{"info":{"author":"xcode","version":1}}' > "$tmp/Assets.xcassets/Contents.json"
xcrun actool --compile "$tmp/compiled" --platform iphoneos --target-device iphone --target-device ipad --minimum-deployment-target 16.0 --app-icon AppIcon --output-partial-info-plist "$tmp/assets.plist" "$tmp/Assets.xcassets" --output-format human-readable-text --warnings --errors
test -s "$tmp/compiled/Assets.car"
ditto "$tmp/compiled" "$app"
plutil -replace CFBundleName -string Kap "$app/Info.plist"
plutil -replace CFBundleDisplayName -string Kap "$app/Info.plist"
plutil -replace CFBundleVersion -string 2 "$app/Info.plist"
codesign -d --extract-certificates="$tmp/leaf" "$src" 2>/dev/null
identity=$(shasum -a 1 "$tmp/leaf0" | cut -d' ' -f1)
codesign -d --entitlements :- "$src" > "$tmp/entitlements.plist" 2>/dev/null
plutil -lint "$tmp/entitlements.plist"
codesign --force --sign "$identity" --entitlements "$tmp/entitlements.plist" --generate-entitlement-der "$app"
codesign --verify --strict --deep "$app"
codesign -d --entitlements :- "$app" 2>/dev/null | cmp - "$tmp/entitlements.plist"
if [[ -e "$root/Kap" ]]; then
  [[ -f "$root/Kap/.iphone-use" ]] || exit 1
  mv "$root/Kap" "$tmp/previous"
fi
touch "$tmp/Kap/.iphone-use"
if ! mv "$tmp/Kap" "$root/Kap"; then
  if [[ -d "$tmp/previous" ]]; then mv "$tmp/previous" "$root/Kap"; fi
  exit 1
fi
if [[ "${1:-}" = --install ]]; then
  if pgrep -x iPhoneUse >/dev/null; then echo 'Quit iphone-use before deploying the runner.' >&2; exit 1; fi
  [[ "$(idevice_id -l | wc -l | tr -d ' ')" = 1 ]] || { echo 'Connect one trusted phone over USB.' >&2; exit 1; }
  device="$(idevice_id -l)"
  mkdir "$tmp/Payload"
  ditto "$root/Kap/Build/Products/Debug-iphoneos/WebDriverAgentRunner-Runner.app" "$tmp/Payload/WebDriverAgentRunner-Runner.app"
  (cd "$tmp" && /usr/bin/zip -qry -y Kap.ipa Payload)
  if ideviceinstaller -u "$device" list -b "$bundle" | grep -Fq "$bundle"; then mode=upgrade; else mode=install; fi
  ideviceinstaller -u "$device" "$mode" "$tmp/Kap.ipa"
  ideviceinstaller -u "$device" list -b "$bundle" | grep -F '"Kap"'
fi
echo "Kap host prepared. Reopen iphone-use to launch the signed runner."
