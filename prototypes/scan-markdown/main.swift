import Foundation

func run() throws -> Receipt {
    let args = CommandLine.arguments
    guard args.count == 3 else { throw Failure.usage }
    let out = URL(fileURLWithPath: args[2])
    guard out.pathExtension.lowercased() == "md", !FileManager.default.fileExists(atPath: out.path) else {
        throw Failure.output
    }
    var pages: [Page] = []
    var markdown: [String] = []
    try process(URL(fileURLWithPath: args[1])) { number, image in
        let lines = try recognize(image)
        let (order, sections) = layout(lines)
        pages.append(Page(number: number, lines: lines.count, order: lines.isEmpty ? "empty" : order))
        if !lines.isEmpty {
            let paragraphs = sections.filter { !$0.isEmpty }.map { $0.map { literal($0.text) }.joined(separator: "  \n") }
            markdown.append("## Page \(number)\n\n" + paragraphs.joined(separator: "\n\n"))
        }
    }
    if !markdown.isEmpty {
        do { try Data((markdown.joined(separator: "\n\n") + "\n").utf8).write(to: out, options: .withoutOverwriting) }
        catch { throw Failure.output }
    }
    return Receipt(status: markdown.isEmpty ? "empty" : "draft", output: markdown.isEmpty ? nil : out.path,
                   pages: pages, review: "Check every page, column order and code against the original. Blank pages are omitted.")
}

do {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    print(String(decoding: try encoder.encode(run()), as: UTF8.self))
} catch {
    let message = (error as? Failure ?? .recognition).rawValue
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}
