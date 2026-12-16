import Foundation
import ScreenCaptureKit
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

// One-shot macOS display capture for dsh-skydive.
// ScreenCaptureKit keeps working when the legacy `screencapture` CLI stalls on
// sleeping displays, and SCScreenshotManager gives us a single JPEG without
// retaining a video stream. The plugin compiles this source lazily into its
// DSH data directory on first use.
@main
struct SkydiveCaptureMain {
    static func main() async {
        let args = CommandLine.arguments
        guard args.count >= 2 else {
            fputs("usage: skydive-capture <output.jpg>\n", stderr)
            exit(64)
        }
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
            guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first else {
                fputs("no display available\n", stderr)
                exit(66)
            }
            // Do not feed the DSH window (and its HUD preview) back into itself.
            // Excluding our own application's windows avoids a recursive mirror
            // and shows the desktop/apps the navigator is actually operating on.
            let excludeOwner = args.count >= 3 ? args[2] : ""
            let excludedWindows = content.windows.filter { window in
                guard let app = window.owningApplication else { return false }
                if app.bundleIdentifier == "com.deepseek.dsh" { return true }
                if !excludeOwner.isEmpty && app.applicationName == excludeOwner { return true }
                return app.bundleIdentifier.lowercased().contains("deepseek")
                    && app.applicationName.localizedCaseInsensitiveContains("harness")
            }
            let filter = SCContentFilter(display: display, excludingWindows: excludedWindows)
            let config = SCStreamConfiguration()
            config.width = display.width
            config.height = display.height
            config.showsCursor = true
            config.capturesAudio = false
            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
            let url = URL(fileURLWithPath: args[1])
            guard let destination = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
                fputs("cannot create jpeg destination\n", stderr)
                exit(73)
            }
            let props: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: 0.62]
            CGImageDestinationAddImage(destination, image, props as CFDictionary)
            guard CGImageDestinationFinalize(destination) else {
                fputs("cannot finalize jpeg\n", stderr)
                exit(74)
            }
            print("\(image.width) \(image.height)")
        } catch {
            fputs("capture error: \(error)\n", stderr)
            exit(1)
        }
    }
}
