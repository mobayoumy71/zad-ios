#!/usr/bin/env bash
# Fetch sherpa-onnx iOS static xcframework + official Swift API wrapper.
# Pinned to v2.0.4 — the same version Android ships
# (app/libs/sherpa-onnx-2.0.4-classes.jar). Verified 2026-12-25:
#   releases/download/xcframework/sherpa-onnx-v2.0.4-ios-static.xcframework.zip
#   contains sherpa-onnx.xcframework (ios-arm64 + ios-arm64_x86_64-simulator,
#   SherpaOnnxC.framework, MinimumOSVersion 13.0).
# Static linking: no Embed & Sign needed, which also keeps AltStore
# sideload signing simple. Run before `cap sync ios` so patch-ios.mjs
# can link the xcframework and compile SherpaOnnx.swift.
set -euo pipefail
VERSION="${SHERPA_VERSION:-2.0.4}"
DEST="ios/App/Frameworks"
mkdir -p "$DEST"
if [ ! -d "$DEST/sherpa-onnx.xcframework" ]; then
  URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/xcframework/sherpa-onnx-v${VERSION}-ios-static.xcframework.zip"
  echo "Downloading $URL"
  curl -fL "$URL" -o /tmp/sherpa-ios.zip
  unzip -o -q /tmp/sherpa-ios.zip -d "$DEST"
fi
find "$DEST" -maxdepth 2 -name '*.xcframework' -print

# sherpa-onnx static xcframework does NOT bundle onnxruntime; link it
# separately (version pinned by sherpa-onnx v2.0.4 Package.swift).
ORT_VERSION="${ONNXRUNTIME_VERSION:-1.28.2}"
if [ ! -d "$DEST/onnxruntime.xcframework" ]; then
  ORT_URL="https://github.com/csukuangfj/onnxruntime-libs/releases/download/v${ORT_VERSION}/onnxruntime-ios-static-xcframework-${ORT_VERSION}.xcframework.zip"
  echo "Downloading $ORT_URL"
  curl -fL "$ORT_URL" -o /tmp/onnxruntime-ios.zip
  unzip -o -q /tmp/onnxruntime-ios.zip -d "$DEST"
fi
find "$DEST" -maxdepth 2 -name '*.xcframework' -print

# Official Swift API wrapper (same tag). It guards `import SherpaOnnxC`
# behind SWIFT_PACKAGE; we link the xcframework directly, so unguard it.
SWIFT_DST="ios-plugin/ZadTasmeePlugin/SherpaOnnx.swift"
curl -fL "https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v${VERSION}/swift-api-examples/SherpaOnnx.swift" -o "$SWIFT_DST"
python3 - "$SWIFT_DST" <<'PY'
import pathlib, sys
p = pathlib.Path(sys.argv[1])
t = p.read_text()
import re
t = re.sub(r"#if SWIFT_PACKAGE\s*import SherpaOnnxC\s*#endif", "import SherpaOnnxC", t)
p.write_text(t)
assert "import SherpaOnnxC" in p.read_text() and "SWIFT_PACKAGE" not in p.read_text()
print("SherpaOnnx.swift ready:", p.stat().st_size, "bytes")
PY
echo "fetch-sherpa-ios: done"
