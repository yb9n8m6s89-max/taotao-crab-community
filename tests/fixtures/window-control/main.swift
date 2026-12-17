import AppKit

// A temporary accessory app with two independent windows. orderBack leaves
// the user's active application and focus intact.
class Target: NSObject {
    var windows = [NSWindow]()
    var fields = [NSTextField]()
    var results = [NSTextField]()
    var popped = [0, 0]
    @objc func pop(_ sender: NSButton) {
        let panel = sender.tag
        sender.isEnabled = false
        popped[panel] += 1
        results[panel].stringValue = "Popped " + String(popped[panel]) + "/120"
    }
    @objc func submit(_ sender: NSButton) {
        results[sender.tag].stringValue = "Saved: " + fields[sender.tag].stringValue
    }
    func show(_ i: Int) {
        let bubbles = CommandLine.arguments.contains("--bubbles")
        let w = NSPanel(contentRect: NSRect(x: 40 + i * 260, y: 40, width: bubbles ? 750 : 245, height: bubbles ? 360 : 115),
                         styleMask: [.titled, .nonactivatingPanel], backing: .buffered, defer: false)
        w.hidesOnDeactivate = false
        w.title = "Crab Fixture \(i)"
        let field = NSTextField(frame: NSRect(x: 8, y: 77, width: 220, height: 25))
        field.stringValue = "Initial \(i)"
        let button = NSButton(title: "Save", target: self, action: #selector(submit(_:)))
        button.frame = NSRect(x: 8, y: 42, width: 90, height: 29)
        button.tag = i
        let result = NSTextField(labelWithString: "Waiting")
        result.frame = NSRect(x: 10, y: 10, width: 220, height: 24)
        for control in [field, button, result] { w.contentView!.addSubview(control) }
        windows.append(w); fields.append(field); results.append(result)
        if bubbles {
            for n in 0..<120 {
                let bubble = NSButton(title: "第" + String(n / 12 + 1) + "行第" + String(n % 12 + 1) + "列",
                                      target: self, action: #selector(pop(_:)))
                bubble.frame = NSRect(x: n % 12 * 62, y: 113 + n / 12 * 24, width: 62, height: 24)
                bubble.tag = i
                w.contentView!.addSubview(bubble)
            }
        }
        w.orderBack(nil)
    }
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
// A foreground activation is a test failure, even if the MCP later restores focus.
let activationObserver = NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification, object: app, queue: nil) { _ in
    FileHandle.standardError.write(Data("Fixture unexpectedly became active\n".utf8))
    exit(11)
}
let target = Target()
DispatchQueue.main.async {
    target.show(0)
    target.show(1)
    print("READY")
    fflush(stdout)
}
app.run()
