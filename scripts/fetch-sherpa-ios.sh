#!/usr/bin/env bash
# Fetch sherpa-onnx iOS xcframeworks (run on macOS / CI macos runner).
# Source: k2-fsa/sherpa-onnx GitHub releases. Pin/verify the version and
# checksum before a store release; do not trust a moving "latest" blindly.
set -euo pipefail
VERSION="${SHERPA_VERSION:-1.12.0}"
DEST="ios/App/Frameworks"
mkdir -p "$DEST"
URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/v${VERSION}/sherpa-onnx-v${VERSION}-ios.tar.bz2"
echo "Downloading $URL"
curl -fL "$URL" -o /tmp/sherpa-ios.tar.bz2
tar -xjf /tmp/sherpa-ios.tar.bz2 -C "$DEST"
find "$DEST" -maxdepth 3 -name '*.xcframework' -print
echo "Now add the xcframeworks to the App target in Xcode (Frameworks, Libraries,"
echo "and Embedded Content -> Embed & Sign), then wire transcribe() in"
echo "ios-plugin/ZadTasmeePlugin/ZadTasmeePlugin.swift and set recognizerReady."
