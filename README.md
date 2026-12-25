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

## Parity audit (2026-12-25)

www is 100% from the APK (62/62 files, 49 languages; donate section
stripped like the Play build, `PLAY_BUILD=true`). All 29 `ZadNative`
+ 3 `ZadTasmee` Android bridge methods exist in `ios-bridge.js`.
`patch-ios.mjs` now also adds the Swift plugin to the Xcode target
Sources and the `quran_asr` model to Resources (previously copied
but never compiled/bundled), and Google OAuth uses
ASWebAuthenticationSession so `zad://auth` returns correctly.

## Still pending

- Tasmee recognizer: plugin + capture + segmentation done;
  sherpa-onnx iOS xcframework linking (`scripts/fetch-sherpa-ios.sh`)
  and `transcribe()` wiring remain, then real-device test. Reports
  `unavailable` honestly until then. **This is the biggest gap.**
- WidgetKit widget extension (Android has prayer/adhkar 2×2 + 4×2
  widgets; iOS has none yet, config is stored in the App Group).
- Animated 3 s splash (Android SplashView) vs static Capacitor splash.
- Notifications: iOS 64-pending cap → soonest 60 scheduled, window
  rolls on app resume; Android re-arms on fire/boot. No custom adhan
  sound on either platform (system default).
- Privacy policy URL + App Store listing; Apple Developer account
  for signing/TestFlight.
