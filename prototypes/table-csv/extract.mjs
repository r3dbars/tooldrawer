// A table crop has increasing x/y edges, measured right and down from the page origin.
// Keep word indices into the original array even when the reader returned words out of order.
const MAX_ROWS = 1000, MAX_COLUMNS = 64, MAX_WORDS = 50000;
const check = (condition, message) => {
  if (!condition) throw new Error(message);
};

function edges(values, limit) {
  check(Array.isArray(values) && values.length >= 3 && values.length <= limit + 1 &&
    values.every((v, i) => Number.isFinite(v) && v >= 0 && (!i || v > values[i - 1])),
    "Expected increasing table edges within the grid limit.");
}

function interval(values, start, end, index) {
  const message = `Check word ${index}. Its box must fit inside one cell.`;
  check(Number.isFinite(start) && Number.isFinite(end) && start < end, message);
  const cell = values.findIndex((v, i) => start >= v && end <= values[i + 1]);
  check(cell >= 0, message);
  return cell;
}

function fromBoxes(source) {
  let table;
  try { table = JSON.parse(source); } catch { throw new Error("Invalid table JSON."); }
  const { page, x, y, words } = table ?? {};
  check(Number.isSafeInteger(page) && page > 0, "Supply a positive page number.");
  edges(x, MAX_COLUMNS);
  edges(y, MAX_ROWS);
  check(Array.isArray(words) && words.length > 0 && words.length <= MAX_WORDS, "Check the word count.");
  const grid = Array.from({ length: y.length - 1 }, () => Array.from({ length: x.length - 1 }, () => []));
  for (const [i, word] of words.entries()) {
    const { text, bbox } = word ?? {};
    check(typeof text === "string" && text.trim() && bbox, `Missing text or box at word ${i}.`);
    const row = interval(y, bbox.y0, bbox.y1, i);
    const col = interval(x, bbox.x0, bbox.x1, i);
    grid[row][col].push(i);
  }
  const rows = grid.map((row, r) => row.map((indices, c) => {
    indices.sort((a, b) => words[a].bbox.x0 - words[b].bbox.x0);
    // Refuse multi-line or overprinted cells instead of guessing reading order.
    let top = y[r], bottom = y[r + 1], right = x[c];
    for (const i of indices) {
      const box = words[i].bbox;
      top = Math.max(top, box.y0);
      bottom = Math.min(bottom, box.y1);
      check(top < bottom && right <= box.x0, `Check overlapping or wrapped words at row ${r + 1}, column ${c + 1}.`);
      right = box.x1;
    }
    return { text: indices.map(i => words[i].text).join(" "), words: indices };
  }));
  return { page, x, y, rows };
}

// Literal tabs separate fields. Quotes and commas here are ordinary text.
function fromTabs(source) {
  const lines = source.replace(/(?:\r\n|[\r\n])$/, "").split(/\r\n|[\r\n]/);
  check(lines.length >= 2 && lines.length <= MAX_ROWS, "Check the number of lines.");
  let width;
  const rows = lines.map((line, i) => {
    const values = line.split("\t", MAX_COLUMNS + 1);
    width ??= values.length;
    check(width >= 2 && width <= MAX_COLUMNS && values.length === width, `Check the tabs on line ${i + 1}.`);
    return values.map((text, j) => ({ text, line: i + 1, field: j + 1 }));
  });
  return { rows };
}

// Use a visible prefix that survives a normal CSV parse. Quoting alone won't stop formulas.
// Keep only simple negative decimals numeric. Never normalize or evaluate the original text.
function protect(text) {
  if (/^-\d+(?:\.\d+)?$/.test(text)) return false;
  return /^[\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}]*[=+@\-\t\r\n−]/u.test(text.normalize("NFKC"));
}

export function extract(source, format) {
  check(typeof source === "string" && source.length <= 4_194_304 && source.isWellFormed() &&
    new TextEncoder().encode(source).length <= 4_194_304, "Invalid or oversized source.");
  check(format === "json" || format === "tsv", "Expected a JSON or TSV source.");
  source = source.replace(/^\uFEFF/, "");
  const review = format === "json" ? fromBoxes(source) : fromTabs(source);
  let protectedCells = 0, blanks = 0;
  const lines = review.rows.map((row, i) => {
    check(row.some(cell => cell.text.trim()), `Check empty row ${i + 1}.`);
    return row.map(cell => {
      check(cell.text.isWellFormed() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(cell.text), "Invalid cell text.");
      if (!cell.text.trim()) blanks++;
      cell.protected = protect(cell.text);
      if (cell.protected) protectedCells++;
      const value = cell.protected ? "[text] " + cell.text : cell.text;
      return '"' + value.replaceAll('"', '""') + '"';
    }).join(",");
  });
  const counts = { rows: lines.length, columns: review.rows[0].length, protectedCells, blanks };
  return { csv: "\uFEFF" + lines.join("\r\n"), review, counts };
}
