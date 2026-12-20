// The CSV reader behind Clean Contacts, Missing Receipts and Feedback Themes, shared with the
// quality benchmark (scripts/bench). Pure, no imports.

// The message stays the same for people; err.code only labels it for diagnostics.
const coded = (message, code) => Object.assign(Error(message), { code });

// Rows of cells. sourceRows, when given, receives each kept row's spreadsheet row number.
export function parseCSV(input, sourceRows) {
  const rows = [];
  let number = 1;
  let row = [],
    cell = "",
    quoted = false;
  const s = input.replace(/^\uFEFF/, "") + "\n";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      if (quoted && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && (c === "," || c === "\n")) {
      row.push(cell.replace(/\r$/, ""));
      cell = "";
      if (c === "\n") {
        // Keep spreadsheet row numbers even across blanks and quoted newlines.
        if (row.some((x) => x.trim())) {
          rows.push(row);
          sourceRows?.push(number);
        }
        number++;
        row = [];
      }
    } else cell += c;
  }
  if (quoted || rows.length < 2 || rows.some((r) => r.length !== rows[0].length))
    throw coded("Use a comma-separated CSV with headings and equal columns.", "bad_format");
  if (rows.length > 2001) throw coded("Use up to 2,000 rows at a time.", "too_large");
  return rows;
}
