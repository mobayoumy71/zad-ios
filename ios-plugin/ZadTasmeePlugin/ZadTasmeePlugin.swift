import Foundation
import AVFoundation
import Capacitor

/**
 ZadTasmee — iOS counterpart of Android ZadTasmeeBridge.java.
 Records 16 kHz mono PCM on-device and runs the Abdou/quran-asr-tiny
 model via sherpa-onnx (iOS xcframework), streaming transcripts to JS:
   partial / final / event / error  (see www/js/ios-bridge.js)

 STATUS: plugin shell + audio capture are implemented. The sherpa-onnx
 recognizer call is isolated in `transcribe(samples:)` and must be wired
 once the sherpa-onnx iOS xcframework is added to the Xcode project
 (scripts/fetch-sherpa-ios.sh + README "Tasmee (sherpa-onnx iOS)").
 Until then start() reports `unavailable` honestly instead of faking.
 */
@objc(ZadTasmeePlugin)
public class ZadTasmeePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ZadTasmeePlugin"
    public let jsName = "ZadTasmee"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setWidgetConfig", returnType: CAPPluginReturnPromise)
    ]

    private let engine = AVAudioEngine()
    private var running = false
    private var mode = "tasmee3"
    private var segment: [Float] = []
    private let decodeQueue = DispatchQueue(label: "zad.tasmee.decode")
    private var recognizerReady = false // set true after sherpa wiring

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
            if !self.recognizerReady {
                self.notifyListeners("error", data: ["code": "unavailable"])
                call.reject("unavailable: sherpa-onnx iOS framework not linked yet")
                return
            }
            self.startRecording()
            call.resolve()
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        let finalize = call.getBool("finalize") ?? false
        stopRecording(finalize: finalize)
        call.resolve()
    }

    @objc func setWidgetConfig(_ call: CAPPluginCall) {
        // Store in App Group for the future WidgetKit extension.
        if let config = call.getString("config"),
           let defaults = UserDefaults(suiteName: "group.com.movant.zad") {
            defaults.set(config, forKey: "zad-widget-config")
        }
        call.resolve()
    }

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
        segment.removeAll()
        let input = engine.inputNode
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32,
                                   sampleRate: 16000, channels: 1, interleaved: false)!
        input.installTap(onBus: 0, bufferSize: 4096, format: format) { [weak self] buffer, _ in
            guard let self = self, let ch = buffer.floatChannelData?[0] else { return }
            let n = Int(buffer.frameLength)
            self.segment.append(contentsOf: UnsafeBufferPointer(start: ch, count: n))
            // Partial decode every ~1s of audio; segment cap 12s like Android.
            if self.segment.count >= 16000 {
                let snapshot = self.segment
                self.decodeQueue.async { self.decodePartial(snapshot) }
            }
            if self.segment.count >= 16000 * 12 {
                let full = self.segment
                self.segment.removeAll()
                self.decodeQueue.async { self.decodeFinal(full) }
            }
        }
        engine.prepare()
        do { try engine.start(); running = true
             notifyListeners("event", data: ["name": "ready", "detail": ""])
        } catch {
            notifyListeners("error", data: ["code": "unavailable"])
        }
    }

    private func stopRecording(finalize: Bool) {
        if engine.isRunning {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
        }
        running = false
        if finalize && !segment.isEmpty {
            let full = segment
            segment.removeAll()
            decodeQueue.async { self.decodeFinal(full) }
        }
        try? AVAudioSession.sharedInstance().setActive(false)
    }

    private func decodePartial(_ samples: [Float]) {
        let text = transcribe(samples: samples)
        if !text.isEmpty { notifyListeners("partial", data: ["text": text]) }
    }
    private func decodeFinal(_ samples: [Float]) {
        let text = transcribe(samples: samples)
        notifyListeners("final", data: ["text": text])
    }

    /// TODO(sherpa): create OfflineRecognizer from bundle quran_asr/
    /// model.int8.onnx + tokens.txt (Zipformer CTC, 16kHz, featureDim 80,
    /// greedy_search — same config as Android SherpaQuranRunner.java),
    /// acceptWaveform(samples), decode, return result text with the CTC
    /// word-piece marker replaced by spaces.
    private func transcribe(samples: [Float]) -> String {
        return ""
    }
}
