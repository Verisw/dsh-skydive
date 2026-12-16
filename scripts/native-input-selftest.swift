import Cocoa
import Foundation

final class ProbeCanvas: NSView {
    var mouseDowns = 0
    var mouseUps = 0
    var rightDowns = 0
    var dragEvents = 0
    var scrollEvents = 0
    var lastScrollY: CGFloat = 0

    override var acceptsFirstResponder: Bool { true }
    override func mouseDown(with event: NSEvent) { mouseDowns += 1 }
    override func mouseUp(with event: NSEvent) { mouseUps += 1 }
    override func rightMouseDown(with event: NSEvent) { rightDowns += 1 }
    override func mouseDragged(with event: NSEvent) { dragEvents += 1 }
    override func scrollWheel(with event: NSEvent) {
        scrollEvents += 1
        lastScrollY = event.scrollingDeltaY
    }
}

final class ProbeDelegate: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    var field: NSTextField!
    var button: NSButton!
    var canvas: ProbeCanvas!
    var clicks = 0
    var monitorScrollEvents = 0
    var lastMonitorScrollY: CGFloat = 0
    let helperPath = ProcessInfo.processInfo.environment["SKYDIVE_INPUT_BIN"] ?? ""

    @objc func buttonClicked() { clicks += 1 }

    func runHelper(_ args: [String]) -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: helperPath)
        process.arguments = args
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        do {
            try process.run()
            process.waitUntilExit()
            return String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        } catch {
            return "spawn-error: \(error)"
        }
    }

    func cgPoint(for view: NSView, dx: CGFloat = 0, dy: CGFloat = 0) -> (Int, Int) {
        let wp = view.convert(NSPoint(x: view.bounds.midX + dx, y: view.bounds.midY + dy), to: nil)
        let sp = window.convertPoint(toScreen: wp)
        let height = NSScreen.screens.first?.frame.height ?? 1080
        return (Int(sp.x.rounded()), Int((height - sp.y).rounded()))
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let screen = NSScreen.screens.first?.frame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let width: CGFloat = 520
        let height: CGFloat = 300
        let frame = NSRect(x: screen.midX - width / 2, y: screen.midY - height / 2, width: width, height: height)
        window = NSWindow(contentRect: frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "Skydive Native Input Self-Test"
        window.level = .screenSaver
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        let content = NSView(frame: NSRect(x: 0, y: 0, width: width, height: height))
        let label = NSTextField(labelWithString: "Skydive native helper self-test (auto closes)")
        label.frame = NSRect(x: 40, y: 258, width: 440, height: 22)
        field = NSTextField(frame: NSRect(x: 40, y: 212, width: 440, height: 32))
        field.placeholderString = "probe field"
        button = NSButton(title: "Probe Click", target: self, action: #selector(buttonClicked))
        button.frame = NSRect(x: 180, y: 162, width: 160, height: 32)
        canvas = ProbeCanvas(frame: NSRect(x: 30, y: 18, width: 460, height: 124))
        canvas.wantsLayer = true
        canvas.layer?.backgroundColor = NSColor.controlAccentColor.withAlphaComponent(0.12).cgColor
        content.addSubview(label)
        content.addSubview(field)
        content.addSubview(button)
        content.addSubview(canvas)
        window.contentView = content
        NSEvent.addLocalMonitorForEvents(matching: [.scrollWheel]) { [weak self] event in
            self?.monitorScrollEvents += 1
            self?.lastMonitorScrollY = event.scrollingDeltaY
            return event
        }
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(field)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString("SKYDIVE_CLIPBOARD_SENTINEL", forType: .string)
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { self.startTest() }
    }

    func startTest() {
        let frontmost = NSWorkspace.shared.frontmostApplication?.localizedName ?? ""
        DispatchQueue.global().async { [weak self] in
            guard let self else { return }
            let (bx, by) = self.cgPoint(for: self.button)
            let clickButton = self.runHelper(["click", String(bx), String(by), "left", "1"])
            usleep(280_000)
            let pressButton = self.runHelper(["press", "Probe Click", "AXButton"])
            usleep(280_000)
            let (fx, fy) = self.cgPoint(for: self.field)
            let clickField = self.runHelper(["click", String(fx), String(fy), "left", "1"])
            usleep(220_000)
            let typeOut = self.runHelper(["type", "Skydive-测试-42"])
            usleep(360_000)
            let (cx, cy) = self.cgPoint(for: self.canvas)
            let rightOut = self.runHelper(["click", String(cx), String(cy), "right", "1"])
            usleep(240_000)
            let doubleOut = self.runHelper(["click", String(cx), String(cy), "left", "2"])
            usleep(240_000)
            let (fromX, fromY) = self.cgPoint(for: self.canvas, dx: -140)
            let (toX, toY) = self.cgPoint(for: self.canvas, dx: 140)
            let dragOut = self.runHelper(["drag", String(fromX), String(fromY), String(toX), String(toY), "320"])
            usleep(280_000)
            let moveOut = self.runHelper(["move", String(cx), String(cy)])
            usleep(320_000)
            let scrollOut = self.runHelper(["scroll", "120", "0", String(cx), String(cy)])
            usleep(220_000)
            _ = self.runHelper(["scroll", "120", "0"])
            usleep(360_000)
            DispatchQueue.main.async {
                let value = self.field.stringValue
                let clipboard = NSPasteboard.general.string(forType: .string) ?? ""
                let clipboardRestored = clipboard == "SKYDIVE_CLIPBOARD_SENTINEL"
                let scrollEvents = self.canvas.scrollEvents + self.monitorScrollEvents
                let lastScrollY = self.canvas.scrollEvents > 0 ? self.canvas.lastScrollY : self.lastMonitorScrollY
                let canvasResult: [String: Any] = [
                    "mouseDowns": self.canvas.mouseDowns,
                    "mouseUps": self.canvas.mouseUps,
                    "rightDowns": self.canvas.rightDowns,
                    "dragEvents": self.canvas.dragEvents,
                    "scrollEvents": scrollEvents,
                    "canvasScrollEvents": self.canvas.scrollEvents,
                    "monitorScrollEvents": self.monitorScrollEvents,
                    "lastScrollY": Double(lastScrollY),
                ]
                let ok = self.clicks >= 2
                    && value.contains("Skydive-测试-42")
                    && clipboardRestored
                    && self.canvas.rightDowns >= 1
                    && self.canvas.mouseDowns >= 2
                    && self.canvas.dragEvents >= 2
                    && self.canvas.mouseUps >= 1
                    && scrollEvents >= 1
                let result: [String: Any] = [
                    "ok": ok,
                    "frontmost": frontmost,
                    "clicks": self.clicks,
                    "fieldValue": value,
                    "clipboardRestored": clipboardRestored,
                    "canvas": canvasResult,
                    "clickButton": clickButton.trimmingCharacters(in: .whitespacesAndNewlines),
                    "pressButton": pressButton.trimmingCharacters(in: .whitespacesAndNewlines),
                    "clickField": clickField.trimmingCharacters(in: .whitespacesAndNewlines),
                    "type": typeOut.trimmingCharacters(in: .whitespacesAndNewlines),
                    "rightClick": rightOut.trimmingCharacters(in: .whitespacesAndNewlines),
                    "doubleClick": doubleOut.trimmingCharacters(in: .whitespacesAndNewlines),
                    "drag": dragOut.trimmingCharacters(in: .whitespacesAndNewlines),
                    "move": moveOut.trimmingCharacters(in: .whitespacesAndNewlines),
                    "scroll": scrollOut.trimmingCharacters(in: .whitespacesAndNewlines),
                ]
                if let data = try? JSONSerialization.data(withJSONObject: result), let text = String(data: data, encoding: .utf8) {
                    print(text)
                    fflush(stdout)
                }
                NSApp.terminate(nil)
            }
        }
    }
}

let app = NSApplication.shared
let delegate = ProbeDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
