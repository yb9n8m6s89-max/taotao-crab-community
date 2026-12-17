// macOS offline transcription of one complete WAV utterance (interrupt prefix + continuation).
// stdin: a single WAV file (mono 16 kHz PCM16, same limits as ordinary recordings).
// stdout: one JSON line {"text": "..."} on success, {"error": "..."} on failure.
// Pure in memory: the WAV is decoded into AVAudioPCMBuffer and fed to an
// SFSpeechAudioBufferRecognitionRequest with requiresOnDeviceRecognition=true (no cloud
// fallback even when on-device recognition is unavailable — that is reported as an error).
// No temp file, nothing uploaded, no second microphone. The recognition task is kept
// referenced and cancelled on timeout; callbacks are never blocked by a main-thread
// semaphore — a bounded main RunLoop spin waits for them instead.
import Foundation
import Speech
import AVFoundation

setvbuf(stdout, nil, _IOLBF, 0)

func emit(_ object: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: object),
       let line = String(data: data, encoding: .utf8) { print(line) }
}
func fail(_ message: String, code: Int32 = 1) -> Never {
    emit(["error": message])
    exit(code)
}

// --- bounded stdin read: at most limit+1 bytes, never unbounded memory ---
let limit = 10 * 1024 * 1024
var data = Data()
let inputHandle = FileHandle.standardInput
while true {
    let chunk = inputHandle.availableData
    if chunk.isEmpty { break }
    data.append(chunk)
    if data.count > limit { fail("录音超过大小上限") }
}
guard data.count >= 44, String(data: data.prefix(4), encoding: .ascii) == "RIFF",
      String(data: data.subdata(in: 8..<12), encoding: .ascii) == "WAVE" else {
    fail("录音需要使用WAV格式")
}

// --- walk RIFF chunks: require fmt (size >= 16) and even-length data, all bounds checked ---
var offset = 12, pcm = Data(), sawFmt = false, sawData = false, chunks = 0
while offset + 8 <= data.count {
    chunks += 1
    if chunks > 128 { fail("录音数据块无效") }
    let type = String(data: data.subdata(in: offset..<offset+4), encoding: .ascii) ?? ""
    let size = Int(data.subdata(in: offset+4..<offset+8).withUnsafeBytes {
        $0.loadUnaligned(fromByteOffset: 0, as: UInt32.self).littleEndian
    })
    let start = offset + 8
    guard start + size <= data.count else { fail("录音数据不完整") }
    if type == "fmt " {
        guard size >= 16 else { fail("录音格式头无效") }
        let head = data.subdata(in: start..<start+16).withUnsafeBytes { raw in
            (tag: raw.loadUnaligned(fromByteOffset: 0, as: UInt16.self).littleEndian,
             channels: raw.loadUnaligned(fromByteOffset: 2, as: UInt16.self).littleEndian,
             rate: raw.loadUnaligned(fromByteOffset: 4, as: UInt32.self).littleEndian,
             bits: raw.loadUnaligned(fromByteOffset: 14, as: UInt16.self).littleEndian)
        }
        guard head.tag == 1, head.channels == 1, head.rate == 16000, head.bits == 16 else {
            fail("录音需要使用16k单声道16位WAV格式")
        }
        sawFmt = true
    } else if type == "data" {
        guard size >= 2, size % 2 == 0 else { fail("录音数据长度无效") }
        pcm = data.subdata(in: start..<start+size)
        sawData = true
    }
    offset = start + size + (size % 2)
}
guard sawFmt, sawData, pcm.count >= 2 else { fail("录音数据不完整") }
data.resetBytes(in: 0..<data.count) // the raw copy is wiped once decoded

guard let format = AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1),
      let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(pcm.count/2)) else {
    fail("音频缓冲创建失败")
}
let frames = pcm.count / 2
buffer.frameLength = AVAudioFrameCount(frames)
let channel = buffer.floatChannelData![0]
pcm.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
    for i in 0..<frames {
        let sample = raw.loadUnaligned(fromByteOffset: i*2, as: Int16.self)
        channel[i] = Float(Int32(sample)) / 32768.0
    }
}
pcm.resetBytes(in: 0..<pcm.count)

// --- availability first: fail fast before any permission prompt or wait ---
// No bundle guard here: the packed helper (Resources/app/build) inherits the parent app's
// TCC authorization exactly like speech-helper. A bare CLI without that grant may be
// aborted by TCC — automation treats that as NOT RUN, never as a transcription result.
guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN")), recognizer.isAvailable else {
    fail("这台 Mac 不支持中文本机语音识别")
}
// Fail immediately when on-device recognition is unavailable for the locale — never wait
// for a task that can only fail, and never fall back to the network.
guard recognizer.supportsOnDeviceRecognition else {
    fail("这台 Mac 不支持中文离线识别（本机模型未提供）")
}

// --- authorization after parsing: bounded RunLoop spin, no blocking semaphore ---
var authStatus = SFSpeechRecognizerAuthorizationStatus.notDetermined
let authLock = NSLock()
SFSpeechRecognizer.requestAuthorization { status in
    authLock.lock(); authStatus = status; authLock.unlock()
}
let authDeadline = Date().addingTimeInterval(10)
while authStatus == .notDetermined && Date() < authDeadline {
    RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.05))
}
guard authStatus == .authorized else {
    fail("没有语音识别权限（\(authStatus.rawValue)），请到「系统设置 → 隐私与安全性 → 语音识别」里允许「桃桃的螃蟹」")
}
// --- recognition: strong task reference, bounded RunLoop, cancel on timeout ---
final class State: NSObject, SFSpeechRecognitionTaskDelegate {
    let lock = NSLock()
    var text: String?
    var failed = false
    var finished = false
    func speechRecognitionTask(_ task: SFSpeechRecognitionTask, didFinishRecognition result: SFSpeechRecognitionResult) {
        lock.lock(); text = result.bestTranscription.formattedString; finished = true; lock.unlock()
    }
    func speechRecognitionTask(_ task: SFSpeechRecognitionTask, didFinishSuccessfully successfully: Bool) {
        lock.lock(); if !successfully { failed = true }; finished = true; lock.unlock()
    }
    func speechRecognitionTaskWasCancelled(_ task: SFSpeechRecognitionTask) {
        lock.lock(); finished = true; lock.unlock()
    }
}
let state = State()
let request = SFSpeechAudioBufferRecognitionRequest()
request.shouldReportPartialResults = false
request.requiresOnDeviceRecognition = true
// Feed at most one second per append, mirroring a streamed utterance.
let chunkFrames = 16000
var cursor = 0
while cursor < frames {
    let count = min(chunkFrames, frames - cursor)
    if let slice = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)) {
        slice.frameLength = AVAudioFrameCount(count)
        memcpy(slice.floatChannelData![0], channel + cursor, MemoryLayout<Float>.size * count)
        request.append(slice)
    }
    cursor += count
}
request.endAudio()
let task = recognizer.recognitionTask(with: request, delegate: state) // strong reference kept
let deadline = Date().addingTimeInterval(50)
while !state.finished && Date() < deadline {
    RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.05))
}
if !state.finished {
    task.cancel()
    fail("本机识别超时未完成")
}
state.lock.lock(); let failed = state.failed, transcript = state.text; state.lock.unlock()
guard !failed, let transcript, !transcript.isEmpty else { fail("本机识别未完成") }
emit(["text": transcript])
exit(0)
