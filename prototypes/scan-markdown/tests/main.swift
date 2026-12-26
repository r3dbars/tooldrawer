// Run the actual binary on synthetic scans using only macOS frameworks.
import CoreText
import Foundation
import ImageIO

func check(_ condition: Bool, _ description: String) {
    if !condition { fatalError(description) }
    print("PASS", description)
}

check(literal("![x](a) <b>") == #"\!\[x\](a) \<b\>"#, "escape Markdown images and HTML")
check(literal("12. Item") == #"12\. Item"# && literal("---") == #"\---"#, "preserve literal lists and rules")

func line(_ text: String, _ x: CGFloat, _ y: CGFloat, _ width: CGFloat = 0.28) -> Line {
    Line(text: text, box: CGRect(x: x, y: y, width: width, height: 0.04))
}
let left = [line("A", 0.04, 0.7), line("B", 0.04, 0.6), line("C", 0.04, 0.5)]
let right = [line("D", 0.6, 0.71), line("E", 0.6, 0.61), line("F", 0.6, 0.51)]
let full = line("Title", 0.25, 0.9, 0.5)
let ordered = layout(right + [full] + left)
check(ordered.sections.flatMap { $0 }.map(\.text) == ["Title","A","B","C","D","E","F"], "heading before offset columns")
check(layout(left + right + [line("break", 0.1, 0.55, 0.8)]).order == "ambiguous-row-order-review",
      "interrupted gutter requires review")
check(layout([left[0], right[0]]).order == "ambiguous-row-order-review", "one row cannot establish columns")

let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false)
defer { try? FileManager.default.removeItem(at: dir) }
func file(_ name: String) -> URL { dir.appendingPathComponent(name) }

let canvas = CGContext(data: nil, width: 1500, height: 1000, bitsPerComponent: 8, bytesPerRow: 0,
                       space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
let rect = CGRect(x: 0, y: 0, width: 1500, height: 1000)
canvas.setFillColor(gray: 1, alpha: 1)
canvas.fill(rect)
let blank = canvas.makeImage()!
let font = CTFontCreateWithName("Helvetica" as CFString, 46, nil)
let leftText = ["Plant the seeds", "Water the soil", "Open the gate"]
let rightText = ["Wash the pots", "Clean the tools", "Close the door"]
for (x, strings) in [(70, leftText), (840, rightText)] {
    for (i, text) in strings.enumerated() {
        canvas.textPosition = CGPoint(x: x, y: 800 - i * 110)
        let label = NSAttributedString(string: text, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
        CTLineDraw(CTLineCreateWithAttributedString(label), canvas)
    }
}
let scan = canvas.makeImage()!
for (name, type, image) in [("scan.png","public.png",scan), ("blank.png","public.png",blank), ("scan.jpg","public.jpeg",scan)] {
    let dest = CGImageDestinationCreateWithURL(file(name) as CFURL, type as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, image, nil)
    precondition(CGImageDestinationFinalize(dest))
}
var bounds = CGRect(x: 0, y: 0, width: 500, height: 1000.0 / 3)
let pdf = CGContext(file("scan.pdf") as CFURL, mediaBox: &bounds, nil)!
for image in [scan, blank, scan] {
    pdf.beginPDFPage(nil)
    pdf.draw(image, in: bounds)
    pdf.endPDFPage()
}
pdf.closePDF()

func run(_ input: String, _ output: String, success: Bool = true) throws -> String {
    let job = Process()
    job.executableURL = URL(fileURLWithPath: CommandLine.arguments[1])
    job.arguments = [file(input).path, file(output).path]
    let pipe = Pipe()
    job.standardOutput = pipe
    try job.run()
    job.waitUntilExit()
    precondition((job.terminationStatus == 0) == success)
    return String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
}

for name in ["scan.png", "scan.jpg", "scan.pdf"] {
    let receipt = try run(name, name + ".md")
    let data = try String(contentsOf: file(name + ".md"), encoding: .utf8)
    let body = (leftText + rightText).joined(separator: " ")
    let expected = name == "scan.pdf" ? "## Page 1 \(body) ## Page 3 \(body)" : "## Page 1 \(body)"
    check(data.split(whereSeparator: \.isWhitespace).joined(separator: " ") == expected, name + " text and reading order")
    check(receipt.contains("two-columns-left-first-review") && !receipt.contains(leftText[0]), name + " compact review receipt")
}
let empty = try run("blank.png", "empty.md")
check(empty.contains(#""status":"empty""#) && !FileManager.default.fileExists(atPath: file("empty.md").path), "no blank export")
try Data("invalid".utf8).write(to: file("broken.png"))
_ = try run("broken.png", "bad.md", success: false)
check(!FileManager.default.fileExists(atPath: file("bad.md").path), "no export for corrupted input")
try Data("saved edits".utf8).write(to: file("existing.md"))
_ = try run("scan.png", "existing.md", success: false)
check(try String(contentsOf: file("existing.md"), encoding: .utf8) == "saved edits", "refuse overwrite")
