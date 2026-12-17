import Foundation

enum SpeechSessionPhase { case recording, stopping, finished }
enum SpeechSessionAction { case none, restart, final }
enum SpeechSessionEvent {
    case beginTask
    case result(generation: Int, text: String, isFinal: Bool)
    case taskEnded(generation: Int)
    case stop
    case finish
}
struct SpeechSessionState {
    fileprivate(set) var generation = 0
    fileprivate(set) var phase = SpeechSessionPhase.recording
    fileprivate(set) var taskActive = false
    fileprivate var committed: [String] = []
    fileprivate var partial = ""
    var text: String { (committed + (partial.isEmpty ? [] : [partial])).joined(separator: " ") }

    fileprivate mutating func commit() {
        if !partial.isEmpty { committed.append(partial); partial = "" }
    }
    fileprivate mutating func update(_ value: String) {
        let next = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !next.isEmpty else { return }
        if startsAnotherSegment(partial, next) { commit() }
        partial = next
    }
}
struct SpeechSessionTransition {
    var state: SpeechSessionState
    var action = SpeechSessionAction.none
    var emitsPartial = false
}

// No microphone, timers, I/O, or framework recognition objects enter this reducer.
// A task boundary is authoritative; the text comparison only handles recognizers
// that reset their partial transcript without ending the task.
private func startsAnotherSegment(_ previous: String, _ next: String) -> Bool {
    func comparable(_ value: String) -> String {
        String(value.lowercased().unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) })
    }
    let old = comparable(previous), new = comparable(next)
    guard !old.isEmpty && !new.isEmpty && !new.hasPrefix(old) else { return false }
    let oldChars = Array(old), newChars = Array(new)
    let shared = zip(oldChars, newChars).prefix { $0.0 == $0.1 }.count
    // Preserve ordinary tail corrections and punctuation changes. A large shrink
    // or unrelated opening seals the old segment instead of deleting it. Text
    // alone cannot perfectly distinguish a correction from a new utterance.
    return shared * 5 < max(oldChars.count, newChars.count) * 3
}

func reduceSpeechSession(_ previous: SpeechSessionState, _ event: SpeechSessionEvent) -> SpeechSessionTransition {
    var state = previous
    var action = SpeechSessionAction.none
    var emitsPartial = false
    guard state.phase != .finished else { return SpeechSessionTransition(state: state) }
    switch event {
    case .beginTask:
        if state.phase == .recording && !state.taskActive {
            state.generation += 1
            state.taskActive = true
        }
    case .result(let generation, let text, let isFinal):
        guard state.taskActive && generation == state.generation else { break }
        state.update(text)
        emitsPartial = state.phase == .recording
        if isFinal {
            state.commit()
            state.taskActive = false
            if state.phase == .stopping { state.phase = .finished; action = .final }
            else { action = .restart }
        }
    case .taskEnded(let generation):
        guard state.taskActive && generation == state.generation else { break }
        state.commit()
        state.taskActive = false
        if state.phase == .stopping { state.phase = .finished; action = .final }
        else { action = .restart }
    case .stop:
        guard state.phase == .recording else { break }
        state.phase = .stopping
        if !state.taskActive { state.commit(); state.phase = .finished; action = .final }
    case .finish:
        guard state.phase == .stopping else { break }
        state.commit()
        state.taskActive = false
        state.phase = .finished
        action = .final
    }
    return SpeechSessionTransition(state: state, action: action, emitsPartial: emitsPartial)
}
