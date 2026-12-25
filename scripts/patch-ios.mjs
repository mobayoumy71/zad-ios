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
} catch (e) { console.log('patch-ios: icon step skipped', e.message); }

/* Add ZadTasmeePlugin.swift to the App target Sources and the
   quran_asr model folder to Resources. Without this the plugin is
   copied to disk but never compiled (Capacitor cannot see it) and
   the ASR model never reaches the app bundle. Idempotent. */
try {
  const pbxPath = join(root, 'ios', 'App', 'App.xcodeproj', 'project.pbxproj');
  if (existsSync(pbxPath)) {
    let pbx = readFileSync(pbxPath, 'utf8');
    const addOnce = (marker, insertAfter, line) => {
      if (!pbx.includes(marker) && pbx.includes(insertAfter))
        pbx = pbx.replace(insertAfter, insertAfter + '\n' + line);
    };
    // ZadTasmeePlugin.swift (Sources)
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
