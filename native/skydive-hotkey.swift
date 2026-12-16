import Carbon
import Foundation

// Still exported by HIToolbox but not surfaced in the Swift Carbon overlay.
@_silgen_name("RunApplicationEventLoop")
func runApplicationEventLoop()

// Registers three user-configurable macOS system-wide hotkeys and appends one
// event name per keypress to the log file supplied by the DSH host plugin:
//   skydive-hotkey <log-path> <continuous-combo> <single-combo> <stop-combo>
// Example: skydive-hotkey events.log "Control+Option+Space" "Control+Option+M" "Command+Shift+Period"
// The helper is a tiny UI-less process; the host owns its lifetime.

let args = CommandLine.arguments
guard args.count >= 5 else {
    FileHandle.standardError.write(Data("usage: skydive-hotkey <event-log-path> <continuous-combo> <single-combo> <stop-combo>\n".utf8))
    exit(2)
}
let logPath = args[1]
let continuousCombo = args[2]
let singleCombo = args[3]
let stopCombo = args[4]

let keyCodes: [String: Int] = [
    "a": kVK_ANSI_A, "s": kVK_ANSI_S, "d": kVK_ANSI_D, "f": kVK_ANSI_F, "h": kVK_ANSI_H,
    "g": kVK_ANSI_G, "z": kVK_ANSI_Z, "x": kVK_ANSI_X, "c": kVK_ANSI_C, "v": kVK_ANSI_V,
    "b": kVK_ANSI_B, "q": kVK_ANSI_Q, "w": kVK_ANSI_W, "e": kVK_ANSI_E, "r": kVK_ANSI_R,
    "y": kVK_ANSI_Y, "t": kVK_ANSI_T, "o": kVK_ANSI_O, "u": kVK_ANSI_U, "i": kVK_ANSI_I,
    "p": kVK_ANSI_P, "l": kVK_ANSI_L, "j": kVK_ANSI_J, "k": kVK_ANSI_K, "n": kVK_ANSI_N,
    "m": kVK_ANSI_M,
    "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3, "4": kVK_ANSI_4,
    "5": kVK_ANSI_5, "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
    "space": kVK_Space,
    "period": kVK_ANSI_Period, ".": kVK_ANSI_Period,
    "f1": kVK_F1, "f2": kVK_F2, "f3": kVK_F3, "f4": kVK_F4, "f5": kVK_F5, "f6": kVK_F6,
    "f7": kVK_F7, "f8": kVK_F8, "f9": kVK_F9, "f10": kVK_F10, "f11": kVK_F11, "f12": kVK_F12,
]

func parseCombo(_ combo: String) -> (key: UInt32, modifiers: UInt32)? {
    let parts = combo.split(separator: "+").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    guard parts.count >= 2, let keyName = parts.last?.lowercased(), let keyCode = keyCodes[keyName] else { return nil }
    var mask: UInt32 = 0
    var hasAnchorModifier = false
    for raw in parts.dropLast() {
        switch raw.lowercased() {
        case "control", "ctrl": mask |= UInt32(controlKey); hasAnchorModifier = true
        case "option", "alt", "opt": mask |= UInt32(optionKey); hasAnchorModifier = true
        case "shift": mask |= UInt32(shiftKey)
        case "command", "cmd", "meta": mask |= UInt32(cmdKey); hasAnchorModifier = true
        default: return nil
        }
    }
    guard hasAnchorModifier else { return nil }
    return (UInt32(keyCode), mask)
}

guard let continuous = parseCombo(continuousCombo) else {
    FileHandle.standardError.write(Data("invalid continuous hotkey: \(continuousCombo)\n".utf8))
    exit(3)
}
guard let single = parseCombo(singleCombo) else {
    FileHandle.standardError.write(Data("invalid single hotkey: \(singleCombo)\n".utf8))
    exit(3)
}
guard let stop = parseCombo(stopCombo) else {
    FileHandle.standardError.write(Data("invalid stop hotkey: \(stopCombo)\n".utf8))
    exit(3)
}
if Set([continuousCombo, singleCombo, stopCombo]).count != 3 {
    FileHandle.standardError.write(Data("hotkey combinations must differ\n".utf8))
    exit(3)
}

let fileManager = FileManager.default
if !fileManager.fileExists(atPath: logPath) {
    fileManager.createFile(atPath: logPath, contents: Data(), attributes: [.posixPermissions: 0o600])
}

func appendEvent(_ name: String) {
    guard let handle = try? FileHandle(forWritingTo: URL(fileURLWithPath: logPath)) else { return }
    defer { try? handle.close() }
    _ = try? handle.seekToEnd()
    try? handle.write(contentsOf: Data((name + "\n").utf8))
    try? handle.synchronize()
}

var eventType = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
var handlerRef: EventHandlerRef?
let installStatus = InstallEventHandler(
    GetApplicationEventTarget(),
    { (_, eventRef, _) -> OSStatus in
        guard let eventRef else { return noErr }
        var hotKeyID = EventHotKeyID()
        let status = GetEventParameter(
            eventRef,
            EventParamName(kEventParamDirectObject),
            EventParamType(typeEventHotKeyID),
            nil,
            MemoryLayout<EventHotKeyID>.size,
            nil,
            &hotKeyID
        )
        if status == noErr {
            if hotKeyID.id == 1 { appendEvent("continuous") }
            if hotKeyID.id == 2 { appendEvent("single") }
            if hotKeyID.id == 3 { appendEvent("stop") }
        }
        return noErr
    },
    1,
    &eventType,
    nil,
    &handlerRef
)
if installStatus != noErr {
    FileHandle.standardError.write(Data("hotkey handler install failed: \(installStatus)\n".utf8))
    exit(4)
}

let signature = OSType(0x4453484B) // 'DSHK'

var continuousRef: EventHotKeyRef?
let continuousStatus = RegisterEventHotKey(
    continuous.key,
    continuous.modifiers,
    EventHotKeyID(signature: signature, id: 1),
    GetApplicationEventTarget(),
    0,
    &continuousRef
)
if continuousStatus != noErr {
    FileHandle.standardError.write(Data("continuous hotkey registration failed: \(continuousStatus) (\(continuousCombo))\n".utf8))
    exit(5)
}

var singleRef: EventHotKeyRef?
let singleStatus = RegisterEventHotKey(
    single.key,
    single.modifiers,
    EventHotKeyID(signature: signature, id: 2),
    GetApplicationEventTarget(),
    0,
    &singleRef
)
if singleStatus != noErr {
    FileHandle.standardError.write(Data("single hotkey registration failed: \(singleStatus) (\(singleCombo))\n".utf8))
    exit(6)
}

var stopRef: EventHotKeyRef?
let stopStatus = RegisterEventHotKey(
    stop.key,
    stop.modifiers,
    EventHotKeyID(signature: signature, id: 3),
    GetApplicationEventTarget(),
    0,
    &stopRef
)
if stopStatus != noErr {
    FileHandle.standardError.write(Data("stop hotkey registration failed: \(stopStatus) (\(stopCombo))\n".utf8))
    exit(7)
}

print("ready")
fflush(stdout)
// Carbon hotkeys are delivered through the application event dispatcher.
// A bare CFRunLoopRun() keeps the process alive but never dispatches
// kEventHotKeyPressed to GetApplicationEventTarget(), so key presses looked
// registered yet produced no events. RunApplicationEventLoop() installs and
// drives the Carbon event loop for this UI-less helper.
runApplicationEventLoop()
