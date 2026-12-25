/* Generate the ZadWidget WidgetKit extension and add its target to
   the Capacitor Xcode project. Gated behind ZAD_WIDGET=1 (see
   patch-ios.mjs): the App Group entitlement breaks free AltStore
   sideload signing, so enable only for Apple Developer builds.
   Idempotent. Widget reads the config the web UI saves via
   ZadNative.setWidgetConfig into App Group group.com.movant.zad
   and computes prayer times natively (port of Android PrayerCalc). */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const iosDir = join(root, 'ios', 'App');
const widgetDir = join(iosDir, 'ZadWidget');
mkdirSync(widgetDir, { recursive: true });

const widgetSwift = String.raw`
import WidgetKit
import SwiftUI

// Port of Android PrayerCalc.java (same PrayTimes-style astronomy).
enum PrayerCalc {
    static func methodAngles(_ key: String) -> (Double, Double) {
        switch key {
        case "mwl": return (18, 17)
        case "makkah": return (18.5, 90)
        case "karachi": return (18, 18)
        case "isna": return (15, 15)
        case "dubai": return (18.2, 18.2)
        case "kuwait": return (18, 17.5)
        case "qatar": return (18, 90)
        case "turkey": return (18, 17)
        default: return (19.5, 17.5) // egypt
        }
    }
    static let d2r = Double.pi / 180.0
    static let r2d = 180.0 / Double.pi
    static func fixAngle(_ a: Double) -> Double {
        let r = a.truncatingRemainder(dividingBy: 360); return r < 0 ? r + 360 : r
    }
    static func fixHour(_ a: Double) -> Double {
        let r = a.truncatingRemainder(dividingBy: 24); return r < 0 ? r + 24 : r
    }
    static func hourAngle(_ angle: Double, _ lat: Double, _ decl: Double) -> Double {
        let cosH = (-sin(angle * d2r) - sin(lat * d2r) * sin(decl * d2r))
            / (cos(lat * d2r) * cos(decl * d2r))
        if cosH < -1 || cosH > 1 { return .nan }
        return acos(cosH) * r2d / 15.0
    }
    // [fajr, sunrise, dhuhr, asr, maghrib, isha] hours of day.
    static func compute(date: Date, lat: Double, lng: Double,
                        method: String, asrFactor: Int) -> [Double] {
        let m = methodAngles(method)
        let cal = Calendar.current
        var y = cal.component(.year, from: date)
        var mo = cal.component(.month, from: date)
        let d = cal.component(.day, from: date)
        if mo <= 2 { y -= 1; mo += 12 }
        let A = y / 100, B = 2 - A + A / 4
        let jd = floor(365.25 * Double(y + 4716))
            + floor(30.6001 * Double(mo + 1)) + Double(d) + Double(B) - 1524.5
            - lng / (15.0 * 24.0)
        let D = jd - 2451545.0
        let g = fixAngle(357.529 + 0.98560028 * D)
        let q = fixAngle(280.459 + 0.98564736 * D)
        let L = fixAngle(q + 1.915 * sin(g * d2r) + 0.020 * sin(2 * g * d2r))
        let e = 23.439 - 0.00000036 * D
        var RA = atan2(cos(e * d2r) * sin(L * d2r), cos(L * d2r)) * r2d / 15.0
        RA = fixHour(RA)
        let decl = asin(sin(e * d2r) * sin(L * d2r)) * r2d
        let noon = fixHour(12 - (q / 15.0 - RA))
        let sunrise = noon - hourAngle(0.833, lat, decl)
        let maghrib = noon + hourAngle(0.833, lat, decl)
        let fajr = noon - hourAngle(m.0, lat, decl)
        let isha = m.1 > 40 ? maghrib + m.1 / 60.0 : noon + hourAngle(m.1, lat, decl)
        let asrAngle = -atan(1.0 / (Double(asrFactor)
            + tan(abs(lat - decl) * d2r))) * r2d
        let asr = noon + hourAngle(asrAngle, lat, decl)
        let tz = Double(TimeZone.current.secondsFromGMT(for: date)) / 3600.0
        return [fajr, sunrise, noon, asr, maghrib, isha]
            .map { fixHour($0 + tz - lng / 15.0) }
    }
    static func fmt(_ hours: Double) -> String {
        if hours.isNaN { return "--:--" }
        var h = Int(floor(hours)); var min = Int(((hours - Double(h)) * 60).rounded())
        if min == 60 { min = 0; h = (h + 1) % 24 }
        let ampm = h < 12 ? "AM" : "PM"
        var h12 = h % 12; if h12 == 0 { h12 = 12 }
        return "\(h12):\(min < 10 ? "0" : "")\(min) \(ampm)"
    }
}

struct ZadConfig: Decodable {
    var method: String?
    var asr: Int?
    var lat: Double?
    var lng: Double?
    var nextPrayerLabel: String?
    var prayerNames: [String]?
    var widgetTitleLabel: String?
}

struct ZadEntry: TimelineEntry {
    let date: Date
    let title: String
    let nextName: String
    let nextTime: String
    let nextDate: Date?
    let rows: [(String, String)]
}

struct ZadProvider: TimelineProvider {
    func config() -> ZadConfig? {
        guard let s = UserDefaults(suiteName: "group.com.movant.zad")?
            .string(forKey: "zad-widget-config"),
            let data = s.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(ZadConfig.self, from: data)
    }
    func entry(at date: Date) -> ZadEntry {
        let cfg = config()
        let names = cfg?.prayerNames ?? ["Fajr", "Sunrise", "Dhuhr", "Asr", "Maghrib", "Isha"]
        let title = cfg?.widgetTitleLabel ?? "زاد Zad"
        guard let lat = cfg?.lat, let lng = cfg?.lng else {
            return ZadEntry(date: date, title: title,
                            nextName: cfg?.nextPrayerLabel ?? "Open Zad",
                            nextTime: "--:--", nextDate: nil, rows: [])
        }
        let times = PrayerCalc.compute(date: date, lat: lat, lng: lng,
                                       method: cfg?.method ?? "egypt",
                                       asrFactor: cfg?.asr ?? 1)
        let cal = Calendar.current
        let cur = Double(cal.component(.hour, from: date))
            + Double(cal.component(.minute, from: date)) / 60.0
        var idx = times.firstIndex { !$0.isNaN && $0 > cur } ?? -1
        var nextDate: Date? = nil
        var nextName = "", nextTime = ""
        if idx >= 0 {
            nextName = names[idx]; nextTime = PrayerCalc.fmt(times[idx])
            nextDate = cal.date(bySettingHour: Int(times[idx]),
                                minute: Int(((times[idx] - floor(times[idx])) * 60).rounded()),
                                second: 0, of: date)
        } else {
            let tomorrow = cal.date(byAdding: .day, value: 1, to: date) ?? date
            let t2 = PrayerCalc.compute(date: tomorrow, lat: lat, lng: lng,
                                        method: cfg?.method ?? "egypt",
                                        asrFactor: cfg?.asr ?? 1)
            idx = 0; nextName = names[0]; nextTime = PrayerCalc.fmt(t2[0])
            nextDate = cal.date(bySettingHour: Int(t2[0]),
                                minute: Int(((t2[0] - floor(t2[0])) * 60).rounded()),
                                second: 0, of: tomorrow)
        }
        let rows = zip(names, times).map { ($0, PrayerCalc.fmt($1)) }
        return ZadEntry(date: date, title: title, nextName: nextName,
                        nextTime: nextTime, nextDate: nextDate, rows: rows)
    }
    func placeholder(in context: Context) -> ZadEntry { entry(at: Date()) }
    func getSnapshot(in context: Context, completion: @escaping (ZadEntry) -> Void) {
        completion(entry(at: Date()))
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<ZadEntry>) -> Void) {
        let now = Date()
        let e = entry(at: now)
        // Refresh at the next prayer (or in an hour).
        let refresh = e.nextDate ?? now.addingTimeInterval(3600)
        completion(Timeline(entries: [e], policy: .after(refresh)))
    }
}

struct ZadWidgetView: View {
    var entry: ZadEntry
    @Environment(\.widgetFamily) var family
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(entry.title).font(.caption).foregroundColor(.secondary)
            Text(entry.nextName).font(.headline)
            Text(entry.nextTime).font(.title3).bold()
            if let next = entry.nextDate {
                Text(next, style: .relative).font(.caption)
            }
            if family == .systemMedium {
                ForEach(entry.rows, id: \.0) { row in
                    HStack { Text(row.0); Spacer(); Text(row.1) }
                        .font(.caption)
                }
            }
        }
        .padding()
        .widgetURL(URL(string: "zad://open"))
    }
}

@main
struct ZadWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "ZadWidget", provider: ZadProvider()) { entry in
            ZadWidgetView(entry: entry)
        }
        .configurationDisplayName("زاد Zad")
        .description("Next prayer time and countdown.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}
`;

writeFileSync(join(widgetDir, 'ZadWidget.swift'), widgetSwift);
writeFileSync(join(widgetDir, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleDisplayName</key>
	<string>ZadWidget</string>
	<key>CFBundleExecutable</key>
	<string>$(EXECUTABLE_NAME)</string>
	<key>CFBundleIdentifier</key>
	<string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
	<key>CFBundleInfoDictionaryVersion</key>
	<string>6.0</string>
	<key>CFBundleName</key>
	<string>$(PRODUCT_NAME)</string>
	<key>CFBundlePackageType</key>
	<string>$(PRODUCT_BUNDLE_PACKAGE_TYPE)</string>
	<key>CFBundleShortVersionString</key>
	<string>$(MARKETING_VERSION)</string>
	<key>CFBundleVersion</key>
	<string>$(CURRENT_PROJECT_VERSION)</string>
	<key>NSExtension</key>
	<dict>
		<key>NSExtensionPointIdentifier</key>
		<string>com.apple.widgetkit-extension</string>
	</dict>
</dict>
</plist>
`);
const entitlements = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>com.apple.security.application-groups</key>
	<array>
		<string>group.com.movant.zad</string>
	</array>
</dict>
</plist>
`;
writeFileSync(join(widgetDir, 'ZadWidget.entitlements'), entitlements);
writeFileSync(join(iosDir, 'App', 'App.entitlements'), entitlements);

/* ---- pbxproj: add ZadWidget extension target (fixed ZA0D01xx ids) ---- */
const pbxPath = join(iosDir, 'App.xcodeproj', 'project.pbxproj');
if (!existsSync(pbxPath)) { console.log('add-widget: no pbxproj'); process.exit(0); }
let pbx = readFileSync(pbxPath, 'utf8');
if (pbx.includes('ZadWidget.appex')) {
  console.log('add-widget: already added');
  process.exit(0);
}
const ins = (anchor, text) => {
  if (!pbx.includes(anchor)) throw new Error('anchor missing: ' + anchor);
  pbx = pbx.replace(anchor, anchor + '\n' + text);
};
ins('/* Begin PBXBuildFile section */', [
  '\t\tZA0D01012C00000000000001 /* ZadWidget.swift in Sources */ = {isa = PBXBuildFile; fileRef = ZA0D01022C00000000000002 /* ZadWidget.swift */; };',
  '\t\tZA0D01032C00000000000003 /* ZadWidget.appex in Embed App Extensions */ = {isa = PBXBuildFile; fileRef = ZA0D01042C00000000000004 /* ZadWidget.appex */; settings = {ATTRIBUTES = (RemoveHeadersOnCopy, ); }; };',
].join('\n'));
ins('/* Begin PBXFileReference section */', [
  '\t\tZA0D01022C00000000000002 /* ZadWidget.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = ZadWidget.swift; sourceTree = "<group>"; };',
  '\t\tZA0D01042C00000000000004 /* ZadWidget.appex */ = {isa = PBXFileReference; explicitFileType = "wrapper.app-extension"; includeInIndex = 0; path = ZadWidget.appex; sourceTree = BUILT_PRODUCTS_DIR; };',
  '\t\tZA0D01052C00000000000005 /* Info.plist */ = {isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = Info.plist; sourceTree = "<group>"; };',
  '\t\tZA0D01062C00000000000006 /* ZadWidget.entitlements */ = {isa = PBXFileReference; lastKnownFileType = text.plist.entitlements; path = ZadWidget.entitlements; sourceTree = "<group>"; };',
].join('\n'));
// Group for widget files + add to main group children
ins('/* Begin PBXGroup section */', [
  '\t\tZA0D01072C00000000000007 /* ZadWidget */ = {',
  '\t\t\tisa = PBXGroup;',
  '\t\t\tchildren = (',
  '\t\t\t\tZA0D01022C00000000000002 /* ZadWidget.swift */,',
  '\t\t\t\tZA0D01052C00000000000005 /* Info.plist */,',
  '\t\t\t\tZA0D01062C00000000000006 /* ZadWidget.entitlements */,',
  '\t\t\t);',
  '\t\t\tpath = ZadWidget;',
  '\t\t\tsourceTree = "<group>";',
  '\t\t};',
].join('\n'));
pbx = pbx.replace('504EC3061FED79650016851F /* App */,',
  '504EC3061FED79650016851F /* App */,\n\t\t\t\tZA0D01072C00000000000007 /* ZadWidget */,');
pbx = pbx.replace('504EC3041FED79650016851F /* App.app */,',
  '504EC3041FED79650016851F /* App.app */,\n\t\t\t\tZA0D01042C00000000000004 /* ZadWidget.appex */,');
// Embed phase in App target + dependency
if (!pbx.includes('/* Begin PBXCopyFilesBuildPhase section */')) {
  pbx = pbx.replace('/* Begin PBXFrameworksBuildPhase section */',
    '/* Begin PBXCopyFilesBuildPhase section */\n/* End PBXCopyFilesBuildPhase section */\n\n/* Begin PBXFrameworksBuildPhase section */');
}
ins('/* Begin PBXCopyFilesBuildPhase section */', [
  '\t\tZA0D01082C00000000000008 /* Embed App Extensions */ = {',
  '\t\t\tisa = PBXCopyFilesBuildPhase;',
  '\t\t\tbuildActionMask = 2147483647;',
  '\t\t\tdstPath = "";',
  '\t\t\tdstSubfolderSpec = 13;',
  '\t\t\tfiles = (',
  '\t\t\t\tZA0D01032C00000000000003 /* ZadWidget.appex in Embed App Extensions */,',
  '\t\t\t);',
  '\t\t\tname = "Embed App Extensions";',
  '\t\t\trunOnlyForDeploymentPostprocessing = 0;',
  '\t\t};',
].join('\n'));
pbx = pbx.replace('504EC3021FED79650016851F /* Resources */,',
  '504EC3021FED79650016851F /* Resources */,\n\t\t\t\tZA0D01082C00000000000008 /* Embed App Extensions */,');
// Widget build phases
ins('/* Begin PBXSourcesBuildPhase section */', [
  '\t\tZA0D01092C00000000000009 /* Sources */ = {',
  '\t\t\tisa = PBXSourcesBuildPhase;',
  '\t\t\tbuildActionMask = 2147483647;',
  '\t\t\tfiles = (',
  '\t\t\t\tZA0D01012C00000000000001 /* ZadWidget.swift in Sources */,',
  '\t\t\t);',
  '\t\t\trunOnlyForDeploymentPostprocessing = 0;',
  '\t\t};',
].join('\n'));
ins('/* Begin PBXFrameworksBuildPhase section */', [
  '\t\tZA0D010A2C0000000000000A /* Frameworks */ = {',
  '\t\t\tisa = PBXFrameworksBuildPhase;',
  '\t\t\tbuildActionMask = 2147483647;',
  '\t\t\tfiles = (',
  '\t\t\t);',
  '\t\t\trunOnlyForDeploymentPostprocessing = 0;',
  '\t\t};',
].join('\n'));
ins('/* Begin PBXResourcesBuildPhase section */', [
  '\t\tZA0D010B2C0000000000000B /* Resources */ = {',
  '\t\t\tisa = PBXResourcesBuildPhase;',
  '\t\t\tbuildActionMask = 2147483647;',
  '\t\t\tfiles = (',
  '\t\t\t);',
  '\t\t\trunOnlyForDeploymentPostprocessing = 0;',
  '\t\t};',
].join('\n'));
// Target dependency + proxy
if (!pbx.includes('PBXContainerItemProxy')) {
  pbx = pbx.replace('/* Begin PBXGroup section */',
    '/* Begin PBXContainerItemProxy section */\n' +
    '\t\tZA0D010C2C0000000000000C /* PBXContainerItemProxy */ = {\n' +
    '\t\t\tisa = PBXContainerItemProxy;\n' +
    '\t\t\tcontainerPortal = 504EC2FC1FED79650016851F /* Project object */;\n' +
    '\t\t\tproxyType = 1;\n' +
    '\t\t\tremoteGlobalIDString = ZA0D010E2C0000000000000E;\n' +
    '\t\t\tremoteInfo = ZadWidget;\n' +
    '\t\t};\n' +
    '/* End PBXContainerItemProxy section */\n\n' +
    '/* Begin PBXTargetDependency section */\n' +
    '\t\tZA0D010D2C0000000000000D /* PBXTargetDependency */ = {\n' +
    '\t\t\tisa = PBXTargetDependency;\n' +
    '\t\t\ttarget = ZA0D010E2C0000000000000E /* ZadWidget */;\n' +
    '\t\t\ttargetProxy = ZA0D010C2C0000000000000C /* PBXContainerItemProxy */;\n' +
    '\t\t};\n' +
    '/* End PBXTargetDependency section */\n\n' +
    '/* Begin PBXGroup section */');
}
// App target dependencies
pbx = pbx.replace(/(\/\* App \*\/ = \{\n\t\t\tisa = PBXNativeTarget;[\s\S]*?dependencies = \()(\s*\);)/,
  '$1\n\t\t\t\tZA0D010D2C0000000000000D /* PBXTargetDependency */,$2');
// Native target
ins('/* Begin PBXNativeTarget section */', [
  '\t\tZA0D010E2C0000000000000E /* ZadWidget */ = {',
  '\t\t\tisa = PBXNativeTarget;',
  '\t\t\tbuildConfigurationList = ZA0D010F2C0000000000000F /* Build configuration list for PBXNativeTarget "ZadWidget" */;',
  '\t\t\tbuildPhases = (',
  '\t\t\t\tZA0D01092C00000000000009 /* Sources */,',
  '\t\t\t\tZA0D010A2C0000000000000A /* Frameworks */,',
  '\t\t\t\tZA0D010B2C0000000000000B /* Resources */,',
  '\t\t\t);',
  '\t\t\tbuildRules = (',
  '\t\t\t);',
  '\t\t\tdependencies = (',
  '\t\t\t);',
  '\t\t\tname = ZadWidget;',
  '\t\t\tproductName = ZadWidget;',
  '\t\t\tproductReference = ZA0D01042C00000000000004 /* ZadWidget.appex */;',
  '\t\t\tproductType = "com.apple.product-type.app-extension";',
  '\t\t};',
].join('\n'));
// Project targets list
pbx = pbx.replace('504EC3031FED79650016851F /* App */,\n\t\t\t);',
  '504EC3031FED79650016851F /* App */,\n\t\t\t\tZA0D010E2C0000000000000E /* ZadWidget */,\n\t\t\t);');
// Build configurations
const cfg = (id, name) => [
  `\t\t${id} /* ${name} */ = {`,
  '\t\t\tisa = XCBuildConfiguration;',
  '\t\t\tbuildSettings = {',
  '\t\t\t\tCODE_SIGN_ENTITLEMENTS = ZadWidget/ZadWidget.entitlements;',
  '\t\t\t\tCODE_SIGN_STYLE = Automatic;',
  '\t\t\t\tCURRENT_PROJECT_VERSION = 1;',
  '\t\t\t\tGENERATE_INFOPLIST_FILE = NO;',
  '\t\t\t\tINFOPLIST_FILE = ZadWidget/Info.plist;',
  '\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = 14.0;',
  '\t\t\t\tLD_RUNPATH_SEARCH_PATHS = "$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks";',
  '\t\t\t\tMARKETING_VERSION = 1.0;',
  '\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = com.movant.zad.ZadWidget;',
  '\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";',
  '\t\t\t\tSKIP_INSTALL = YES;',
  '\t\t\t\tSWIFT_VERSION = 5.0;',
  '\t\t\t\tTARGETED_DEVICE_FAMILY = "1,2";',
  '\t\t\t};',
  `\t\t\tname = ${name};`,
  '\t\t};',
].join('\n');
ins('/* Begin XCBuildConfiguration section */',
  cfg('ZA0D01102C00000000000010', 'Debug') + '\n' + cfg('ZA0D01112C00000000000011', 'Release'));
ins('/* Begin XCConfigurationList section */', [
  '\t\tZA0D010F2C0000000000000F /* Build configuration list for PBXNativeTarget "ZadWidget" */ = {',
  '\t\t\tisa = XCConfigurationList;',
  '\t\t\tbuildConfigurations = (',
  '\t\t\t\tZA0D01102C00000000000010 /* Debug */,',
  '\t\t\t\tZA0D01112C00000000000011 /* Release */,',
  '\t\t\t);',
  '\t\t\tdefaultConfigurationIsVisible = 0;',
  '\t\t\tdefaultConfigurationName = Release;',
  '\t\t};',
].join('\n'));
// App entitlements in App target configs
pbx = pbx.replaceAll('PRODUCT_BUNDLE_IDENTIFIER = com.movant.zad;',
  'CODE_SIGN_ENTITLEMENTS = App/App.entitlements;\n\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = com.movant.zad;');
writeFileSync(pbxPath, pbx);
console.log('add-widget: ZadWidget target added');
