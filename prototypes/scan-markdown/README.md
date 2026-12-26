# Scan to Markdown

Private command-line experiment for macOS 14 or later with Swift and Vision. Turn one English printed scan or PDF into an editable UTF-8 Markdown draft. No account, model setup or service is required. The program selects the CPU for each Vision stage and stops if that is unavailable.

From this directory, build the command in a temporary folder and supply a local input and a new output path.

```sh
work=$(mktemp -d)
swiftc Scan.swift main.swift -o "$work/scan-markdown"
"$work/scan-markdown" handout.pdf handout.md
```

Open the original beside the Markdown. Check page numbers, read down each column, and compare dates, codes and amounts character by character before using the text. The command refuses to overwrite files.

- Accepts one PNG or JPEG up to 12 megapixels, or an unlocked PDF that allows copying with up to 12 pages. The input limit is 20 MB. Use trusted files.
- Reads page images at up to 2,400 pixels on the longer side, even for PDFs with selectable text. Ignores embedded text, links, forms and annotations. Does not reproduce typography, handwriting, tables or illustrations.
- Writes a page heading and line breaks. For a clear gutter with at least three overlapping lines on each side, it tries left column first. Spanning headings and footers may survive. Sparse rows, tables, merged detections or more columns can still be misordered or missed.
- Returns JSON on stdout with the local path, page numbers, recognized line counts and proposed reading order. Every draft needs review, including pages marked `top-down-review`. For `ambiguous-row-order-review`, the draft uses rows from top to bottom. Review these against the original before passing the file along.
- Pages without detections keep their number in the receipt and are omitted from the draft. An entirely empty result returns `empty` without creating a file. Errors exit nonzero.

Run focused tests with synthetic scans and network access denied. Reuse the temporary folder and executable from above.

```sh
swiftc Scan.swift tests/main.swift -o "$work/test-scan"
sandbox-exec -p '(version 1)(allow default)(deny network*)' "$work/test-scan" "$work/scan-markdown"
```
