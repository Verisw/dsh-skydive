import Foundation
import AppKit
import ApplicationServices
import CoreGraphics

func emit(_ object: [String: Any]) {
    let data = try! JSONSerialization.data(withJSONObject: object, options: [])
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([0x0a]))
}

func fail(_ code: String, _ message: String) -> Never {
    emit(["ok": false, "code": code, "message": message])
    exit(1)
}

func doubleArg(_ args: [String], _ index: Int, _ label: String) -> Double {
    guard index < args.count, let value = Double(args[index]), value.isFinite else {
        fail("invalid-argument", "\(label) 需要数字")
    }
    return value
}

func intArg(_ args: [String], _ index: Int, _ label: String) -> Int {
    guard index < args.count, let value = Int(args[index]) else {
        fail("invalid-argument", "\(label) 需要整数")
    }
    return value
}

func requirePostAccess() {
    if !CGPreflightPostEventAccess() {
        fail("accessibility-required", "需要辅助功能权限才能发送键盘/鼠标事件（系统设置 → 隐私与安全性 → 辅助功能）")
    }
}

func axString(_ element: AXUIElement, _ attribute: String) -> String? {
    var value: CFTypeRef?
    let result = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
    guard result == .success, let value else { return nil }
    if let text = value as? String { return text }
    return nil
}

func axBool(_ element: AXUIElement, _ attribute: String) -> Bool? {
    var value: CFTypeRef?
    let result = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
    guard result == .success, let value, CFGetTypeID(value) == CFBooleanGetTypeID() else { return nil }
    return CFBooleanGetValue((value as! CFBoolean))
}

func axChildren(_ element: AXUIElement) -> [AXUIElement] {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &value) == .success,
          let value, CFGetTypeID(value) == CFArrayGetTypeID() else { return [] }
    return value as? [AXUIElement] ?? []
}

func axFrame(_ window: AXUIElement) -> (x: Double, y: Double, width: Double, height: Double)? {
    var positionValue: CFTypeRef?
    var sizeValue: CFTypeRef?
    guard AXUIElementCopyAttributeValue(window, kAXPositionAttribute as CFString, &positionValue) == .success,
          AXUIElementCopyAttributeValue(window, kAXSizeAttribute as CFString, &sizeValue) == .success,
          let positionValue, let sizeValue else { return nil }
    var point = CGPoint.zero
    var size = CGSize.zero
    guard CFGetTypeID(positionValue) == AXValueGetTypeID(), CFGetTypeID(sizeValue) == AXValueGetTypeID(),
          AXValueGetValue(positionValue as! AXValue, .cgPoint, &point),
          AXValueGetValue(sizeValue as! AXValue, .cgSize, &size) else { return nil }
    return (Double(point.x), Double(point.y), Double(size.width), Double(size.height))
}

func formatNumber(_ value: Double) -> String {
    if value.rounded() == value { return String(Int(value)) }
    return String(value)
}

let args = Array(CommandLine.arguments.dropFirst())
guard let command = args.first else {
    fail("missing-command", "缺少命令")
}

switch command {
case "state":
    let app = NSWorkspace.shared.frontmostApplication
    let appName = app?.localizedName ?? ""
    let bundleId = app?.bundleIdentifier ?? ""
    let pid = app?.processIdentifier ?? 0
    var result: [String: Any] = [
        "ok": true,
        "trusted": AXIsProcessTrusted(),
        "appName": appName,
        "bundleId": bundleId,
        "pid": Int(pid),
    ]
    if AXIsProcessTrusted(), pid > 0 {
        let axApp = AXUIElementCreateApplication(pid)
        var windowValue: CFTypeRef?
        if AXUIElementCopyAttributeValue(axApp, kAXFocusedWindowAttribute as CFString, &windowValue) == .success,
           let windowValue, CFGetTypeID(windowValue) == AXUIElementGetTypeID() {
            let window = windowValue as! AXUIElement
            if let title = axString(window, kAXTitleAttribute) { result["windowTitle"] = title }
            if let frame = axFrame(window) {
                result["window"] = ["x": frame.x, "y": frame.y, "width": frame.width, "height": frame.height]
            }
        }
        var focusedValue: CFTypeRef?
        if AXUIElementCopyAttributeValue(axApp, kAXFocusedUIElementAttribute as CFString, &focusedValue) == .success,
           let focusedValue, CFGetTypeID(focusedValue) == AXUIElementGetTypeID() {
            let focused = focusedValue as! AXUIElement
            if let role = axString(focused, kAXRoleAttribute) { result["focusedRole"] = role }
            if let title = axString(focused, kAXTitleAttribute) { result["focusedTitle"] = title }
        }
    }
    emit(result)

case "move":
    requirePostAccess()
    let x = doubleArg(args, 1, "x")
    let y = doubleArg(args, 2, "y")
    let point = CGPoint(x: x, y: y)
    if let event = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left) {
        event.post(tap: .cghidEventTap)
    }
    emit(["ok": true, "command": "move", "x": x, "y": y])

case "click":
    requirePostAccess()
    let x = doubleArg(args, 1, "x")
    let y = doubleArg(args, 2, "y")
    let mode = args.count > 3 ? args[3].lowercased() : "left"
    let count = args.count > 4 ? intArg(args, 4, "count") : 1
    let point = CGPoint(x: x, y: y)
    if let move = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: mode == "right" ? .right : .left) {
        move.post(tap: .cghidEventTap)
    }
    if mode == "right" {
        for _ in 0..<max(1, count) {
            if let down = CGEvent(mouseEventSource: nil, mouseType: .rightMouseDown, mouseCursorPosition: point, mouseButton: .right) {
                down.post(tap: .cghidEventTap)
            }
            if let up = CGEvent(mouseEventSource: nil, mouseType: .rightMouseUp, mouseCursorPosition: point, mouseButton: .right) {
                up.post(tap: .cghidEventTap)
            }
            usleep(40000)
        }
    } else {
        for clickIndex in 1...max(1, count) {
            if let down = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left) {
                down.setIntegerValueField(.mouseEventClickState, value: Int64(clickIndex))
                down.post(tap: .cghidEventTap)
            }
            if let up = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left) {
                up.setIntegerValueField(.mouseEventClickState, value: Int64(clickIndex))
                up.post(tap: .cghidEventTap)
            }
            usleep(40000)
        }
    }
    emit(["ok": true, "command": "click", "x": x, "y": y, "button": mode, "count": count])

case "drag":
    requirePostAccess()
    let fromX = doubleArg(args, 1, "fromX")
    let fromY = doubleArg(args, 2, "fromY")
    let toX = doubleArg(args, 3, "toX")
    let toY = doubleArg(args, 4, "toY")
    let durationMs = args.count > 5 ? intArg(args, 5, "durationMs") : 300
    let clamped = max(40, min(5000, durationMs))
    let steps = max(4, min(60, clamped / 15))
    let start = CGPoint(x: fromX, y: fromY)
    if let move = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: start, mouseButton: .left) {
        move.post(tap: .cghidEventTap)
    }
    if let down = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: start, mouseButton: .left) {
        down.post(tap: .cghidEventTap)
    }
    usleep(UInt32(Double(clamped) * 1000.0 / Double(steps)))
    for step in 1...steps {
        let progress = Double(step) / Double(steps)
        let point = CGPoint(x: fromX + (toX - fromX) * progress, y: fromY + (toY - fromY) * progress)
        if let event = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDragged, mouseCursorPosition: point, mouseButton: .left) {
            event.post(tap: .cghidEventTap)
        }
        usleep(UInt32(Double(clamped) * 1000.0 / Double(steps)))
    }
    let end = CGPoint(x: toX, y: toY)
    if let up = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: end, mouseButton: .left) {
        up.post(tap: .cghidEventTap)
    }
    emit(["ok": true, "command": "drag", "fromX": fromX, "fromY": fromY, "toX": toX, "toY": toY, "durationMs": clamped])

case "scroll":
    requirePostAccess()
    let deltaY = intArg(args, 1, "deltaY")
    let deltaX = args.count > 2 ? intArg(args, 2, "deltaX") : 0
    if let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: Int32(deltaY), wheel2: Int32(deltaX), wheel3: 0) {
        event.post(tap: .cghidEventTap)
    }
    emit(["ok": true, "command": "scroll", "deltaY": deltaY, "deltaX": deltaX])

case "key":
    requirePostAccess()
    let keyCode = intArg(args, 1, "keyCode")
    guard keyCode >= 0, keyCode <= 127 else { fail("invalid-argument", "keyCode 超出范围") }
    let modifiers = args.count > 2 ? Array(args.dropFirst(2)) : []
    var flags: CGEventFlags = []
    for modifier in modifiers {
        switch modifier {
        case "cmd", "command": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "alt", "option": flags.insert(.maskAlternate)
        case "ctrl", "control": flags.insert(.maskControl)
        default: fail("invalid-argument", "不支持的修饰键：\(modifier)")
        }
    }
    if let down = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(keyCode), keyDown: true) {
        down.flags = flags
        down.post(tap: .cghidEventTap)
    }
    if let up = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(keyCode), keyDown: false) {
        up.flags = flags
        up.post(tap: .cghidEventTap)
    }
    emit(["ok": true, "command": "key", "keyCode": keyCode, "modifiers": modifiers])

case "type":
    requirePostAccess()
    guard args.count > 1 else { fail("invalid-argument", "type 需要文本") }
    let text = args[1]
    guard !text.isEmpty, text.count <= 1000 else { fail("invalid-argument", "文本长度需要在 1..1000 之间") }
    let units = Array(text.utf16)
    if let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) {
        down.flags = []
        down.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
        down.post(tap: .cghidEventTap)
    }
    usleep(8000)
    if let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) {
        up.flags = []
        up.post(tap: .cghidEventTap)
    }
    emit(["ok": true, "command": "type", "length": text.count])

case "windows":
    // Read-only window list for local state cards; needs no AX permission for app names.
    let running = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
    let list: [[String: Any]] = running.prefix(30).map { app in
        [
            "name": app.localizedName ?? "",
            "bundleId": app.bundleIdentifier ?? "",
            "pid": Int(app.processIdentifier),
            "active": app.isActive,
            "hidden": app.isHidden,
        ]
    }
    emit(["ok": true, "apps": list])

case "ax":
    if !AXIsProcessTrusted() {
        fail("accessibility-required", "需要辅助功能权限才能读取界面控件树")
    }
    let maxNodes = args.count > 1 ? max(10, min(300, Int(args[1]) ?? 120)) : 120
    let maxDepth = args.count > 2 ? max(1, min(8, Int(args[2]) ?? 5)) : 5
    let app = NSWorkspace.shared.frontmostApplication
    let pid = app?.processIdentifier ?? 0
    guard pid > 0 else { fail("state-unavailable", "没有前台应用") }
    let axApp = AXUIElementCreateApplication(pid)
    var queue: [(AXUIElement, Int)] = [(axApp, 0)]
    var elements: [[String: Any]] = []
    while !queue.isEmpty && elements.count < maxNodes {
        let (element, depth) = queue.removeFirst()
        let role = axString(element, kAXRoleAttribute) ?? ""
        let title = axString(element, kAXTitleAttribute) ?? ""
        let description = axString(element, kAXDescriptionAttribute) ?? ""
        let identifier = axString(element, kAXIdentifierAttribute) ?? ""
        let frame = axFrame(element)
        let enabled = axBool(element, kAXEnabledAttribute)
        let focused = axBool(element, kAXFocusedAttribute)
        let interactiveRoles: Set<String> = [
            "AXButton", "AXTextField", "AXTextArea", "AXLink", "AXMenuItem", "AXMenuButton",
            "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXComboBox", "AXTab", "AXWindow",
        ]
        let informative = !title.isEmpty || !description.isEmpty || !identifier.isEmpty || interactiveRoles.contains(role)
        if informative && !role.isEmpty {
            var item: [String: Any] = ["role": role]
            if !title.isEmpty { item["title"] = title }
            if !description.isEmpty { item["description"] = description }
            if !identifier.isEmpty { item["identifier"] = identifier }
            if let frame {
                item["x"] = Int(frame.x.rounded())
                item["y"] = Int(frame.y.rounded())
                item["width"] = Int(frame.width.rounded())
                item["height"] = Int(frame.height.rounded())
            }
            if enabled == false { item["enabled"] = false }
            if focused == true { item["focused"] = true }
            elements.append(item)
        }
        if depth < maxDepth {
            for child in axChildren(element) {
                if queue.count + elements.count >= maxNodes * 3 { break }
                queue.append((child, depth + 1))
            }
        }
    }
    emit([
        "ok": true,
        "appName": app?.localizedName ?? "",
        "bundleId": app?.bundleIdentifier ?? "",
        "pid": Int(pid),
        "count": elements.count,
        "truncated": elements.count >= maxNodes,
        "elements": elements,
    ])

default:
    fail("unknown-command", "未知命令：\(command)")
}
