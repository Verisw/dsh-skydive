import Foundation
import Vision
import AppKit

func emit(_ object: [String: Any]) {
    let data = try! JSONSerialization.data(withJSONObject: object, options: [])
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([0x0a]))
}

func fail(_ code: String, _ message: String) -> Never {
    emit(["ok": false, "code": code, "message": message])
    exit(1)
}

let args = Array(CommandLine.arguments.dropFirst())
guard let path = args.first, !path.isEmpty else {
    fail("missing-path", "缺少图片路径")
}
guard let image = NSImage(contentsOfFile: path), let cgImage = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    fail("invalid-image", "无法读取图片文件")
}

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["zh-Hans", "en-US"]
request.usesLanguageCorrection = true
request.minimumTextHeight = 0.008

do {
    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    try handler.perform([request])
} catch {
    fail("ocr-failed", String(describing: error))
}

let width = Double(cgImage.width)
let height = Double(cgImage.height)
var items: [[String: Any]] = []
let results = request.results ?? []
for observation in results {
    guard let candidate = observation.topCandidates(1).first else { continue }
    let text = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty { continue }
    let box = observation.boundingBox
    let normalizedX = max(0.0, min(1.0, Double(box.origin.x)))
    let normalizedY = max(0.0, min(1.0, Double(1.0 - box.origin.y - box.height)))
    let normalizedWidth = max(0.0, min(1.0, Double(box.width)))
    let normalizedHeight = max(0.0, min(1.0, Double(box.height)))
    items.append([
        "text": text,
        "confidence": Double(candidate.confidence),
        "x": (normalizedX * 10000).rounded() / 10000,
        "y": (normalizedY * 10000).rounded() / 10000,
        "width": (normalizedWidth * 10000).rounded() / 10000,
        "height": (normalizedHeight * 10000).rounded() / 10000,
        "pixelX": Int((normalizedX * width).rounded()),
        "pixelY": Int((normalizedY * height).rounded()),
        "pixelWidth": Int((normalizedWidth * width).rounded()),
        "pixelHeight": Int((normalizedHeight * height).rounded()),
    ])
}
items.sort { a, b in
    let ay = a["y"] as? Double ?? 0
    let by = b["y"] as? Double ?? 0
    if abs(ay - by) > 0.015 { return ay < by }
    let ax = a["x"] as? Double ?? 0
    let bx = b["x"] as? Double ?? 0
    return ax < bx
}
let limited = Array(items.prefix(80))
let text = limited.compactMap { $0["text"] as? String }.joined(separator: "\n")
emit(["ok": true, "width": Int(width), "height": Int(height), "count": limited.count, "lines": limited, "text": text])
