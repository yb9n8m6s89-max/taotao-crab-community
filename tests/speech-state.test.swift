import Foundation

@main
struct SpeechStateTests {
    static func main() {
        var failed = false
        func check(_ name: String, _ run: (_ expect: (Bool, String) -> Void) -> Void) {
            var errors: [String] = []
            run { condition, message in if !condition { errors.append(message) } }
            if !errors.isEmpty { failed = true }
            let data = try! JSONSerialization.data(withJSONObject: ["name": name, "errors": errors])
            print(String(data: data, encoding: .utf8)!)
        }
        func apply(_ state: inout SpeechSessionState, _ event: SpeechSessionEvent) -> SpeechSessionAction {
            let next = reduceSpeechSession(state, event)
            state = next.state
            return next.action
        }

        for pause in [1, 3, 10] {
            check("C4 \(pause)s pauses preserve three recognizer segments") { expect in
                var state = SpeechSessionState()
                _ = apply(&state, .beginTask)
                // Virtual timestamps: no real sleeping or microphone use.
                let sequence: [(Int, String)] = [(0, "第一句话比较长。"), (pause, "第二句。"), (pause * 2, "第三句。")]
                for (_, text) in sequence { _ = apply(&state, .result(generation: 1, text: text, isFinal: false)) }
                expect(state.text == "第一句话比较长。 第二句。 第三句。", state.text)
                expect(state.phase == .recording, "a pause must not stop the session")
            }
        }
        check("C4 extending and correcting a partial do not duplicate a sentence") { expect in
            var state = SpeechSessionState(); _ = apply(&state, .beginTask)
            for text in ["我们", "我们明天去北京", "我们明天去背景", "我们明天去北京。"] {
                _ = apply(&state, .result(generation: 1, text: text, isFinal: false))
            }
            expect(state.text == "我们明天去北京。", state.text)
        }
        check("C4 a substantial shrink starts another segment even with a shared opening") { expect in
            var state = SpeechSessionState(); _ = apply(&state, .beginTask)
            for text in ["我们今天先去检查所有代码。", "我们", "我们明天跑测试。"] {
                _ = apply(&state, .result(generation: 1, text: text, isFinal: false))
            }
            expect(state.text == "我们今天先去检查所有代码。 我们明天跑测试。", state.text)
        }
        check("C4 punctuation and empty updates preserve the current partial") { expect in
            var state = SpeechSessionState(); _ = apply(&state, .beginTask)
            for text in ["hello world", "Hello, world!", "", "   "] {
                _ = apply(&state, .result(generation: 1, text: text, isFinal: false))
            }
            expect(state.text == "Hello, world!", state.text)
        }
        check("C4 final commits once, restarts, and preserves intentionally repeated speech") { expect in
            var state = SpeechSessionState(); _ = apply(&state, .beginTask)
            expect(apply(&state, .result(generation: 1, text: "好的。", isFinal: true)) == .restart, "segment final should restart")
            expect(apply(&state, .result(generation: 1, text: "好的。", isFinal: true)) == .none, "duplicate final must be ignored")
            _ = apply(&state, .beginTask)
            expect(state.generation == 2, "new task needs a new generation")
            _ = apply(&state, .result(generation: 2, text: "好的。", isFinal: true))
            expect(state.text == "好的。 好的。", state.text)
            expect(state.phase == .recording, "a segment final is not a session final")
        }
        check("C4 task end without final restarts and old callbacks cannot overwrite new text") { expect in
            var state = SpeechSessionState(); _ = apply(&state, .beginTask)
            _ = apply(&state, .result(generation: 1, text: "前文。", isFinal: false))
            expect(apply(&state, .taskEnded(generation: 1)) == .restart, "natural end must restart")
            _ = apply(&state, .beginTask)
            _ = apply(&state, .result(generation: 2, text: "后文。", isFinal: false))
            _ = apply(&state, .result(generation: 1, text: "过期回调", isFinal: true))
            expect(apply(&state, .taskEnded(generation: 1)) == .none, "old end cannot rotate current task")
            expect(state.text == "前文。 后文。", state.text)
            expect(state.generation == 2, "old callback must not create a task")
        }
        check("C4 duplicate task starts cannot create concurrent recognition tasks") { expect in
            var state = SpeechSessionState(); _ = apply(&state, .beginTask)
            _ = apply(&state, .beginTask)
            expect(state.generation == 1, "duplicate start created another generation")
        }
        check("C4 stop allows one final refinement and never restarts") { expect in
            var state = SpeechSessionState(); _ = apply(&state, .beginTask)
            _ = apply(&state, .result(generation: 1, text: "结束", isFinal: false))
            _ = apply(&state, .stop)
            expect(state.phase == .stopping, "stop should allow a bounded final drain")
            expect(apply(&state, .result(generation: 1, text: "结束。", isFinal: true)) == .final, "stop final should finish")
            expect(state.text == "结束。", state.text)
            expect(apply(&state, .finish) == .none, "deadline must not emit a second final")
            _ = apply(&state, .beginTask)
            _ = apply(&state, .result(generation: 2, text: "晚到", isFinal: false))
            expect(state.phase == .finished && state.text == "结束。", "late event changed finished session")
        }
        check("C4 stop during a scheduled restart finishes instead of reopening") { expect in
            var state = SpeechSessionState(); _ = apply(&state, .beginTask)
            _ = apply(&state, .result(generation: 1, text: "已确认。", isFinal: true))
            expect(apply(&state, .stop) == .final, "idle restart gap should stop immediately")
            _ = apply(&state, .beginTask)
            expect(state.generation == 1 && state.phase == .finished, "scheduled restart survived stop")
        }
        check("C4 stop deadline preserves partial text when the recognizer never finishes") { expect in
            var state = SpeechSessionState(); _ = apply(&state, .beginTask)
            _ = apply(&state, .result(generation: 1, text: "最后这一句", isFinal: false))
            _ = apply(&state, .stop)
            expect(apply(&state, .finish) == .final, "stop deadline should finish")
            expect(state.text == "最后这一句", state.text)
        }
        check("C4 an empty natural task end keeps listening") { expect in
            var state = SpeechSessionState(); _ = apply(&state, .beginTask)
            expect(apply(&state, .taskEnded(generation: 1)) == .restart, "silence is not a user stop")
            _ = apply(&state, .beginTask)
            expect(state.phase == .recording && state.generation == 2, "quiet task did not reopen")
        }
        check("C4 only active recording emits partial events, including a segment final") { expect in
            var state = SpeechSessionState(); _ = apply(&state, .beginTask)
            let segment = reduceSpeechSession(state, .result(generation: 1, text: "前段。", isFinal: true))
            expect(segment.emitsPartial && segment.action == .restart, "natural final must be a cumulative partial")
            state = segment.state; _ = apply(&state, .beginTask); _ = apply(&state, .stop)
            let draining = reduceSpeechSession(state, .result(generation: 2, text: "末段。", isFinal: false))
            expect(!draining.emitsPartial && draining.state.text == "前段。 末段。", "stop drain must retain text without partial output")
            state = draining.state; _ = apply(&state, .finish)
            let late = reduceSpeechSession(state, .result(generation: 2, text: "过期。", isFinal: false))
            expect(!late.emitsPartial && late.state.text == "前段。 末段。", "late callback emitted after final")
        }
        exit(failed ? 1 : 0)
    }
}
