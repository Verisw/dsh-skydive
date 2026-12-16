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
    if let event = CGEvent(mouseEventSource: CGEventSource(stateID: .hidSystemState), mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left) {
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
    let source = CGEventSource(stateID: .hidSystemState)
    if let move = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: mode == "right" ? .right : .left) {
        move.post(tap: .cghidEventTap)
    }
    if mode == "right" {
        for _ in 0..<max(1, count) {
            if let down = CGEvent(mouseEventSource: source, mouseType: .rightMouseDown, mouseCursorPosition: point, mouseButton: .right) {
                down.post(tap: .cghidEventTap)
            }
            usleep(30000)
            if let up = CGEvent(mouseEventSource: source, mouseType: .rightMouseUp, mouseCursorPosition: point, mouseButton: .right) {
                up.post(tap: .cghidEventTap)
            }
            usleep(40000)
        }
    } else {
        for clickIndex in 1...max(1, count) {
            if let down = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left) {
                down.setIntegerValueField(.mouseEventClickState, value: Int64(clickIndex))
                down.post(tap: .cghidEventTap)
            }
            usleep(30000)
            if let up = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left) {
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
    let source = CGEventSource(stateID: .hidSystemState)
    if let move = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: start, mouseButton: .left) {
        move.post(tap: .cghidEventTap)
    }
    if let down = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: start, mouseButton: .left) {
        down.post(tap: .cghidEventTap)
    }
    usleep(UInt32(Double(clamped) * 1000.0 / Double(steps)))
    for step in 1...steps {
        let progress = Double(step) / Double(steps)
        let point = CGPoint(x: fromX + (toX - fromX) * progress, y: fromY + (toY - fromY) * progress)
        if let event = CGEvent(mouseEventSource: source, mouseType: .leftMouseDragged, mouseCursorPosition: point, mouseButton: .left) {
            event.post(tap: .cghidEventTap)
        }
        usleep(UInt32(Double(clamped) * 1000.0 / Double(steps)))
    }
    let end = CGPoint(x: toX, y: toY)
    if let up = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: end, mouseButton: .left) {
        up.post(tap: .cghidEventTap)
    }
    emit(["ok": true, "command": "drag", "fromX": fromX, "fromY": fromY, "toX": toX, "toY": toY, "durationMs": clamped])

case "scroll":
    requirePostAccess()
    let deltaY = intArg(args, 1, "deltaY")
    let deltaX = args.count > 2 ? intArg(args, 2, "deltaX") : 0
    if let event = CGEvent(scrollWheelEvent2Source: CGEventSource(stateID: .hidSystemState), units: .pixel, wheelCount: 2, wheel1: Int32(deltaY), wheel2: Int32(deltaX), wheel3: 0) {
        if args.count > 4, let x = Double(args[3]), let y = Double(args[4]), x.isFinite, y.isFinite {
            event.location = CGPoint(x: x, y: y)
        } else if let cursor = CGEvent(source: nil)?.location {
            event.location = cursor
        }
        event.post(tap: .cghidEventTap)
    }
    emit(["ok": true, "command": "scroll", "deltaY": deltaY, "deltaX": deltaX, "located": args.count > 4])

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
    let source = CGEventSource(stateID: .hidSystemState)
    if let down = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(keyCode), keyDown: true) {
        down.flags = flags
        down.post(tap: .cghidEventTap)
    }
    usleep(12000)
    if let up = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(keyCode), keyDown: false) {
        up.flags = flags
        up.post(tap: .cghidEventTap)
    }
    emit(["ok": true, "command": "key", "keyCode": keyCode, "modifiers": modifiers])

case "type":
    requirePostAccess()
    guard args.count > 1 else { fail("invalid-argument", "type 需要文本") }
    let text = args[1]
    guard !text.isEmpty, text.count <= 1000 else { fail("invalid-argument", "文本长度需要在 1..1000 之间") }

    // Primary path: read the focused AX element, splice into its AXValue at the
    // current selection and verify via AX readback. Works for native AppKit fields
    // and many Web/Electron inputs without touching the clipboard.
    var focusedElement: AXUIElement?
    var readableFocusedValue: String?
    var axFocusedFound = false
    var axSetStatus: Int32 = -999
    var focusedRef: CFTypeRef?
    let frontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
    let frontApp = AXUIElementCreateApplication(frontPid)
    var focusedResult = AXUIElementCopyAttributeValue(frontApp, kAXFocusedUIElementAttribute as CFString, &focusedRef)
    if focusedResult != .success {
        focusedResult = AXUIElementCopyAttributeValue(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute as CFString, &focusedRef)
    }
    if focusedResult != .success {
        // Some embedded web views do not expose the app-level focused element
        // immediately; scan the bounded AX tree for a focused text control.
        var queue: [AXUIElement] = [frontApp]
        var visited = 0
        while !queue.isEmpty && visited < 300 {
            let candidate = queue.removeFirst()
            visited += 1
            if axBool(candidate, kAXFocusedAttribute) == true {
                let role = axString(candidate, kAXRoleAttribute) ?? ""
                if ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"].contains(role) {
                    focusedRef = candidate
                    focusedResult = .success
                    break
                }
            }
            let children = axChildren(candidate)
            if visited + queue.count + children.count < 600 { queue.append(contentsOf: children) }
        }
    }
    if focusedResult == .success, let focusedRef {
        let element = focusedRef as! AXUIElement
        focusedElement = element
        axFocusedFound = true
        var valueRef: CFTypeRef?
        if AXUIElementCopyAttributeValue(element, kAXValueAttribute as CFString, &valueRef) == .success, let existing = valueRef as? String {
            readableFocusedValue = existing
            var editRange = CFRange(location: (existing as NSString).length, length: 0)
            var rangeRef: CFTypeRef?
            if AXUIElementCopyAttributeValue(element, kAXSelectedTextRangeAttribute as CFString, &rangeRef) == .success, let rangeRef {
                var parsed = CFRange()
                if AXValueGetValue(rangeRef as! AXValue, .cfRange, &parsed) {
                    let length = (existing as NSString).length
                    let location = max(0, min(parsed.location, length))
                    let selectedLength = max(0, min(parsed.length, length - location))
                    editRange = CFRange(location: location, length: selectedLength)
                }
            }
            let nsValue = existing as NSString
            let newValue = nsValue.replacingCharacters(in: NSRange(location: editRange.location, length: editRange.length), with: text)
            let setResult = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, newValue as CFString)
            axSetStatus = setResult.rawValue
            if setResult == .success {
                var cursor = CFRange(location: editRange.location + (text as NSString).length, length: 0)
                if let cursorValue = AXValueCreate(.cfRange, &cursor) {
                    AXUIElementSetAttributeValue(element, kAXSelectedTextRangeAttribute as CFString, cursorValue)
                }
                usleep(30000)
                var verifyRef: CFTypeRef?
                if AXUIElementCopyAttributeValue(element, kAXValueAttribute as CFString, &verifyRef) == .success, let verified = verifyRef as? String, verified.contains(text) {
                    emit(["ok": true, "command": "type", "length": text.count, "method": "ax-value"])
                    exit(0)
                }
            }
        }
    }

    // Fallback: pasteboard paste with full multi-type clipboard snapshot/restore.
    let pasteboard = NSPasteboard.general
    let savedItems = pasteboard.pasteboardItems ?? []
    var snapshot: [[(NSPasteboard.PasteboardType, Data)]] = []
    for item in savedItems {
        var pairs: [(NSPasteboard.PasteboardType, Data)] = []
        for type in item.types {
            if let data = item.data(forType: type) { pairs.append((type, data)) }
        }
        snapshot.append(pairs)
    }
    pasteboard.clearContents()
    let wrotePasteboard = pasteboard.setString(text, forType: .string)
    let writeCount = pasteboard.changeCount
    let source = CGEventSource(stateID: .hidSystemState)
    if let commandDown = CGEvent(keyboardEventSource: source, virtualKey: 55, keyDown: true) {
        commandDown.flags = .maskCommand
        commandDown.post(tap: .cghidEventTap)
    }
    usleep(15000)
    if let down = CGEvent(keyboardEventSource: source, virtualKey: 9, keyDown: true) {
        down.flags = .maskCommand
        down.post(tap: .cghidEventTap)
    }
    usleep(30000)
    if let up = CGEvent(keyboardEventSource: source, virtualKey: 9, keyDown: false) {
        up.flags = .maskCommand
        up.post(tap: .cghidEventTap)
    }
    usleep(15000)
    if let commandUp = CGEvent(keyboardEventSource: source, virtualKey: 55, keyDown: false) {
        commandUp.flags = []
        commandUp.post(tap: .cghidEventTap)
    }
    usleep(180000)
    var verifiedByReadback = false
    var readbackMismatch = false
    if let element = focusedElement {
        var verifyRef: CFTypeRef?
        if AXUIElementCopyAttributeValue(element, kAXValueAttribute as CFString, &verifyRef) == .success, let verified = verifyRef as? String {
            if verified.contains(text) { verifiedByReadback = true }
            else if readableFocusedValue != nil { readbackMismatch = true }
        }
    }
    if pasteboard.changeCount == writeCount {
        pasteboard.clearContents()
        if !snapshot.isEmpty {
            let restored = snapshot.map { pairs -> NSPasteboardItem in
                let item = NSPasteboardItem()
                for (type, data) in pairs { item.setData(data, forType: type) }
                return item
            }
            pasteboard.writeObjects(restored)
        }
    }
    if readbackMismatch && !verifiedByReadback {
        fail("input-failed", "当前焦点控件没有接收输入文本（AX 写入与粘贴回读均未生效）")
    }
    emit(["ok": true, "command": "type", "length": text.count, "method": "pasteboard-paste", "verified": verifiedByReadback, "pasteboard": wrotePasteboard, "axFocused": axFocusedFound, "axSet": axSetStatus])

case "press":
    guard AXIsProcessTrusted() else {
        fail("accessibility-required", "需要辅助功能权限才能执行 AX 控件动作")
    }
    guard args.count > 1 else { fail("invalid-argument", "press 需要 title 或 identifier") }
    let wantedTitle = args[1]
    let wantedRole = args.count > 2 ? args[2] : ""
    let wantedIdentifier = args.count > 3 ? args[3] : ""
    let pressCount = args.count > 4 ? max(1, min(3, Int(args[4]) ?? 1)) : 1
    guard !wantedTitle.isEmpty || !wantedIdentifier.isEmpty else {
        fail("invalid-argument", "press 至少需要 title 或 identifier")
    }
    let frontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
    guard frontPid > 0 else { fail("state-unavailable", "没有前台应用") }
    let axApp = AXUIElementCreateApplication(frontPid)
    var queue: [AXUIElement] = [axApp]
    var visited = 0
    var matches: [AXUIElement] = []
    while !queue.isEmpty && visited < 800 && matches.count < 2 {
        let candidate = queue.removeFirst()
        visited += 1
        let role = axString(candidate, kAXRoleAttribute) ?? ""
        let title = axString(candidate, kAXTitleAttribute) ?? ""
        let description = axString(candidate, kAXDescriptionAttribute) ?? ""
        let identifier = axString(candidate, kAXIdentifierAttribute) ?? ""
        let titleMatches = wantedTitle.isEmpty || title == wantedTitle || description == wantedTitle
        let roleMatches = wantedRole.isEmpty || role == wantedRole || role == "AX\(wantedRole)"
        let identifierMatches = wantedIdentifier.isEmpty || identifier == wantedIdentifier
        if titleMatches && roleMatches && identifierMatches {
            matches.append(candidate)
            continue
        }
        let children = axChildren(candidate)
        if visited + queue.count + children.count < 1600 {
            queue.append(contentsOf: children)
        }
    }
    if matches.isEmpty {
        fail("element-not-found", "未找到匹配控件（title=\(wantedTitle), role=\(wantedRole), identifier=\(wantedIdentifier)）")
    }
    if matches.count > 1 {
        fail("ambiguous-element", "找到多个匹配控件，请补充 role/identifier 或改用坐标点击")
    }
    let element = matches[0]
    let matchedRole = axString(element, kAXRoleAttribute) ?? ""
    let matchedTitle = axString(element, kAXTitleAttribute) ?? ""
    let matchedIdentifier = axString(element, kAXIdentifierAttribute) ?? ""
    var actionNamesRef: CFArray?
    _ = AXUIElementCopyActionNames(element, &actionNamesRef)
    let actionNames = (actionNamesRef as? [String]) ?? []
    guard let action = ["AXPress", "AXConfirm", "AXOpen"].first(where: { actionNames.contains($0) }) else {
        fail("ax-action-unavailable", "该控件不支持 AXPress/AXConfirm/AXOpen；支持的动作：\(actionNames.joined(separator: ","))")
    }
    for index in 0..<pressCount {
        let status = AXUIElementPerformAction(element, action as CFString)
        guard status == .success else {
            fail("ax-action-failed", "AX 动作执行失败（\(status.rawValue)）")
        }
        if index + 1 < pressCount { usleep(60000) }
    }
    emit([
        "ok": true,
        "command": "press",
        "title": matchedTitle,
        "role": matchedRole,
        "identifier": matchedIdentifier,
        "action": action,
        "count": pressCount,
    ])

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
