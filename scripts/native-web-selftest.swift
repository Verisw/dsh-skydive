import Cocoa
import WebKit
import Foundation

final class WebProbe: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    var window: NSWindow!
    var web: WKWebView!
    let helperPath = ProcessInfo.processInfo.environment["SKYDIVE_INPUT_BIN"] ?? "/tmp/skydive-input-new"

    func runHelper(_ args: [String]) -> String {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: helperPath)
        p.arguments = args
        let pipe = Pipe()
        p.standardOutput = pipe; p.standardError = pipe
        do { try p.run(); p.waitUntilExit(); return String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? "" } catch { return "spawn-error: \(error)" }
    }

    func cgPoint(webX: CGFloat, webTopY: CGFloat) -> (Int, Int) {
        let viewPoint = NSPoint(x: webX, y: webTopY)
        let winPoint = web.convert(viewPoint, to: nil)
        let screenPoint = window.convertPoint(toScreen: winPoint)
        let h = NSScreen.screens.first?.frame.height ?? 1080
        return (Int(screenPoint.x.rounded()), Int((h - screenPoint.y).rounded()))
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let screen = NSScreen.screens.first?.frame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let ww: CGFloat = 560, hh: CGFloat = 320
        let frame = NSRect(x: screen.midX - ww / 2, y: screen.midY - hh / 2, width: ww, height: hh)
        window = NSWindow(contentRect: frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "Skydive Web Input Probe"
        window.level = .screenSaver
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        let config = WKWebViewConfiguration()
        web = WKWebView(frame: NSRect(x: 0, y: 0, width: ww, height: hh), configuration: config)
        web.navigationDelegate = self
        window.contentView = web
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString("SKYDIVE_WEB_CLIPBOARD_SENTINEL", forType: .string)
        let html = """
        <!doctype html><html><head><meta charset='utf-8'><style>
        body{margin:0;background:#fff;font-family:-apple-system,sans-serif}
        #btn{position:absolute;left:20px;top:20px;width:180px;height:40px;font-size:18px}
        #t{position:absolute;left:20px;top:90px;width:480px;height:110px;font-size:20px}
        </style></head><body>
        <button id='btn'>Web Probe Button</button>
        <textarea id='t' autofocus></textarea>
        <script>window.count=0;document.getElementById('btn').addEventListener('click',()=>{window.count++;document.getElementById('btn').textContent='Clicked '+window.count});</script>
        </body></html>
        """
        web.loadHTMLString(html, baseURL: nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { self.startTest() }
    }

    func startTest() {
        let front = NSWorkspace.shared.frontmostApplication?.localizedName ?? ""
        DispatchQueue.global().async { [weak self] in
            guard let self else { return }
            let (bx, by) = self.cgPoint(webX: 20 + 90, webTopY: 20 + 20)
            let clickBtn = self.runHelper(["click", String(bx), String(by), "left", "1"])
            usleep(320_000)
            let (tx, ty) = self.cgPoint(webX: 20 + 240, webTopY: 90 + 55)
            let clickText = self.runHelper(["click", String(tx), String(ty), "left", "1"])
            usleep(260_000)
            let axRaw = self.runHelper(["ax", "180", "7"])
            var axSummary: [[String: Any]] = []
            var axRawCount = 0
            if let data = axRaw.data(using: .utf8), let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                let els = obj["elements"] as? [[String: Any]] ?? []
                axRawCount = els.count
                for el in els where (el["focused"] as? Bool) == true || (el["role"] as? String) == "AXTextArea" || (el["role"] as? String) == "AXTextField" {
                    axSummary.append(el)
                }
            }
            let typed = self.runHelper(["type", "Web-测试-42"])
            usleep(500_000)
            DispatchQueue.main.async {
                self.web.evaluateJavaScript("JSON.stringify({count: window.count || 0, value: document.getElementById('t').value, active: document.activeElement && document.activeElement.id})") { result, error in
                    let js = (result as? String) ?? "{}"
                    let clipboard = NSPasteboard.general.string(forType: .string) ?? ""
                    let out: [String: Any] = [
                        "ok": js.contains("\"count\":1") && js.contains("Web-测试-42") && clipboard == "SKYDIVE_WEB_CLIPBOARD_SENTINEL",
                        "frontmost": front, "js": js, "axCount": axRawCount, "axMatches": axSummary, "jsError": error.map { "\($0)" } ?? "",
                        "clipboardRestored": clipboard == "SKYDIVE_WEB_CLIPBOARD_SENTINEL",
                        "buttonPoint": [bx, by], "textPoint": [tx, ty],
                        "clickButton": clickBtn.trimmingCharacters(in: .whitespacesAndNewlines),
                        "clickText": clickText.trimmingCharacters(in: .whitespacesAndNewlines),
                        "type": typed.trimmingCharacters(in: .whitespacesAndNewlines),
                    ]
                    if let data = try? JSONSerialization.data(withJSONObject: out), let text = String(data: data, encoding: .utf8) { print(text); fflush(stdout) }
                    NSApp.terminate(nil)
                }
            }
        }
    }
}

let app = NSApplication.shared
let delegate = WebProbe()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
