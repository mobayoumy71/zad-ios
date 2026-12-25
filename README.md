# Zad زاد — iOS

iOS port of the Zad Android app (49 languages, Quran, tafsir/meanings,
offline tasmee, prayer times/Qibla/adhan, adhkar, community), reusing
its complete `www` UI/data unchanged via Capacitor.

This repo is intentionally small and text-only: `scripts/fetch-zad-assets.mjs`
downloads the public Android APK from `mobayoumy71/zad-app` releases at
build time and extracts `assets/www` + the ASR model, then applies the
iOS overlay (`overlay/js/ios-bridge.js`, which implements the Android
`ZadNative`/`ZadTasmee` interfaces on Capacitor plugins) and points the
app at the live Worker `https://zad-speech.mobayoumy71.workers.dev`
(Google sign-in, sync, community, translate — same services as Android).

## Build (CI)

`.github/workflows/build-ios.yml` on a macOS runner:
`npm ci` → `node scripts/fetch-zad-assets.mjs` → `npx cap add ios`
(if missing) → `npx cap sync ios` (runs `scripts/patch-ios.mjs`:
usage strings, `zad://` scheme, background audio, ASR model, plugin
sources, app icon) → unsigned simulator `xcodebuild`.

Unsigned builds run in the simulator only. Installing on a real iPhone
/ TestFlight / App Store needs an Apple Developer account ($99/year),
signing certificate + provisioning profile as GitHub secrets.

## Still pending

- Tasmee: Swift plugin shell + audio capture done; sherpa-onnx iOS
  xcframework linking (`scripts/fetch-sherpa-ios.sh`) and recognizer
  wiring, then real-device test. Reports `unavailable` honestly until then.
- WidgetKit widget extension (Android has 2×2 / 4×2 widgets).
- Donation phone placeholder in the app: fill or remove for App Store policy.
- Privacy policy URL + App Store listing.
