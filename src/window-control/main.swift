import AppKit
import ApplicationServices
import Foundation
import ScreenCaptureKit
import Vision

// A session holds real AX references. Element numbers and paths can change if
// a table is sorted, a sheet closes, or another conversation acts in parallel.
typealias JSON = [String: Any]
struct Failure: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}
struct WindowTarget {
    let app: NSRunningApplication
    let ax: AXUIElement
}
struct Control {
    let window: String
    let ax: AXUIElement
}
var windows = [String: WindowTarget]()
var controls = [String: Control]()
struct ButtonGroup {
    let window: String
    let buttons: [String]
    let labels: [String]
}
var buttonGroups = [String: ButtonGroup]()

func attr(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success ? value : nil
}
func str(_ element: AXUIElement, _ key: String) -> String {
    (attr(element, key) as? String) ?? ""
}
func text(_ element: AXUIElement, _ key: String) -> String {
    String(str(element, key).prefix(512))
}
func trusted() throws {
    guard AXIsProcessTrusted() else {
        throw Failure("Accessibility permission required. In macOS Privacy & Security > Accessibility, enable the app launching this MCP and restart the chat.")
    }
}
func appWindows(_ app: NSRunningApplication) throws -> [AXUIElement] {
    guard !app.isTerminated else { throw Failure("Application terminated. List windows again.") }
    let ax = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(ax, 1.5)
    var value: CFTypeRef?
    let result = AXUIElementCopyAttributeValue(ax, kAXWindowsAttribute as CFString, &value)
    guard result == .success, let items = value as? [AXUIElement] else {
        throw Failure("Cannot read application windows (AX error \(result.rawValue)).")
    }
    return items
}
func argument(_ args: JSON, _ key: String) throws -> String {
    guard let value = args[key] as? String, !value.isEmpty else { throw Failure("Missing " + key) }
    return value
}
@MainActor
func resolve(_ id: String) throws -> WindowTarget {
    try trusted()
    guard let win = windows[id], try appWindows(win.app).contains(where: { CFEqual($0, win.ax) }) else {
        throw Failure("Window closed or unknown. List windows again.")
    }
    return win
}
func actionNames(_ element: AXUIElement) -> [String] {
    var value: CFArray?
    guard AXUIElementCopyActionNames(element, &value) == .success else { return [] }
    return value as? [String] ?? []
}
func secure(_ element: AXUIElement) -> Bool {
    str(element, kAXSubroleAttribute) == kAXSecureTextFieldSubrole
}
func canSetText(_ element: AXUIElement) -> Bool {
    guard [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole].contains(str(element, kAXRoleAttribute)), !secure(element) else { return false }
    var settable = DarwinBoolean(false)
    return AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &settable) == .success && settable.boolValue
}
@MainActor
func inspect(_ id: String, _ win: WindowTarget, compact: Bool) -> JSON {
    buttonGroups = buttonGroups.filter { $0.value.window != id }
    controls = controls.filter { $0.value.window != id }
    var items = [JSON]()
    var queue: [(AXUIElement, Int?)] = [(win.ax, nil)]
    var visited = Set<AXUIElement>()
    var cursor = 0, truncated = false
    while cursor < queue.count {
        let (element, parent) = queue[cursor]
        cursor += 1
        guard visited.insert(element).inserted else { continue }
        let index = items.count
        let token = UUID().uuidString
        var row: JSON = ["element": token, "role": str(element, kAXRoleAttribute)]
        if let parent { row["parent"] = parent }
        for (name, key) in [("title", kAXTitleAttribute), ("label", kAXDescriptionAttribute)] {
            let s = text(element, key)
            if !s.isEmpty { row[name] = s }
        }
        if !secure(element) {
            if let raw = attr(element, kAXValueAttribute) {
                if let s = raw as? String { row["value"] = String(s.prefix(1024)) }
                else if let n = raw as? NSNumber { row["value"] = n }
            }
            if actionNames(element).contains(kAXPressAction) { row["pressable"] = true }
            if canSetText(element) { row["editable"] = true }
        }
        if let enabled = attr(element, kAXEnabledAttribute) as? Bool { row["enabled"] = enabled }
        controls[token] = Control(window: id, ax: element)
        items.append(row)
        let children = attr(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
        let room = max(0, 400 - queue.count)
        if children.count > room { truncated = true }
        queue += children.prefix(room).map { ($0, index) }
    }
    guard compact else { return ["window": id, "elements": items, "truncated": truncated] }
    // Group enabled sibling buttons whose titles differ only by numbers.
    var siblings = [Int: [String: [Int]]]()
    for (index, row) in items.enumerated() {
        if row["role"] as? String == kAXButtonRole, row["pressable"] as? Bool == true,
           row["enabled"] as? Bool != false, let parent = row["parent"] as? Int {
            let title = row["title"] as? String ?? row["label"] as? String ?? ""
            if !title.isEmpty {
                let pattern = title.replacingOccurrences(of: "[0-9]+", with: "#", options: .regularExpression)
                siblings[parent, default: [:]][pattern, default: []].append(index)
            }
        }
    }
    var grouped = Set<Int>(), groups = [JSON]()
    let families = siblings.flatMap { parent, patterns in patterns.values.map { (parent, $0) } }
    for (parent, indices) in families.sorted(by: { $0.1[0] < $1.1[0] }) where indices.count >= 3 {
        let labels = indices.map { items[$0]["title"] as? String ?? items[$0]["label"] as? String ?? "" }
        let prefix = labels.dropFirst().reduce(labels[0]) { $0.commonPrefix(with: $1) }
        let token = UUID().uuidString
        let ids = indices.compactMap { items[$0]["element"] as? String }
        if !truncated && !readOnly { buttonGroups[token] = ButtonGroup(window: id, buttons: ids, labels: labels) }
        var group: JSON = ["parent_index": parent, "count": ids.count, "prefix": prefix,
                           "first": labels[0], "last": labels[labels.count - 1]]
        if buttonGroups[token] != nil { group["group"] = token }
        groups.append(group)
        grouped.formUnion(indices)
    }
    let remaining = items.enumerated().compactMap { index, row -> JSON? in
        guard !grouped.contains(index) else { return nil }
        return row.merging(["index": index]) { a, _ in a }
    }
    return ["window": id, "elements": remaining, "button_groups": groups, "truncated": truncated]
}
func rect(_ element: AXUIElement) -> CGRect? {
    guard let p = attr(element, kAXPositionAttribute), let s = attr(element, kAXSizeAttribute),
          CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
    var position = CGPoint.zero, size = CGSize.zero
    guard AXValueGetValue(p as! AXValue, .cgPoint, &position), AXValueGetValue(s as! AXValue, .cgSize, &size) else { return nil }
    return CGRect(origin: position, size: size)
}
func matches(_ a: CGRect, _ b: CGRect) -> Bool {
    abs(a.minX - b.minX) < 1 && abs(a.minY - b.minY) < 1 && abs(a.width - b.width) < 1 && abs(a.height - b.height) < 1
}
@available(macOS 14, *)
func shot(_ target: WindowTarget) async throws -> CGImage {
    guard CGPreflightScreenCaptureAccess() else { throw Failure("Window screenshot requires Screen Recording permission for the app launching this MCP. Enable it in macOS Privacy & Security, then restart the chat.") }
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
    // AX and ScreenCaptureKit have distinct public identifiers. Cross-check both
    // directions and fail closed if duplicate windows make the match ambiguous.
    let title = str(target.ax, kAXTitleAttribute)
    guard let bounds = rect(target.ax),
          let twins = try? appWindows(target.app).filter({ str($0, kAXTitleAttribute) == title && rect($0).map { matches($0, bounds) } == true }),
          twins.count == 1, CFEqual(twins[0], target.ax) else { throw Failure("Window moved, closed or ambiguous. Inspect it again.") }
    let choices = content.windows.filter {
        $0.owningApplication?.processID == target.app.processIdentifier && ($0.title ?? "") == title && matches($0.frame, bounds)
    }
    guard choices.count == 1 else { throw Failure("Cannot uniquely match this window for capture. No image was captured.") }
    let w = choices[0], config = SCStreamConfiguration()
    let scale = min(1, 1536 / max(bounds.width, bounds.height, 1))
    config.width = max(1, Int(bounds.width * scale))
    config.height = max(1, Int(bounds.height * scale))
    config.showsCursor = false
    config.ignoreShadowsSingleWindow = true
    if #available(macOS 14.2, *) { config.includeChildWindows = false }
    return try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: w), configuration: config)
}

// OCR observations describe pixels only. They must never become AX handles.
func visualText(_ cg: CGImage) -> JSON {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
    do {
        try VNImageRequestHandler(cgImage: cg).perform([request])
        let observations = request.results ?? []
        let lines: [String] = observations.prefix(120).compactMap { observation in
            observation.topCandidates(1).first.map { String($0.string.prefix(240)) }
        }
        return ["source": "window_ocr", "width": cg.width, "height": cg.height,
                "recognized_regions": observations.count, "lines": lines, "truncated": observations.count > 120]
    } catch {
        return ["source": "window_ocr", "error": error.localizedDescription]
    }
}
func schema(_ name: String, _ description: String, _ parameters: [(String, String)]) -> JSON {
    let props = Dictionary(uniqueKeysWithValues: parameters.map { ($0.0, ["type": "string", "description": $0.1]) })
    return ["name": name, "description": description, "inputSchema": ["type": "object", "properties": props, "required": parameters.map { $0.0 }, "additionalProperties": false]]
}
let windowArg = ("window", "Window handle from list_windows in this MCP session")
let controlArgs = [windowArg, ("element", "Element handle from the latest read_window for this window")]
let readOnly = CommandLine.arguments.dropFirst().contains("--read-only") || ProcessInfo.processInfo.environment["CD_HELPER_READ_ONLY"] == "1"
let mutationTools: Set<String> = ["launch_app", "press", "set_text", "press_many"]
let windowSchema: JSON = ["type": "string", "description": windowArg.1]
let readTool: JSON = ["name": "read_window", "description": "Read controls and values. Prefer compact:true for repeated buttons. Read once, act, then verify the resulting state. Parent refers to the original row index.",
    "inputSchema": ["type": "object", "required": ["window"], "additionalProperties": false,
                    "properties": ["window": windowSchema, "compact": ["type": "boolean", "description": "Summarize named sibling button groups, with first/last titles, count and one-use handle. Omit or set false to inspect every button."]]]]
let batchTool: JSON = ["name": "press_many", "description": "Press one previously inspected group of sibling buttons once each, in snapshot order. Only use if the user intended ALL members. Check first/last titles, prefix and count. Stops at the first changed or failed control. Inspect final state before any further action.",
    "inputSchema": ["type": "object", "required": ["window", "group", "expected_count"], "additionalProperties": false,
                    "properties": ["window": windowSchema, "group": ["type": "string", "description": "One-use handle from compact read_window"], "expected_count": ["type": "integer", "minimum": 3, "maximum": 400]]]]
let toolList = [
    schema("list_apps", "List running GUI applications and bundle IDs. No window content.", []),
    schema("launch_app", "Launch an installed GUI app by its exact bundle identifier without requesting foreground activation. Use for a requested app that is not running. Then list its windows.", [("bundle_id", "Exact installed application bundle identifier, for example com.apple.Music")]),
    schema("list_windows", "List windows belonging to the exact requested application bundle. Handles last for this session.", [("bundle_id", "Exact application bundle identifier from list_apps")]),
    readTool, batchTool,
    schema("press", "Press the selected enabled accessibility control in this window. Does not synthesize mouse events or activate the application.", controlArgs),
    schema("set_text", "Replace the entire value of a writable text field in the selected window. Does not type into a focused control or use the clipboard.", controlArgs + [("text", "New complete field value, including empty string")]),
    schema("screenshot", "Capture the selected window once. Returns JPEG and locally recognized visible text for models without image input. Use when read_window exposes only window decorations. No text detected is inconclusive. Recognized text cannot be pressed as an AX control. Requires macOS 14+ and Screen Recording permission.", [windowArg])
].filter { !readOnly || !mutationTools.contains($0["name"] as? String ?? "") }
func textResult(_ data: Any) throws -> JSON {
    let bytes = try JSONSerialization.data(withJSONObject: data)
    return ["content": [["type": "text", "text": String(decoding: bytes, as: UTF8.self)]]]
}
@MainActor
func toolCall(_ name: String, _ args: JSON) async throws -> JSON {
    if readOnly && mutationTools.contains(name) {
        throw Failure("This window MCP session is read-only. Start a writable chat to perform an action.")
    }
    switch name {
    case "list_apps":
        return try textResult(NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular && $0.bundleIdentifier != nil }.map { ["name": $0.localizedName ?? "", "bundle_id": $0.bundleIdentifier!] })
    case "launch_app":
        let bundle = try argument(args, "bundle_id")
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle),
              Bundle(url: url)?.bundleIdentifier == bundle else { throw Failure("No installed app matches this bundle ID.") }
        let options = NSWorkspace.OpenConfiguration()
        options.activates = false
        options.createsNewApplicationInstance = false
        let app = try await NSWorkspace.shared.openApplication(at: url, configuration: options)
        return try textResult(["bundle_id": bundle, "pid": app.processIdentifier])
    case "list_windows":
        try trusted()
        let bundle = try argument(args, "bundle_id")
        let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundle)
        var result = [JSON]()
        // Drop only dead handles. Listing windows never silently rebinds a handle.
        windows = windows.filter { !$0.value.app.isTerminated }
        for app in apps {
            let current = try appWindows(app)
            windows = windows.filter { $0.value.app.processIdentifier != app.processIdentifier || current.contains($0.value.ax) }
            for ax in current {
                let existing = windows.first { $0.value.app.processIdentifier == app.processIdentifier && CFEqual($0.value.ax, ax) }
                let id = existing?.key ?? UUID().uuidString
                windows[id] = WindowTarget(app: app, ax: ax)
                result.append(["window": id, "pid": app.processIdentifier, "title": text(ax, kAXTitleAttribute)])
            }
        }
        controls = controls.filter { windows[$0.value.window] != nil }
        buttonGroups = buttonGroups.filter { windows[$0.value.window] != nil }
        return try textResult(result)
    case "read_window", "screenshot", "press", "set_text", "press_many":
        let id = try argument(args, "window"), win = try resolve(id)
        if name == "read_window" { return try textResult(inspect(id, win, compact: args["compact"] as? Bool == true)) }
        if name == "screenshot" {
            guard #available(macOS 14, *) else { throw Failure("Window screenshots require macOS 14 or later.") }
            let cg = try await shot(win)
            guard let jpeg = NSBitmapImageRep(cgImage: cg).representation(using: .jpeg, properties: [.compressionFactor: 0.78]) else { throw Failure("Screenshot encoding failed.") }
            let ocr = try JSONSerialization.data(withJSONObject: visualText(cg))
            return ["content": [["type": "image", "mimeType": "image/jpeg", "data": jpeg.base64EncodedString()],
                                ["type": "text", "text": String(decoding: ocr, as: UTF8.self)]]]
        }
        if name == "press_many" {
            let token = try argument(args, "group")
            guard let group = buttonGroups[token], group.window == id,
                  args["expected_count"] as? Int == group.buttons.count else {
                throw Failure("Window, group or count mismatch. Read the window before acting.")
            }
            buttonGroups.removeValue(forKey: token)
            var accepted = 0
            for key in group.buttons {
                do {
                    guard let button = controls[key]?.ax, let owner = attr(button, kAXWindowAttribute), CFEqual(owner, win.ax),
                          str(button, kAXRoleAttribute) == kAXButtonRole, !secure(button),
                          (attr(button, kAXEnabledAttribute) as? Bool) != false,
                          actionNames(button).contains(kAXPressAction) else {
                        throw Failure("Button became stale, disabled or unavailable.")
                    }
                    let title = text(button, kAXTitleAttribute)
                    let label = title.isEmpty ? text(button, kAXDescriptionAttribute) : title
                    guard label == group.labels[accepted] else { throw Failure("Button label changed.") }
                    let outcome = AXUIElementPerformAction(button, kAXPressAction as CFString)
                    guard outcome == .success else { throw Failure("AX error \(outcome.rawValue); last action outcome uncertain.") }
                    accepted += 1
                } catch {
                    throw Failure("Stopped after \(accepted)/\(group.buttons.count) accepted. \(error.localizedDescription) Inspect before retrying.")
                }
            }
            return try textResult(["accepted": accepted, "verify_with": "read_window"])
        }
        let token = try argument(args, "element")
        guard let c = controls[token], c.window == id, let owner = attr(c.ax, kAXWindowAttribute), CFEqual(owner, win.ax),
              !secure(c.ax), (attr(c.ax, kAXEnabledAttribute) as? Bool) != false else {
            throw Failure("Element is stale, disabled, protected or belongs to another window. Read the target window again.")
        }
        let result: AXError
        if name == "press" {
            guard actionNames(c.ax).contains(kAXPressAction) else { throw Failure("Element does not support AXPress.") }
            result = AXUIElementPerformAction(c.ax, kAXPressAction as CFString)
        } else {
            guard let value = args["text"] as? String, canSetText(c.ax) else { throw Failure("Expected text and an editable AX text control.") }
            result = AXUIElementSetAttributeValue(c.ax, kAXValueAttribute as CFString, value as CFString)
        }
        guard result == .success else { throw Failure("Targeted action returned AX error \(result.rawValue). Inspect the window before retrying.") }
        return try textResult(["status": "action accepted", "verify_with": "read_window"])
    default: throw Failure("Unknown window tool")
    }
}

@MainActor
func rpc(_ req: JSON) async -> JSON? {
    guard let id = req["id"] else { return nil }
    let base: JSON = ["jsonrpc": "2.0", "id": id]
    let params = req["params"] as? JSON ?? [:]
    var result: JSON
    switch req["method"] as? String {
    case "initialize":
        let requested = params["protocolVersion"] as? String ?? ""
        let version = ["2024-11-05","2025-03-26","2025-06-18","2025-11-25"].contains(requested) ? requested : "2025-11-25"
        result = ["protocolVersion": version, "capabilities": ["tools": [:] as JSON], "serverInfo": ["name": "crab-window", "version": "1.0"]]
    case "ping": result = [:]
    case "tools/list": result = ["tools": toolList]
    case "tools/call":
        do { result = try await toolCall(params["name"] as? String ?? "", params["arguments"] as? JSON ?? [:]) }
        catch { result = ["isError": true, "content": [["type": "text", "text": error.localizedDescription]]] }
    default: return base.merging(["error": ["code": -32601, "message": "Method not found"]]) { _, new in new }
    }
    return base.merging(["result": result]) { _, new in new }
}

// Connect this headless process to WindowServer before ScreenCaptureKit uses
// the display list. No activation, windows, menu bar, or Dock icon.
let application = NSApplication.shared
application.setActivationPolicy(.prohibited)

// MCP stdio frames are newline-delimited JSON, including image responses.
while let line = readLine() {
    guard let request = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? JSON,
          let reply = await rpc(request), let bytes = try? JSONSerialization.data(withJSONObject: reply) else { continue }
    FileHandle.standardOutput.write(bytes)
    FileHandle.standardOutput.write(Data([10]))
}
