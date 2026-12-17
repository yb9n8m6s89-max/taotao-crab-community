// macOS speech input: one recording session, many recognition tasks.
// Only stdin "stop" / EOF or termination stops a healthy session.
import Foundation
import Speech
import AVFoundation

setvbuf(stdout, nil, _IOLBF, 0)

func emit(_ object: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: object),
       let line = String(data: data, encoding: .utf8) { print(line) }
}

let locale = Locale(identifier: CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "zh-CN")
let recognizer: SFSpeechRecognizer = {
    guard let value = SFSpeechRecognizer(locale: locale), value.isAvailable else {
        emit(["type": "error", "message": "这台 Mac 不支持该语言的语音识别"])
        exit(1)
    }
    return value
}()
recognizer.queue = .main
let engine = AVAudioEngine()
var state = SpeechSessionState()
var task: SFSpeechRecognitionTask?
var taskDelegate: RecognitionDelegate?
var tapInstalled = false
var restartWork: DispatchWorkItem?
var finishWork: DispatchWorkItem?
var emptyTasks = 0
var taskReceivedText = false

// Swapping the request and appending share this lock. A previous request cannot
// receive another buffer after endAudio(), even when the audio thread is active.
let requestLock = NSLock()
var audioRequest: SFSpeechAudioBufferRecognitionRequest?

final class RecognitionDelegate: NSObject, SFSpeechRecognitionTaskDelegate {
    let generation: Int
    init(generation: Int) { self.generation = generation }
    func speechRecognitionTask(_ task: SFSpeechRecognitionTask, didHypothesizeTranscription transcription: SFTranscription) {
        let text = transcription.formattedString
        DispatchQueue.main.async { handleTranscript(text, isFinal: false, generation: self.generation) }
    }
    func speechRecognitionTask(_ task: SFSpeechRecognitionTask, didFinishRecognition result: SFSpeechRecognitionResult) {
        let text = result.bestTranscription.formattedString
        DispatchQueue.main.async { handleTranscript(text, isFinal: true, generation: self.generation) }
    }
    func speechRecognitionTask(_ task: SFSpeechRecognitionTask, didFinishSuccessfully successfully: Bool) {
        let error = task.error
        DispatchQueue.main.async { handleTaskEnd(generation: self.generation, error: error) }
    }
    func speechRecognitionTaskWasCancelled(_ task: SFSpeechRecognitionTask) {
        DispatchQueue.main.async { handleTaskEnd(generation: self.generation, error: nil) }
    }
}

func endCurrentAudio() {
    requestLock.lock()
    let old = audioRequest
    audioRequest = nil
    requestLock.unlock()
    old?.endAudio()
}

func stopCapture() {
    engine.stop()
    if tapInstalled {
        engine.inputNode.removeTap(onBus: 0)
        tapInstalled = false
    }
    endCurrentAudio()
}

func clearTask() {
    endCurrentAudio()
    task?.cancel()
    task = nil
    taskDelegate = nil
}

func finishSession() {
    restartWork?.cancel(); restartWork = nil
    finishWork?.cancel(); finishWork = nil
    stopCapture()
    clearTask()
    emit(["type": "final", "text": state.text])
    exit(0)
}

func fail(_ message: String) {
    state = reduceSpeechSession(state, .stop).state
    state = reduceSpeechSession(state, .finish).state
    restartWork?.cancel(); finishWork?.cancel()
    stopCapture(); clearTask()
    emit(["type": "error", "message": message])
    exit(1)
}

func perform(_ action: SpeechSessionAction) {
    switch action {
    case .none: break
    case .final: finishSession()
    case .restart:
        clearTask()
        emptyTasks = taskReceivedText ? 0 : min(emptyTasks + 1, 4)
        let delay = emptyTasks == 0 ? 0.05 : min(2.0, 0.25 * pow(2.0, Double(emptyTasks - 1)))
        let generation = state.generation
        restartWork?.cancel()
        let work = DispatchWorkItem {
            guard state.phase == .recording, !state.taskActive, state.generation == generation else { return }
            restartWork = nil
            beginRecognitionTask()
        }
        restartWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }
}

func handleTranscript(_ text: String, isFinal: Bool, generation: Int) {
    guard state.taskActive, state.generation == generation, state.phase != .finished else { return }
    if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { taskReceivedText = true }
    let transition = reduceSpeechSession(state, .result(generation: generation, text: text, isFinal: isFinal))
    state = transition.state
    // The renderer treats a wire "final" event as stopping the microphone UI.
    if transition.emitsPartial { emit(["type": "partial", "text": state.text]) }
    perform(transition.action)
}

func handleTaskEnd(generation: Int, error: Error?) {
    guard state.taskActive, state.generation == generation, state.phase != .finished else { return }
    if state.phase == .recording {
        if SFSpeechRecognizer.authorizationStatus() != .authorized {
            fail("语音识别权限已关闭，请到系统设置重新允许")
        }
        if AVCaptureDevice.authorizationStatus(for: .audio) != .authorized {
            fail("麦克风权限已关闭，请到系统设置重新允许")
        }
        // Preserve the actionable Dictation-disabled error. Other recognition
        // task endings, including silence, restart with a bounded backoff.
        if let message = error?.localizedDescription,
           message.localizedCaseInsensitiveContains("dictation") && message.localizedCaseInsensitiveContains("disabled") {
            fail("语音识别出错：\(message)")
        }
    }
    let transition = reduceSpeechSession(state, .taskEnded(generation: generation))
    state = transition.state
    perform(transition.action)
}

func beginRecognitionTask() {
    guard state.phase == .recording, !state.taskActive else { return }
    state = reduceSpeechSession(state, .beginTask).state
    taskReceivedText = false
    let request = SFSpeechAudioBufferRecognitionRequest()
    request.shouldReportPartialResults = true
    if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
    if #available(macOS 13, *) { request.addsPunctuation = true }
    let delegate = RecognitionDelegate(generation: state.generation)
    taskDelegate = delegate // SFSpeechRecognitionTask does not retain its delegate.
    task = recognizer.recognitionTask(with: request, delegate: delegate)
    requestLock.lock(); audioRequest = request; requestLock.unlock()
}

func requestStop() {
    guard state.phase == .recording else { return }
    let transition = reduceSpeechSession(state, .stop)
    state = transition.state
    restartWork?.cancel(); restartWork = nil
    stopCapture()
    if transition.action == .final { finishSession() }
    // Below voice-manager's 2-second stop deadline; a final callback can finish sooner.
    let work = DispatchWorkItem {
        let done = reduceSpeechSession(state, .finish)
        state = done.state
        perform(done.action)
    }
    finishWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.2, execute: work)
}

func start() {
    guard state.phase == .recording, !tapInstalled else { return }
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0 && format.channelCount > 0 else {
        fail("无法打开麦克风：没有可用的音频输入"); return
    }
    input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
        requestLock.lock(); audioRequest?.append(buffer); requestLock.unlock()
        if let channel = buffer.floatChannelData?[0] {
            let count = Int(buffer.frameLength)
            var sum: Float = 0
            for i in stride(from: 0, to: count, by: 8) { sum += abs(channel[i]) }
            let level = min(1, sum / Float(max(1, count / 8)) * 12)
            DispatchQueue.main.async {
                if state.phase == .recording { emit(["type": "level", "value": level]) }
            }
        }
    }
    tapInstalled = true
    beginRecognitionTask()
    engine.prepare()
    do {
        try engine.start()
        emit(["type": "ready"])
    } catch { fail("无法打开麦克风：\(error.localizedDescription)") }
}

SFSpeechRecognizer.requestAuthorization { status in
    DispatchQueue.main.async {
        guard state.phase == .recording else { return }
        guard status == .authorized else {
            fail("没有语音识别权限，请到「系统设置 → 隐私与安全性 → 语音识别」里允许「桃桃的螃蟹」"); return
        }
        AVCaptureDevice.requestAccess(for: .audio) { ok in
            DispatchQueue.main.async {
                guard state.phase == .recording else { return }
                guard ok else {
                    fail("没有麦克风权限，请到「系统设置 → 隐私与安全性 → 麦克风」里允许「桃桃的螃蟹」"); return
                }
                start()
            }
        }
    }
}

let signalSources = [SIGTERM, SIGINT].map { number -> DispatchSourceSignal in
    signal(number, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
    source.setEventHandler { requestStop() }
    source.resume()
    return source
}
DispatchQueue.global().async {
    while let line = readLine() {
        if line.trimmingCharacters(in: .whitespaces) == "stop" {
            DispatchQueue.main.async { requestStop() }
            return
        }
    }
    DispatchQueue.main.async { requestStop() }
}

// No recording-session timeout: task final/end rotates the recognizer while
// prior segments survive pauses and recordings longer than two minutes.
RunLoop.main.run()
