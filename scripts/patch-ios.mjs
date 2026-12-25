/* Patch the generated iOS project after `cap sync ios`:
   - Info.plist: mic/location/notification usage strings, zad:// URL scheme,
     background audio mode.
   - Copy the sherpa-onnx ASR model into the app bundle resources folder.
   - Copy the ZadTasmee Capacitor plugin Swift sources into App target folder
     (they still need adding to the Xcode target once — see README). */
import { readFileSync, writeFileSync, existsSync, mkdirSync, cpSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const appDir = join(root, 'ios', 'App', 'App');
const plistPath = join(appDir, 'Info.plist');

if (!existsSync(plistPath)) {
  console.log('patch-ios: ios project not generated yet, skipping');
  process.exit(0);
}

let plist = readFileSync(plistPath, 'utf8');
function ensure(key, xml) {
  if (!plist.includes(`<key>${key}</key>`)) {
    /* Insert into the ROOT dict (before the final </dict></plist>),
       not the first nested </dict> — re-runs used to bury new keys
       inside CFBundleURLTypes. */
    plist = plist.replace(/<\/dict>\s*<\/plist>\s*$/,
      `\t<key>${key}</key>\n${xml}\n</dict>\n</plist>\n`);
  }
}
ensure('NSMicrophoneUsageDescription',
  '\t<string>يستخدم زاد الميكروفون للتسميع والتعرف على الآيات على جهازك فقط، دون إرسال الصوت لأي مكان.</string>');
ensure('NSLocationWhenInUseUsageDescription',
  '\t<string>يستخدم زاد موقعك لحساب مواقيت الصلاة واتجاه القبلة على جهازك.</string>');
ensure('UIBackgroundModes',
  '\t<array>\n\t\t<string>audio</string>\n\t</array>');
ensure('UIFileSharingEnabled', '\t<true/>');
ensure('LSSupportsOpeningDocumentsInPlace', '\t<true/>');
ensure('CFBundleURLTypes',
  '\t<array>\n\t\t<dict>\n\t\t\t<key>CFBundleURLName</key>\n\t\t\t<string>com.movant.zad</string>\n\t\t\t<key>CFBundleURLSchemes</key>\n\t\t\t<array>\n\t\t\t\t<string>zad</string>\n\t\t\t</array>\n\t\t</dict>\n\t</array>');
writeFileSync(plistPath, plist);
console.log('patch-ios: Info.plist patched');

/* ASR model -> app bundle (source of truth: extracted Android source) */
const modelSrc = join(root, '.zad-assets', 'quran_asr');
const modelDst = join(appDir, 'quran_asr');
if (existsSync(modelSrc)) {
  mkdirSync(modelDst, { recursive: true });
  cpSync(modelSrc, modelDst, { recursive: true });
  console.log('patch-ios: quran_asr model copied to app bundle folder');
} else {
  console.log('patch-ios: WARNING quran_asr model not found at', modelSrc);
}

/* Native tasmee plugin sources -> App folder */
const pluginSrc = join(root, 'ios-plugin', 'ZadTasmeePlugin');
if (existsSync(pluginSrc)) {
  cpSync(pluginSrc, join(appDir, 'ZadTasmeePlugin'), { recursive: true });
  console.log('patch-ios: ZadTasmeePlugin sources copied (add to Xcode target once)');
}

/* App icon from www/icon.png (macOS sips; no-op elsewhere) */
try {
  const { execFileSync } = await import('node:child_process');
  const iconSrc = join(root, 'www', 'icon.png');
  const iconDst = join(appDir, 'Assets.xcassets', 'AppIcon.appiconset', 'AppIcon-512@2x.png');
  if (existsSync(iconSrc) && existsSync(dirname(iconDst))) {
    execFileSync('sips', ['-z', '1024', '1024', iconSrc, '--out', iconDst]);
    console.log('patch-ios: app icon generated');
  }
  /* Splash images are binary and not committed; generate from icon. */
  const splashDir = join(appDir, 'Assets.xcassets', 'Splash.imageset');
  if (existsSync(iconSrc) && existsSync(splashDir)) {
    for (const name of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) {
      execFileSync('sips', ['-z', '2732', '2732', iconSrc, '--out', join(splashDir, name)]);
    }
    console.log('patch-ios: splash images generated');
  }
} catch (e) { console.log('patch-ios: icon step skipped', e.message); }

/* Add ZadTasmeePlugin.swift to the App target Sources and the
   quran_asr model folder to Resources. Without this the plugin is
   copied to disk but never compiled (Capacitor cannot see it) and
   the ASR model never reaches the app bundle. Idempotent. */
const DIAG_NO_TASMEE = process.env.ZAD_DIAG_NO_TASMEE === '1';
const DIAG_NO_SHERPA = process.env.ZAD_DIAG_NO_SHERPA === '1'; // sherpa ON by default; =1 gates it off
try {
  const pbxPath = join(root, 'ios', 'App', 'App.xcodeproj', 'project.pbxproj');
  if (existsSync(pbxPath)) {
    let pbx = readFileSync(pbxPath, 'utf8');
    if (DIAG_NO_TASMEE || DIAG_NO_SHERPA) {
      const strip = DIAG_NO_TASMEE ? /ZA0D000[1256789A]2C/ : /ZA0D000[56789A]2C/;
      pbx = pbx.split('\n').filter(l => !strip.test(l)).join('\n');
      console.log('::warning::DIAG build tasmee=' + !DIAG_NO_TASMEE + ' sherpa=' + !DIAG_NO_SHERPA);
    }
    const addOnce = (marker, insertAfter, line) => {
      if (!pbx.includes(marker) && pbx.includes(insertAfter))
        pbx = pbx.replace(insertAfter, insertAfter + '\n' + line);
    };
    // ZadTasmeePlugin.swift (Sources)
    if (!DIAG_NO_TASMEE) {
    addOnce('ZadTasmeePlugin.swift in Sources',
      '/* Begin PBXBuildFile section */',
      '\t\tZA0D00012C00000000000001 /* ZadTasmeePlugin.swift in Sources */ = {isa = PBXBuildFile; fileRef = ZA0D00022C00000000000002 /* ZadTasmeePlugin.swift */; };');
    addOnce('ZA0D00022C00000000000002 /* ZadTasmeePlugin.swift */ = {isa = PBXFileReference',
      '/* Begin PBXFileReference section */',
      '\t\tZA0D00022C00000000000002 /* ZadTasmeePlugin.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = ZadTasmeePlugin/ZadTasmeePlugin.swift; sourceTree = "<group>"; };');
    addOnce('ZA0D00012C00000000000001 /* ZadTasmeePlugin.swift in Sources */,',
      '504EC3081FED79650016851F /* AppDelegate.swift in Sources */,',
      '\t\t\t\tZA0D00012C00000000000001 /* ZadTasmeePlugin.swift in Sources */,');
    addOnce('ZA0D00022C00000000000002 /* ZadTasmeePlugin.swift */,',
      '504EC3071FED79650016851F /* AppDelegate.swift */,',
      '\t\t\t\tZA0D00022C00000000000002 /* ZadTasmeePlugin.swift */,');
    }
    // quran_asr folder (Resources)
    addOnce('quran_asr in Resources',
      '/* Begin PBXBuildFile section */',
      '\t\tZA0D00032C00000000000003 /* quran_asr in Resources */ = {isa = PBXBuildFile; fileRef = ZA0D00042C00000000000004 /* quran_asr */; };');
    addOnce('ZA0D00042C00000000000004 /* quran_asr */ = {isa = PBXFileReference',
      '/* Begin PBXFileReference section */',
      '\t\tZA0D00042C00000000000004 /* quran_asr */ = {isa = PBXFileReference; lastKnownFileType = folder; path = quran_asr; sourceTree = "<group>"; };');
    addOnce('ZA0D00032C00000000000003 /* quran_asr in Resources */,',
      '50B271D11FEDC1A000F3C39B /* public in Resources */,',
      '\t\t\t\tZA0D00032C00000000000003 /* quran_asr in Resources */,');
    addOnce('ZA0D00042C00000000000004 /* quran_asr */,',
      '50B271D01FEDC1A000F3C39B /* public */,',
      '\t\t\t\tZA0D00042C00000000000004 /* quran_asr */,');
    writeFileSync(pbxPath, pbx);
    console.log('patch-ios: ZadTasmeePlugin + quran_asr added to Xcode target');
  }
} catch (e) { console.log('patch-ios: pbxproj step failed', e.message); }

/* Link sherpa-onnx static xcframework + compile official Swift API
   wrapper (fetched by scripts/fetch-sherpa-ios.sh). Static: link
   only, no Embed & Sign — keeps AltStore sideload signing simple. */
try {
  const pbxPath = join(root, 'ios', 'App', 'App.xcodeproj', 'project.pbxproj');
  const fwDir = join(root, 'ios', 'App', 'Frameworks', 'sherpa-onnx.xcframework');
  if (!DIAG_NO_TASMEE && !DIAG_NO_SHERPA && existsSync(pbxPath) && existsSync(fwDir)) {
    try {
      const { execFileSync } = await import('node:child_process');
      const listing = execFileSync('find', [fwDir, '-maxdepth', '3'], { encoding: 'utf8' })
        .split('\n').map(l => l.replace(fwDir, '')).filter(Boolean).slice(0, 40).join(' | ');
      console.log('::notice::sherpa xcframework: ' + listing);
    } catch (e) { console.log('::warning::sherpa listing failed ' + e.message); }
    let pbx = readFileSync(pbxPath, 'utf8');
    const addOnce = (marker, insertAfter, line) => {
      if (!pbx.includes(marker) && pbx.includes(insertAfter))
        pbx = pbx.replace(insertAfter, insertAfter + '\n' + line);
    };
    addOnce('sherpa-onnx.xcframework in Frameworks',
      '/* Begin PBXBuildFile section */',
      '\t\tZA0D00052C00000000000005 /* sherpa-onnx.xcframework in Frameworks */ = {isa = PBXBuildFile; fileRef = ZA0D00062C00000000000006 /* sherpa-onnx.xcframework */; };');
    addOnce('ZA0D00062C00000000000006 /* sherpa-onnx.xcframework */ = {isa = PBXFileReference',
      '/* Begin PBXFileReference section */',
      '\t\tZA0D00062C00000000000006 /* sherpa-onnx.xcframework */ = {isa = PBXFileReference; lastKnownFileType = wrapper.xcframework; name = "sherpa-onnx.xcframework"; path = Frameworks/sherpa-onnx.xcframework; sourceTree = "<group>"; };');
    /* Frameworks phase + group anchors: CocoaPods template has
       Pods_App.framework; the committed SPM template has CapApp-SPM. */
    const fwAnchor = pbx.includes('Pods_App.framework in Frameworks')
      ? 'A084ECDBA7D38E1E42DFC39D /* Pods_App.framework in Frameworks */,'
      : '4D22ABE92AF431CB00220026 /* CapApp-SPM in Frameworks */,';
    addOnce('ZA0D00052C00000000000005 /* sherpa-onnx.xcframework in Frameworks */,',
      fwAnchor,
      '\t\t\t\tZA0D00052C00000000000005 /* sherpa-onnx.xcframework in Frameworks */,');
    const grpAnchor = pbx.includes('AF277DCFFFF123FFC6DF26C7 /* Pods_App.framework */,')
      ? 'AF277DCFFFF123FFC6DF26C7 /* Pods_App.framework */,'
      : '504EC3041FED79650016851F /* App.app */,';
    addOnce('ZA0D00062C00000000000006 /* sherpa-onnx.xcframework */,',
      grpAnchor,
      '\t\t\t\tZA0D00062C00000000000006 /* sherpa-onnx.xcframework */,');
    // SherpaOnnx.swift (official API wrapper, copied with the plugin)
    if (existsSync(join(appDir, 'ZadTasmeePlugin', 'SherpaOnnx.swift'))) {
      addOnce('SherpaOnnx.swift in Sources',
        '/* Begin PBXBuildFile section */',
        '\t\tZA0D00072C00000000000007 /* SherpaOnnx.swift in Sources */ = {isa = PBXBuildFile; fileRef = ZA0D00082C00000000000008 /* SherpaOnnx.swift */; };');
      addOnce('ZA0D00082C00000000000008 /* SherpaOnnx.swift */ = {isa = PBXFileReference',
        '/* Begin PBXFileReference section */',
        '\t\tZA0D00082C00000000000008 /* SherpaOnnx.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = ZadTasmeePlugin/SherpaOnnx.swift; sourceTree = "<group>"; };');
      addOnce('ZA0D00072C00000000000007 /* SherpaOnnx.swift in Sources */,',
        '504EC3081FED79650016851F /* AppDelegate.swift in Sources */,',
        '\t\t\t\tZA0D00072C00000000000007 /* SherpaOnnx.swift in Sources */,');
      addOnce('ZA0D00082C00000000000008 /* SherpaOnnx.swift */,',
        '504EC3071FED79650016851F /* AppDelegate.swift */,',
        '\t\t\t\tZA0D00082C00000000000008 /* SherpaOnnx.swift */,');
    }
    // onnxruntime static xcframework (sherpa does not bundle it)
    addOnce('onnxruntime.xcframework in Frameworks',
      '/* Begin PBXBuildFile section */',
      '\t\tZA0D00092C00000000000009 /* onnxruntime.xcframework in Frameworks */ = {isa = PBXBuildFile; fileRef = ZA0D000A2C0000000000000A /* onnxruntime.xcframework */; };');
    addOnce('ZA0D000A2C0000000000000A /* onnxruntime.xcframework */ = {isa = PBXFileReference',
      '/* Begin PBXFileReference section */',
      '\t\tZA0D000A2C0000000000000A /* onnxruntime.xcframework */ = {isa = PBXFileReference; lastKnownFileType = wrapper.xcframework; name = "onnxruntime.xcframework"; path = Frameworks/onnxruntime.xcframework; sourceTree = "<group>"; };');
    addOnce('ZA0D00092C00000000000009 /* onnxruntime.xcframework in Frameworks */,',
      fwAnchor,
      '\t\t\t\tZA0D00092C00000000000009 /* onnxruntime.xcframework in Frameworks */,');
    addOnce('ZA0D000A2C0000000000000A /* onnxruntime.xcframework */,',
      grpAnchor,
      '\t\t\t\tZA0D000A2C0000000000000A /* onnxruntime.xcframework */,');
    // sherpa/onnxruntime require iOS 15+
    pbx = pbx.replaceAll('IPHONEOS_DEPLOYMENT_TARGET = 14.0;',
      'IPHONEOS_DEPLOYMENT_TARGET = 15.0;');
    // Framework search path + C++ stdlib for the static sherpa lib,
    // in the App target Debug+Release configs (they carry the bundle id).
    if (!pbx.includes('FRAMEWORK_SEARCH_PATHS')) {
      pbx = pbx.replaceAll('PRODUCT_BUNDLE_IDENTIFIER = com.movant.zad;',
        'FRAMEWORK_SEARCH_PATHS = "$(inherited) $(PROJECT_DIR)/Frameworks";\n\t\t\t\tOTHER_LDFLAGS = "$(inherited) -lc++ -framework CoreML -framework Accelerate";\n\t\t\t\tOTHER_SWIFT_FLAGS = "$(inherited) -DZAD_SHERPA";\n\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = com.movant.zad;');
    }
    writeFileSync(pbxPath, pbx);
    console.log('patch-ios: sherpa-onnx xcframework linked');
  } else {
    console.log('patch-ios: WARNING sherpa xcframework missing — run scripts/fetch-sherpa-ios.sh (tasmee will report unavailable)');
  }
} catch (e) { console.log('patch-ios: sherpa step failed', e.message); }

/* WidgetKit extension — gated: App Group entitlement breaks free
   AltStore sideload signing, so enable only for Apple Developer /
   TestFlight builds with ZAD_WIDGET=1. */
if (process.env.ZAD_WIDGET === '1') {
  try {
    const { execFileSync } = await import('node:child_process');
    execFileSync('node', [join(root, 'scripts', 'add-widget.mjs')], { stdio: 'inherit' });
  } catch (e) { console.log('patch-ios: widget step failed', e.message); }
}

/* Diagnostic nested build: surface xcodebuild errors as GitHub
   annotations (Actions logs are not readable without admin).
   Runs once per CI job (marker file), never fails this script. */
try {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const marker = '/tmp/zad-nested-diag-done';
  if (process.platform === 'darwin' && !DIAG_NO_SHERPA && !existsSync(marker)) {
    writeFileSync(marker, '1');
    console.log('patch-ios: nested diagnostic build starting');
    const r = spawnSync('xcodebuild', [
      '-workspace', join(root, 'ios', 'App', 'App.xcworkspace'),
      '-scheme', 'App', '-configuration', 'Debug',
      '-sdk', 'iphonesimulator',
      '-destination', 'generic/platform=iOS Simulator',
      '-derivedDataPath', '/tmp/zad-dd-diag',
      'CODE_SIGNING_ALLOWED=NO', 'ENABLE_DEBUG_DYLIB=NO', 'build',
    ], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 20 * 60 * 1000 });
    const out = (r.stdout || '') + (r.stderr || '');
    console.log('::notice::nested diag build exit=' + r.status);
    const errs = out.split('\n').filter(l =>
      /error:|Undefined symbols|ld: |Multiple commands produce/.test(l)).slice(0, 30);
    for (const e of errs)
      console.log('::error::' + e.replace(/%/g, '%25').slice(0, 900));
    if (r.status === 0) console.log('::notice::nested diag build SUCCEEDED (sherpa linked)');
  }
} catch (e) { console.log('patch-ios: nested diag skipped', e.message); }
