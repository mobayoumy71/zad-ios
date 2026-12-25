import Foundation
import AVFoundation
import AuthenticationServices
import Capacitor
import UIKit
import WidgetKit

/**
 ZadTasmee — iOS counterpart of Android ZadTasmeeBridge.java, plus the
 small native helpers iOS needs that Capacitor core lacks
 (keepScreenOn, openAppSettings, openExternal, Google OAuth via
 ASWebAuthenticationSession so the zad://auth callback is intercepted).

 Tasmee: records 16 kHz mono PCM on-device and runs the
 Abdou/quran-asr-tiny model via sherpa-onnx (iOS xcframework),
 streaming partial / final / event / error to JS (see ios-bridge.js),
 with the same segmentation rules as Android (silence end, 12 s cap
 tasmee3 / 25 s find, no-speech after 12 s, rms/beginning events).

 Sherpa-onnx v2.0.4 static xcframework + official SherpaOnnx.swift
 API wrapper are fetched in CI (scripts/fetch-sherpa-ios.sh) and
 linked by scripts/patch-ios.mjs. If the model files are missing
 from the bundle, start() reports `unavailable` honestly.
 */
@objc(ZadTasmeePlugin)
public class ZadTasmeePlugin: CAPPlugin, CAPBridgedPlugin,
                              ASWebAuthenticationPresentationContextProviding {
    public let identifier = "ZadTasmeePlugin"
    public let jsName = "ZadTasmee"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setWidgetConfig", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keepScreenOn", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openAppSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openExternal", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openAuth", returnType: CAPPluginReturnPromise)
    ]

    private let engine = AVAudioEngine()
    private var running = false
    private var mode = "tasmee3"
    private var segment: [Float] = []
    private var heardVoice = false
    private var segmentStart = Date()
    private var lastVoice = Date()
    private var lastPartial = Date.distantPast
    private var lastRmsEvent = Date.distantPast
    private var lastPartialText = ""
    private let decodeQueue = DispatchQueue(label: "zad.tasmee.decode")
#if ZAD_SHERPA
    private var recognizer: SherpaOnnxOfflineRecognizer?
    private var recognizerReady: Bool { recognizer != nil }
#else
    private var recognizerReady: Bool { false }
#endif
    private var authSession: ASWebAuthenticationSession?

    // MARK: - Tasmee JS interface

    @objc func start(_ call: CAPPluginCall) {
        mode = call.getString("mode") ?? "tasmee3"
        if running { call.resolve(); return }
        AVAudioSession.sharedInstance().requestRecordPermission { [weak self] granted in
            guard let self = self else { return }
            if !granted {
                self.notifyListeners("error", data: ["code": "permission"])
                call.reject("permission")
                return
            }
            self.ensureRecognizer()
            if !self.recognizerReady {
                self.notifyListeners("event", data: ["name": "starting", "detail": "sherpa"])
                self.notifyListeners("error", data: ["code": "unavailable"])
                call.reject("unavailable")
                return
            }
            self.notifyListeners("event", data: ["name": "starting", "detail": "sherpa"])
            self.startRecording()
            call.resolve()
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        let finalize = call.getBool("finalize") ?? false
        stopRecording(finalize: finalize)
        call.resolve()
    }

    // MARK: - Native helpers

    @objc func setWidgetConfig(_ call: CAPPluginCall) {
        // Store in App Group for the future WidgetKit extension.
        if let config = call.getString("config"),
           let defaults = UserDefaults(suiteName: "group.com.movant.zad") {
            defaults.set(config, forKey: "zad-widget-config")
            WidgetCenter.shared.reloadAllTimelines()
        }
        call.resolve()
    }

    @objc func keepScreenOn(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? false
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = on
        }
        call.resolve()
    }

    @objc func openAppSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let url = URL(string: UIApplication.openSettingsURLString) {
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
            }
        }
        call.resolve()
    }

    @objc func openExternal(_ call: CAPPluginCall) {
        guard let s = call.getString("url"), let url = URL(string: s) else {
            call.reject("bad url"); return
        }
        DispatchQueue.main.async {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }
        call.resolve()
    }

    /// Google OAuth: ASWebAuthenticationSession intercepts the
    /// zad://auth?token=... callback and hands it to JS, exactly like
    /// Android's intent filter. Capacitor Browser (SFSafariViewController)
    /// cannot reliably return custom URL schemes.
    @objc func openAuth(_ call: CAPPluginCall) {
        guard let s = call.getString("url"), let url = URL(string: s) else {
            call.reject("bad url"); return
        }
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let session = ASWebAuthenticationSession(
                url: url, callbackURLScheme: "zad") { [weak self] callbackURL, error in
                guard let self = self else { return }
                self.authSession = nil
                if let callbackURL = callbackURL {
                    self.notifyListeners("authCallback",
                                         data: ["url": callbackURL.absoluteString])
                }
                // User cancel / error: stay silent like Android backing
                // out of the browser tab.
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = false
            self.authSession = session
            if session.start() {
                call.resolve()
            } else {
                call.reject("auth session failed to start")
            }
        }
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession)
        -> ASPresentationAnchor {
        return self.bridge?.viewController?.view.window
            ?? UIApplication.shared.windows.first
            ?? ASPresentationAnchor()
    }

    // MARK: - Recording + segmentation (Android ZadTasmeeBridge parity)

    private func startRecording() {
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .measurement,
                                    options: [.duckOthers, .defaultToSpeaker])
            try session.setActive(true)
        } catch {
            notifyListeners("error", data: ["code": "unavailable"])
            return
        }
        resetSegment()
        let input = engine.inputNode
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32,
                                   sampleRate: 16000, channels: 1,
                                   interleaved: false)!
        input.installTap(onBus: 0, bufferSize: 1600, format: format) {
            [weak self] buffer, _ in
            guard let self = self, self.running, let ch = buffer.floatChannelData?[0] else { return }
            let n = Int(buffer.frameLength)
            let samples = Array(UnsafeBufferPointer(start: ch, count: n))
            self.segment.append(contentsOf: samples)
            let rms = sqrt(samples.reduce(0) { $0 + $1 * $1 } / Float(max(n, 1)))
            let now = Date()
            if now.timeIntervalSince(self.lastRmsEvent) >= 0.2 {
                self.lastRmsEvent = now
                let db = log10(Double(rms) + 1e-9) * 10
                self.notifyListeners("event",
                                     data: ["name": "rms", "detail": String(db)])
            }
            if rms > 0.012 {
                if !self.heardVoice {
                    self.notifyListeners("event",
                                         data: ["name": "beginning", "detail": "sherpa"])
                }
                self.heardVoice = true
                self.lastVoice = now
            }
            let segMs = now.timeIntervalSince(self.segmentStart) * 1000
            let silenceMs = now.timeIntervalSince(self.lastVoice) * 1000
            let silenceEnd = self.heardVoice && segMs > 800
                && (silenceMs > 1100 || (segMs > 5000 && silenceMs > 500))
            let tooLong = segMs > (self.mode == "find" ? 25000 : 12000)
            let noSpeech = !self.heardVoice && segMs > 12000

            if self.heardVoice && now.timeIntervalSince(self.lastPartial) > 0.8
                && segMs > 700 && !silenceEnd && !tooLong {
                self.lastPartial = now
                let snapshot = self.segment
                self.decodeQueue.async { self.decodePartial(snapshot) }
            }
            if silenceEnd || tooLong || noSpeech {
                if self.heardVoice {
                    let full = self.segment
                    self.decodeQueue.async { self.decodeFinal(full) }
                } else {
                    self.notifyListeners("error", data: ["code": "no-speech"])
                }
                if self.mode == "find" {
                    self.stopRecording(finalize: false)
                    return
                }
                self.resetSegment()
            }
        }
        engine.prepare()
        do {
            running = true
            try engine.start()
            notifyListeners("event", data: ["name": "ready", "detail": "sherpa"])
        } catch {
            running = false
            engine.inputNode.removeTap(onBus: 0)
            notifyListeners("error", data: ["code": "unavailable"])
        }
    }

    private func resetSegment() {
        segment.removeAll()
        heardVoice = false
        segmentStart = Date()
        lastVoice = Date()
        lastPartialText = ""
    }

    private func stopRecording(finalize: Bool) {
        if engine.isRunning {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
        }
        let wasRunning = running
        running = false
        if finalize && wasRunning && heardVoice && !segment.isEmpty {
            let full = segment
            decodeQueue.async { self.decodeFinal(full) }
        }
        segment.removeAll()
        try? AVAudioSession.sharedInstance().setActive(false)
    }

    private func decodePartial(_ samples: [Float]) {
        let text = transcribe(samples: samples)
        if !text.isEmpty && text != lastPartialText {
            lastPartialText = text
            notifyListeners("partial", data: ["text": text])
        }
    }

    private func decodeFinal(_ samples: [Float]) {
        let text = transcribe(samples: samples)
        if text.isEmpty {
            notifyListeners("error", data: ["code": "no-speech"])
        } else {
            notifyListeners("final", data: ["text": text])
        }
    }

    /// Same config as Android SherpaQuranRunner.java: Zipformer CTC,
    /// model.int8.onnx + tokens.txt from bundle quran_asr/, 16 kHz,
    /// featureDim 80, greedy_search, 2 threads, cpu provider.
    private func ensureRecognizer() {
#if ZAD_SHERPA
        if recognizer != nil { return }
        guard let dir = Bundle.main.path(forResource: "quran_asr", ofType: nil)
        else { return }
        let model = dir + "/model.int8.onnx"
        let tokens = dir + "/tokens.txt"
        guard FileManager.default.fileExists(atPath: model),
              FileManager.default.fileExists(atPath: tokens) else { return }
        let modelConfig = sherpaOnnxOfflineModelConfig(
            tokens: tokens, numThreads: 2, provider: "cpu", debug: 0,
            zipformerCtc: sherpaOnnxOfflineZipformerCtcModelConfig(model: model))
        var config = sherpaOnnxOfflineRecognizerConfig(
            featConfig: sherpaOnnxFeatureConfig(sampleRate: 16000, featureDim: 80),
            modelConfig: modelConfig, decodingMethod: "greedy_search")
        recognizer = SherpaOnnxOfflineRecognizer(config: &config)
#endif
    }

    private func transcribe(samples: [Float]) -> String {
#if ZAD_SHERPA
        guard let recognizer = recognizer, !samples.isEmpty else { return "" }
        let result = recognizer.decode(samples: samples, sampleRate: 16000)
        // CTC word-piece marker -> space, collapse whitespace (Android parity).
        let spaced = result.text.replacingOccurrences(of: "\u{2581}", with: " ")
        return spaced.split(separator: " ").joined(separator: " ")
#else
        return ""
#endif
    }
}
