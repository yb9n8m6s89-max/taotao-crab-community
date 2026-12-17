import Foundation
import AVFoundation
import Darwin

final class WakePCMConverter {
    let target: AVAudioFormat
    let converter: AVAudioConverter
    let output: AVAudioPCMBuffer
    let inputSlice: AVAudioPCMBuffer
    init?(_ source: AVAudioFormat) {
        guard source.sampleRate > 0, source.channelCount > 0, source.channelCount <= 8,
              let target = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: source, to: target),
              let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: 16384),
              let inputSlice = AVAudioPCMBuffer(pcmFormat: source, frameCapacity: 32768) else { return nil }
        converter.primeMethod = .none
        self.target = target; self.converter = converter; self.output = output; self.inputSlice = inputSlice
    }
    func convert(_ input: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard input.frameLength <= 32768,
              ceil(Double(input.frameLength) * 16000 / input.format.sampleRate) + 64 <= 16384 else { return nil }
        var offset: AVAudioFrameCount = 0
        var error: NSError?
        output.frameLength = 0
        let status = converter.convert(to: output, error: &error) { requested, outStatus in
            guard offset < input.frameLength else { outStatus.pointee = .noDataNow; return nil }
            // The converter may ask for fewer frames than the hardware tap supplied.
            // Returning the entire tap buffer silently loses its unused tail.
            let count = min(requested, input.frameLength - offset)
            self.inputSlice.frameLength = count
            let sourceBuffers = UnsafeMutableAudioBufferListPointer(input.mutableAudioBufferList)
            let destinationBuffers = UnsafeMutableAudioBufferListPointer(self.inputSlice.mutableAudioBufferList)
            let stride = Int(input.format.streamDescription.pointee.mBytesPerFrame)
            for i in 0..<sourceBuffers.count {
                guard let source = sourceBuffers[i].mData, let destination = destinationBuffers[i].mData else { outStatus.pointee = .noDataNow; return nil }
                memcpy(destination, source.advanced(by: Int(offset) * stride), Int(count) * stride)
            }
            offset += count; outStatus.pointee = .haveData; return self.inputSlice
        }
        return error == nil && status != .error ? output : nil
    }
}

// This helper only writes 16 kHz mono Float32 PCM to its worker's pipe.
// There is no file recording, speech service, networking or transcription.
if CommandLine.arguments == [CommandLine.arguments[0], "--version"] {
    print("wake-capture 1 pcm_f32le 16000 mono")
    exit(0)
}
// Offline build diagnostic. This branch never creates an audio engine/device.
if CommandLine.arguments == [CommandLine.arguments[0], "--self-test"] {
    guard let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 48000, channels: 1, interleaved: false),
          let input = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4800),
          let converter = WakePCMConverter(format) else { exit(2) }
    input.frameLength = 4800
    for i in 0..<4800 { input.floatChannelData![0][i] = Float(sin(Double(i) * 0.1)) * 0.1 }
    guard let first = converter.convert(input) else { exit(2) }
    let warmupFrames = first.frameLength
    guard let result = converter.convert(input) else { exit(2) }
    let finite = (0..<Int(result.frameLength)).allSatisfy { result.floatChannelData![0][$0].isFinite }
    print("{\"sampleRate\":16000,\"channels\":1,\"frames\":\(result.frameLength),\"warmupFrames\":\(warmupFrames),\"finite\":\(finite)}")
    exit(0)
}
guard CommandLine.arguments.count == 1 else { exit(2) }
let control = FileHandle(fileDescriptor: 3, closeOnDealloc: false)
let audio = FileHandle.standardOutput
let engine = AVAudioEngine()
let stateLock = NSLock()
var closing = false
var tapInstalled = false
var armed = false
var signals: [DispatchSourceSignal] = []

@Sendable func report(_ value: [String: String]) {
    guard let data = try? JSONSerialization.data(withJSONObject: value) else { return }
    do { try control.write(contentsOf: data + Data([10])) } catch { exit(1) }
}
func finish(_ code: String? = nil) {
    stateLock.lock()
    if closing { stateLock.unlock(); return }
    closing = true; armed = false
    stateLock.unlock()
    if let code = code { report(["type": "error", "code": code]) }
    if tapInstalled { engine.inputNode.removeTap(onBus: 0); tapInstalled = false }
    engine.stop()
    exit(code == nil ? 0 : 1)
}
for sig in [SIGTERM, SIGINT] {
    signal(sig, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
    source.setEventHandler { finish() }; source.resume(); signals.append(source)
}
signal(SIGPIPE, SIG_IGN)

func beginCapture() {
    let input = engine.inputNode
    let source = input.outputFormat(forBus: 0)
    guard let converter = WakePCMConverter(source) else { finish("VOICE_WAKE_FAILED"); return }
    // One bounded conversion/write runs on the audio callback. No accumulated queue.
    input.installTap(onBus: 0, bufferSize: 1024, format: source) { buffer, _ in
        stateLock.lock(); let permitted = armed && !closing; stateLock.unlock()
        guard permitted else { return }
        guard let converted = converter.convert(buffer), let floats = converted.floatChannelData?[0] else {
            DispatchQueue.main.async { finish("VOICE_WAKE_FAILED") }; return
        }
        if converted.frameLength > 0 {
            let count = Int(converted.frameLength) * MemoryLayout<Float>.size
            guard count <= 65536 else { DispatchQueue.main.async { finish("VOICE_WAKE_FAILED") }; return }
            do { try audio.write(contentsOf: Data(bytes: floats, count: count)) }
            catch { DispatchQueue.main.async { finish("VOICE_WAKE_FAILED") } }
            memset(floats, 0, count)
        }
    }
    tapInstalled = true
    do {
        engine.prepare(); try engine.start()
        report(["type": "ready"])
        stateLock.lock(); armed = true; stateLock.unlock()
    } catch { finish("VOICE_WAKE_FAILED") }
}
switch AVCaptureDevice.authorizationStatus(for: .audio) {
case .authorized: beginCapture()
case .notDetermined:
    AVCaptureDevice.requestAccess(for: .audio) { granted in
        DispatchQueue.main.async { if granted { beginCapture() } else { finish("VOICE_WAKE_PERMISSION") } }
    }
default: finish("VOICE_WAKE_PERMISSION")
}
RunLoop.main.run()
