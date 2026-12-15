import { el, button, line, select, save } from "./controls.js";
import { note, field } from "./workflow-kit.js";
import { csv, receipt } from "./formats.js";
import { scanFiles } from "./local-vision.js";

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
    throw Error("Use a comma-separated CSV with headings and equal columns.");
  if (rows.length > 2001) throw Error("Use up to 2,000 rows at a time.");
  return rows;
}
const download = (name, rows) => save(new Blob([csv(rows)], { type: "text/csv" }), name + ".csv");
const simple = (s) => (s || "").toLowerCase().replace(/[^\p{L}\d]/gu, "");
function near(a, b) {
  if (a === b) return !!a;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  if (a.length < b.length) return near(b, a);
  let i = 0;
  while (a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + (a.length === b.length ? 1 : 0));
}
export function duplicate(rows, name, email, skipped = new Map()) {
  const keys = rows.map((r) => [
    simple(Array.isArray(name) ? name.map((k) => r[k]).join(" ") : r[name]),
    r[email]?.trim().toLowerCase(),
  ]);
  for (let i = 0; i < keys.length; i++)
    for (let j = i + 1; j < keys.length; j++) {
      if (skipped.get(rows[i])?.has(rows[j])) continue;
      const [a, m] = keys[i],
        [b, n] = keys[j];
      if ((m && m === n) || near(a, b)) return [i, j];
    }
}
export async function contacts(ctx, file) {
  const [headers, ...rows] = parseCSV(await file.text());
  // A shared first name alone is a poor reason to suggest a merge.
  const first = headers.findIndex((h) => /first.?name|given.?name/i.test(h));
  const last = headers.findIndex((h) => /last.?name|surname|family.?name/i.test(h));
  const name =
    first >= 0 && last >= 0
      ? [first, last]
      : headers.findIndex((h) => /^(full.?name|name|company|organization)$/i.test(h.trim()));
  const email = headers.findIndex((h) => /e.?mail/i.test(h));
  if (!Array.isArray(name) && name < 0 && email < 0) throw Error("Include a Name, Company or Email heading.");
  const log = [["Decision", ...headers]],
    skipped = new Map();
  let firstReview = true;
  function draw() {
    const pair = duplicate(rows, name, email, skipped);
    if (firstReview) ctx.measure?.("contacts_merge_suggested", 1, pair ? 1 : 0);
    firstReview = false;
    const panel = el("div", "wf-list");
    const exportButtons = line(
      button("Save CSV", () => download("contacts", [headers, ...rows]), !pair),
      button("Save changes", () => download("decisions", log)),
    );
    exportButtons.lastChild.disabled = log.length === 1;
    ctx.show(
      note(rows.length + " contacts · " + (pair ? "Check the suggested pair" : "Review complete")),
      panel,
      exportButtons,
    );
    if (!pair) return;
    const hint = note("Save CSV keeps unreviewed pairs as separate rows. Choose Merge pair to apply your edits.");
    panel.append(hint);
    const [i, j] = pair;
    const picks = headers.map((h, k) => {
      const a = rows[i][k],
        b = rows[j][k];
      const input = field(h, a || b);
      const card = el("section", "wf-card");
      card.append(el("strong", "", h), input);
      if (a !== b) card.append(line(...[a, b].map((v) => button(v || "Blank", () => (input.value = v)))));
      panel.append(card);
      return input;
    });
    panel.oninput = () => {
      exportButtons.firstChild.disabled = true;
      hint.textContent = "Merge this pair to apply edits or keep the original rows separate.";
    };
    panel.append(
      line(
        button("Keep separate", () => {
          // Declining a pair must not hide a later duplicate of either row.
          if (!skipped.has(rows[i])) skipped.set(rows[i], new Set());
          skipped.get(rows[i]).add(rows[j]);
          log.push(["Kept separate", ...rows[i]], ["Kept separate", ...rows[j]]);
          draw();
        }),
        button(
          "Merge pair",
          () => {
            log.push(["Original", ...rows[i]], ["Original", ...rows[j]]);
            rows[i] = picks.map((p) => p.value);
            rows.splice(j, 1);
            log.push(["Merged", ...rows[i]]);
            draw();
          },
          true,
        ),
      ),
    );
  }
  draw();
}
const amount = (s) =>
  /^[\s$€£+-]*\d[\d,]*(?:\.\d{1,2})?\s*$/.test(s) ? Math.round(Number(s.replace(/[^\d.]/g, "")) * 100) : NaN;
const currency = (s) =>
  s.match(/\b(USD|EUR|GBP|CAD|AUD)\b/i)?.[0].toUpperCase() ||
  (/[€]/.test(s) ? "EUR" : /£/.test(s) ? "GBP" : /\$/.test(s) ? "USD" : "");
function dateKey(s) {
  const a = s.trim().split(/[-/.]/);
  if (a.length !== 3) return "";
  const [year, month, day] = a[0].length === 4 ? a : [a[2], a[0], a[1]];
  return [year, Number(month), Number(day)].join("/");
}
export function reconcile(headers, rows, receipts) {
  const [di, mi, ai, ci] = [/date/i, /merchant|description|vendor/i, /amount|total/i, /currency/i].map((re) =>
    headers.findIndex((h) => re.test(h)),
  );
  if (Math.min(di, mi, ai) < 0) throw Error("The CSV needs Date, Merchant and Amount columns.");
  const amounts = receipts.map((r) => amount(r[3])),
    uses = new Map();
  const matches = rows.map((row) => {
    const a = amount(row[ai]);
    return receipts.filter((r, k) => a === amounts[k]);
  });
  // How many rows could match each receipt.
  for (const m of matches) for (const r of m) uses.set(r, (uses.get(r) || 0) + 1);
  return rows.map((row, i) => {
    const hits = matches[i],
      r = hits[0],
      unit = row[ci]?.trim().toUpperCase() || currency(row[ai]);
    const clear =
      hits.length === 1 &&
      uses.get(r) === 1 &&
      simple(row[mi]) &&
      simple(row[mi]) === simple(r[1]) &&
      dateKey(row[di]) &&
      dateKey(row[di]) === dateKey(r[2]) &&
      (!unit || unit === r[4]);
    return [clear ? "Matched" : hits.length ? "Review" : "Missing", ...row, hits.map((h) => h[0]).join(" / ")];
  });
}
export async function receipts(ctx, files) {
  const statements = files.filter((f) => /\.csv$/i.test(f.name));
  if (statements.length !== 1 || files.length < 2) throw Error("Choose one CSV and the receipt files together.");
  const [headers, ...rows] = parseCSV(await statements[0].text());
  const slips = [];
  await scanFiles(
    ctx,
    files.filter((f) => f !== statements[0]),
    (p) => slips.push([...receipt(p), currency(p.text)]),
  );
  const result = reconcile(headers, rows, slips),
    list = el("div", "wf-list");
  ctx.measure?.("receipts_unmatched_rows", result.length, result.filter((r) => r[0] !== "Matched").length);
  for (const row of result) {
    const status = select("Match status", { Missing: "Missing", Matched: "Matched", Review: "Review" });
    status.value = row[0];
    status.onchange = () => (row[0] = status.value);
    list.append(line(note(row.slice(1).join(" · ")), status));
  }
  const head = ["Status", ...headers, "Possible receipts"];
  ctx.show(
    note("Ambiguous or reused amounts need review. Check receipt details and currency."),
    ...slips.map((r) => note(r.join(" · "))),
    list,
    line(
      button(
        "Save exceptions",
        () => download("exceptions", [head, ...result.filter((r) => r[0] !== "Matched")]),
        true,
      ),
      button("Save all", () => download("matches", [head, ...result])),
    ),
  );
}
