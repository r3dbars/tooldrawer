# Check a table and save CSV

Private Node 24 experiment. No installation, model, network, account or public registration.
Use a new output directory for each extraction.

```sh
work=$(mktemp -d)
printf 'Item\tQty\tNet\nPaper clips\t2\t-12.50\nFolders\t\t=1+2\n' > "$work/items.tsv"
node prototypes/table-csv/run.mjs extract "$work/items.tsv" "$work/result"
node prototypes/table-csv/run.mjs verify "$work/items.tsv" "$work/result"
node --test prototypes/table-csv/extract.test.mjs
```

The command reopens both files and compares their bytes with the expected export. It prints counts and paths. A nonzero exit means the result should be discarded or checked. An interrupted save can leave a partial directory. Keep the original source and use a fresh directory to retry.

## Accepted sources

- UTF-8 `.tsv` with literal tabs and one physical line per row. Quotes are data. Supply explicit tabs for blank cells. No quoted TSV dialect or embedded line breaks.
- UTF-8 `.json` for one cropped table with known grid edges and positioned words from a separate reader. Coordinates increase to the right and down in the same units. Supply every boundary including the outside edges. For example,

```json
{
  "page": 1,
  "x": [0, 100, 160],
  "y": [0, 20, 40],
  "words": [
    {"text":"Item","bbox":{"x0":5,"x1":35,"y0":3,"y1":15}},
    {"text":"Qty","bbox":{"x0":108,"x1":130,"y0":3,"y1":15}},
    {"text":"Clips","bbox":{"x0":5,"x1":42,"y0":23,"y1":35}},
    {"text":"2","bbox":{"x0":108,"x1":117,"y0":23,"y1":35}}
  ]
}
```

Limit 4 MiB, 2–1,000 rows, 2–64 columns and up to 50,000 positioned words. Empty rows fail. Each box must fit in one cell. Within a cell, single-line left-to-right words are joined with one space. Overlap, wrapping and boundaries crossing a word fail. Supply only the table. No PDF parsing, OCR, merged-cell detection or layout inference.

## How to check the files

Open `review.json` locally. Its rows match `table.csv` in order, including blanks. Each cell has the source text and a protection flag. For TSV, follow the one-based line and field. For JSON, follow zero-based word indices into the source and check the cell on the indicated page using the x and y edges. Keep the review private. It contains unmodified, untrusted data.

The CSV uses UTF-8 with BOM, quoted fields, doubled interior quotes and CRLF between rows. A visible `[text] ` prefix marks formula-like values, including headings, even after invisible spacing or compatibility normalization. Plain negative decimals stay numeric. Import as comma-separated text with formula evaluation off and set identifier columns to text to retain leading zeros. Spreadsheet programs can reinterpret values when saving and reopening. Never evaluate the original values.

Run `verify` with the original source to regenerate both files in memory and check their exact bytes, including the source digest in the review. This catches a changed file or a mismatched source. It cannot validate the original transcription or prove the grid is correct.
