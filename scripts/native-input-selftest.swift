import Cocoa
import Foundation

final class ProbeDelegate: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    var field: NSTextField!
    var button: NSButton!
    var clicks = 0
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

    func cgPoint(for view: NSView) -> (Int, Int) {
        let wp = view.convert(NSPoint(x: view.bounds.midX, y: view.bounds.midY), to: nil)
        let sp = window.convertPoint(toScreen: wp)
        let height = NSScreen.screens.first?.frame.height ?? 1080
        return (Int(sp.x.rounded()), Int((height - sp.y).rounded()))
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let screen = NSScreen.screens.first?.frame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let width: CGFloat = 420
        let height: CGFloat = 170
        let frame = NSRect(x: screen.midX - width / 2, y: screen.midY - height / 2, width: width, height: height)
        window = NSWindow(contentRect: frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "Skydive Native Input Self-Test"
        window.level = .screenSaver
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        let content = NSView(frame: NSRect(x: 0, y: 0, width: width, height: height))
        let label = NSTextField(labelWithString: "Skydive native helper self-test (auto closes)")
        label.frame = NSRect(x: 30, y: 118, width: 360, height: 24)
        field = NSTextField(frame: NSRect(x: 40, y: 55, width: 340, height: 32))
        field.placeholderString = "probe field"
        button = NSButton(title: "Probe Click", target: self, action: #selector(buttonClicked))
        button.frame = NSRect(x: 130, y: 14, width: 160, height: 30)
        content.addSubview(label)
        content.addSubview(field)
        content.addSubview(button)
        window.contentView = content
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
            let (fx, fy) = self.cgPoint(for: self.field)
            let clickField = self.runHelper(["click", String(fx), String(fy), "left", "1"])
            usleep(220_000)
            let typeOut = self.runHelper(["type", "Skydive-测试-42"])
            usleep(420_000)
            DispatchQueue.main.async {
                let value = self.field.stringValue
                let clipboard = NSPasteboard.general.string(forType: .string) ?? ""
                let result: [String: Any] = [
                    "ok": self.clicks >= 1 && value.contains("Skydive-测试-42") && clipboard == "SKYDIVE_CLIPBOARD_SENTINEL",
                    "frontmost": frontmost,
                    "clicks": self.clicks,
                    "fieldValue": value,
                    "clipboardRestored": clipboard == "SKYDIVE_CLIPBOARD_SENTINEL",
                    "clickButton": clickButton.trimmingCharacters(in: .whitespacesAndNewlines),
                    "clickField": clickField.trimmingCharacters(in: .whitespacesAndNewlines),
                    "type": typeOut.trimmingCharacters(in: .whitespacesAndNewlines),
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
