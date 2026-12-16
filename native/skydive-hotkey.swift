import Carbon
import Foundation

// Registers two macOS system-wide hotkeys and appends one event name per
// keypress to the log file supplied by the DSH host plugin:
//   Control+Option+Space -> "continuous" (toggle continuous voice follow mode)
//   Control+Option+M     -> "single"     (toggle one-shot voice recording)
// The helper is intentionally tiny and has no UI; the host owns its lifetime.

let args = CommandLine.arguments
guard args.count >= 2 else {
    FileHandle.standardError.write(Data("usage: skydive-hotkey <event-log-path>\n".utf8))
    exit(2)
}
let logPath = args[1]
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
    exit(3)
}

let modifiers = UInt32(controlKey | optionKey)
let signature = OSType(0x4453484B) // 'DSHK'

var continuousRef: EventHotKeyRef?
let continuousStatus = RegisterEventHotKey(
    UInt32(kVK_Space),
    modifiers,
    EventHotKeyID(signature: signature, id: 1),
    GetApplicationEventTarget(),
    0,
    &continuousRef
)
if continuousStatus != noErr {
    FileHandle.standardError.write(Data("continuous hotkey registration failed: \(continuousStatus)\n".utf8))
    exit(4)
}

var singleRef: EventHotKeyRef?
let singleStatus = RegisterEventHotKey(
    UInt32(kVK_ANSI_M),
    modifiers,
    EventHotKeyID(signature: signature, id: 2),
    GetApplicationEventTarget(),
    0,
    &singleRef
)
if singleStatus != noErr {
    FileHandle.standardError.write(Data("single hotkey registration failed: \(singleStatus)\n".utf8))
    exit(5)
}

print("ready")
fflush(stdout)
CFRunLoopRun()
