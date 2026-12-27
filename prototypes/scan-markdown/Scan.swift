// Private macOS 14+ experiment. No ToolDrawer registration or remote fallback.
import CoreGraphics
import Foundation
import ImageIO
import Vision

enum Failure: String, Error {
    case usage = "Run scan-markdown INPUT OUTPUT.md"
    case input = "Use a readable PNG, JPEG or unlocked, copyable PDF up to 20 MB."
    case limit = "Use one image up to 12 MP or a PDF with up to 12 pages."
    case cpu = "The requested CPU recognition model is unavailable."
    case recognition = "Could not recognize this page."
    case output = "Choose a new, writable .md file."
}

struct Line {
    let text: String
    let box: CGRect // Normalized, origin at bottom left
}

struct Page: Encodable {
    let number: Int
    let lines: Int
    let order: String
}

struct Receipt: Encodable {
    let status: String
    let output: String?
    let pages: [Page]
    let review: String
}

// Group fragments on the same baseline before sorting left to right.
// Compare to the first fragment to avoid chaining separate rows on a tilted scan.
func rows(_ lines: [Line]) -> [[Line]] {
    var result: [[Line]] = []
    for line in lines.sorted(by: { $0.box.midY > $1.box.midY }) {
        if let anchor = result.last?.first,
           anchor.box.midY - line.box.midY < min(anchor.box.height, line.box.height) * 0.55 {
            result[result.count - 1].append(line)
        } else {
            result.append([line])
        }
    }
    return result.map { $0.sorted { $0.box.minX < $1.box.minX } }
}

func layout(_ lines: [Line]) -> (order: String, sections: [[Line]]) {
    let bands = rows(lines)
    let fallback = bands.flatMap { $0 }
    let ambiguous = bands.contains { $0.count > 1 }
    // Require a sustained, clear gutter. A spanning heading or footer is OK,
    // a line across the middle or a third lane invalidates the split.
    // Search outwards from the centre, up to a 30/70 split.
    let offsets = [0] + (1...12).flatMap { [-$0, $0] }
    for offset in offsets {
        let x = 0.5 + CGFloat(offset) / 60
        let left = fallback.filter { $0.box.maxX < x - 0.025 }
        let right = fallback.filter { $0.box.minX > x + 0.025 }
        guard left.count >= 3, right.count >= 3,
              let leftTop = left.first?.box.midY, let rightTop = right.first?.box.midY,
              let leftBottom = left.last?.box.midY, let rightBottom = right.last?.box.midY else { continue }
        let top = min(leftTop, rightTop)
        let bottom = max(leftBottom, rightBottom)
        guard top > bottom,
              [left, right].allSatisfy({ side in
                  rows(side).allSatisfy { $0.count == 1 } &&
                  side.filter { $0.box.midY <= top + $0.box.height && $0.box.midY >= bottom - $0.box.height }.count >= 3
              }) else { continue }
        let spanning = fallback.filter { $0.box.maxX >= x - 0.025 && $0.box.minX <= x + 0.025 }
        let first = max(leftTop, rightTop)
        let last = min(leftBottom, rightBottom)
        let before = spanning.filter { $0.box.minY > first }
        let after = spanning.filter { $0.box.maxY < last }
        if before.count + after.count == spanning.count {
            return ("two-columns-left-first-review", [before, left, right, after])
        }
    }
    return (ambiguous ? "ambiguous-row-order-review" : "top-down-review", [fallback])
}

func literal(_ text: String) -> String {
    // Escape explicit Markdown links, images and raw HTML in the OCR text.
    let special = CharacterSet(charactersIn: "\\`*_{}[]<>#+!|~&")
    let clean = text.components(separatedBy: .controlCharacters).joined(separator: " ")
    var escaped = clean.unicodeScalars.map { special.contains($0) ? "\\" + String($0) : String($0) }.joined()
    if escaped.hasPrefix("- ") || escaped.hasPrefix("---") || escaped.hasPrefix("=") { escaped = "\\" + escaped }
    return escaped.replacingOccurrences(of: #"^([0-9]{1,9})([.)]) "#, with: #"$1\\$2 "#, options: .regularExpression)
}

func recognize(_ image: CGImage) throws -> [Line] {
    let revision = 3
    let request = VNRecognizeTextRequest()
    guard VNRecognizeTextRequest.supportedRevisions.contains(revision) else { throw Failure.cpu }
    request.revision = revision
    request.recognitionLevel = .fast
    request.recognitionLanguages = ["en-US"]
    request.usesLanguageCorrection = false
    let stages = try request.supportedComputeStageDevices
    guard !stages.isEmpty else { throw Failure.cpu }
    for (stage, devices) in stages {
        guard let cpu = devices.first(where: { if case .cpu = $0 { return true }; return false }) else {
            throw Failure.cpu
        }
        request.setComputeDevice(cpu, for: stage)
        guard case .cpu = request.computeDevice(for: stage) else { throw Failure.cpu }
    }
    try VNImageRequestHandler(cgImage: image).perform([request])
    guard let results = request.results else { throw Failure.recognition }
    return results.compactMap {
        guard let text = $0.topCandidates(1).first?.string.trimmingCharacters(in: .whitespacesAndNewlines),
              !text.isEmpty else { return nil }
        return Line(text: text, box: $0.boundingBox)
    }
}

func render(_ page: CGPDFPage) throws -> CGImage {
    let box = page.getBoxRect(.cropBox)
    guard box.width.isFinite, box.height.isFinite, min(box.width, box.height) >= 1 else { throw Failure.input }
    let scale = min(3, 2400 / max(box.width, box.height))
    let sideways = page.rotationAngle % 180 != 0
    let width = Int(((sideways ? box.height : box.width) * scale).rounded())
    let height = Int(((sideways ? box.width : box.height) * scale).rounded())
    guard width > 0, height > 0,
          let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                  bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { throw Failure.input }
    let rect = CGRect(x: 0, y: 0, width: width, height: height)
    context.setFillColor(gray: 1, alpha: 1)
    context.fill(rect)
    // The PDF drawing transform can centre a smaller page without enlarging it.
    // Map page points to pixels explicitly so scans use the full OCR raster.
    context.scaleBy(x: scale, y: scale)
    let points = CGRect(x: 0, y: 0, width: sideways ? box.height : box.width,
                        height: sideways ? box.width : box.height)
    context.concatenate(page.getDrawingTransform(.cropBox, rect: points, rotate: 0, preserveAspectRatio: true))
    context.drawPDFPage(page)
    guard let image = context.makeImage() else { throw Failure.input }
    return image
}

func process(_ input: URL, consume: (Int, CGImage) throws -> Void) throws {
    guard let info = try? input.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
          info.isRegularFile == true, let bytes = info.fileSize, (1...20_000_000).contains(bytes) else {
        throw Failure.input
    }
    guard let data = try? Data(contentsOf: input, options: .mappedIfSafe) else { throw Failure.input }
    if data.starts(with: "%PDF-".utf8) {
        guard let provider = CGDataProvider(data: data as CFData), let pdf = CGPDFDocument(provider),
              pdf.isUnlocked, pdf.allowsCopying else { throw Failure.input }
        guard (1...12).contains(pdf.numberOfPages) else { throw Failure.limit }
        for number in 1...pdf.numberOfPages {
            try autoreleasepool {
                guard let page = pdf.page(at: number) else { throw Failure.input }
                try consume(number, render(page))
            }
        }
        return
    }
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
          let type = CGImageSourceGetType(source) as String?, ["public.jpeg", "public.png"].contains(type),
          CGImageSourceGetCount(source) == 1,
          let meta = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let w = meta[kCGImagePropertyPixelWidth] as? Int,
          let h = meta[kCGImagePropertyPixelHeight] as? Int else { throw Failure.input }
    guard w > 0, h > 0, w <= 12_000_000 / h else { throw Failure.limit }
    let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                    kCGImageSourceCreateThumbnailWithTransform: true,
                                    kCGImageSourceThumbnailMaxPixelSize: 2400]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
          CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete else { throw Failure.input }
    try consume(1, image)
}
