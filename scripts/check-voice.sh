#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
swiftc -swift-version 5 native/Voice.swift tests/VoiceCheck.swift -o "$dir/check"
"$dir/check"
swiftc -swift-version 5 -O native/Bridge.swift tests/BridgeCheck.swift -o "$dir/bridge"
"$dir/bridge"
swiftc -swift-version 5 native/PanelLayout.swift tests/LayoutCheck.swift -o "$dir/layout"
"$dir/layout"
