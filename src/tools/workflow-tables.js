import { el, button, line, select, save } from "./controls.js";
import { note, field } from "./workflow-kit.js";
import { csv, receipt } from "./formats.js";
import { scanFiles } from "./local-vision.js";
import { control, reportError } from "../ui/metrics.js";
import { editShape } from "../telemetry/vocab.js";

// Telemetry carries a fixed reason with each table error. The message stays
// the same for people; err.code only labels it for diagnostics.
const coded = (message, code) => Object.assign(Error(message), { code });
// Shared with studio.js, which skips errors already reported here.
const REPORTED = Symbol.for("td.reported");
function fail(ctx, stage, err) {
  try {
    if (!err || typeof err !== "object" || err[REPORTED] || ctx?.signal?.aborted) return;
    Object.defineProperty(err, REPORTED, { value: true });
    reportError(stage, err, { tool: ctx?.tool?.id });
  } catch {}
}
// Report the original error once with only the tool and stage, then rethrow so
// the drawer shows the same message as before.
async function reading(ctx, stage, work) {
  try {
    return await work();
  } catch (e) {
    fail(ctx, stage, e);
    throw e;
  }
}
// Counts only: rows, columns and positions, never cell text.
const tap = (ctx, id, data) => control("table_tools." + id, { tool: ctx?.tool?.id, ...data });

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
  const text = await reading(ctx, "input_read", () => file.text());
  const [headers, ...rows] = await reading(ctx, "input_decode", () => parseCSV(text));
  // A shared first name alone is a poor reason to suggest a merge.
  const first = headers.findIndex((h) => /first.?name|given.?name/i.test(h));
  const last = headers.findIndex((h) => /last.?name|surname|family.?name/i.test(h));
  const name =
    first >= 0 && last >= 0
      ? [first, last]
      : headers.findIndex((h) => /^(full.?name|name|company|organization)$/i.test(h.trim()));
  const email = headers.findIndex((h) => /e.?mail/i.test(h));
  if (!Array.isArray(name) && name < 0 && email < 0) {
    const e = coded("Include a Name, Company or Email heading.", "bad_format");
    fail(ctx, "input_decode", e);
    throw e;
  }
  const log = [["Decision", ...headers]],
    skipped = new Map();
  let firstReview = true;
  function draw() {
    const pair = duplicate(rows, name, email, skipped);
    if (firstReview) ctx.measure?.("contacts_merge_suggested", 1, pair ? 1 : 0);
    firstReview = false;
    const panel = el("div", "wf-list");
    const exportButtons = line(
      button("Save CSV", () => {
        tap(ctx, "contacts_save_csv", { count: rows.length });
        download("contacts", [headers, ...rows]);
      }, !pair),
      button("Save changes", () => {
        tap(ctx, "contacts_save_decisions", { count: log.length - 1 });
        download("decisions", log);
      }),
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
      // One edit event per field editing session, with lengths only.
      let before = input.value;
      input.addEventListener("focus", () => (before = input.value));
      input.addEventListener("change", () => {
        tap(ctx, "contacts_edit_field", { index: k, ...editShape(before, input.value) });
        before = input.value;
      });
      const card = el("section", "wf-card");
      card.append(el("strong", "", h), input);
      if (a !== b)
        card.append(
          line(
            ...[a, b].map((v) =>
              button(v || "Blank", () => {
                tap(ctx, "contacts_pick_value", { index: k });
                input.value = v;
              }),
            ),
          ),
        );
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
          tap(ctx, "contacts_keep_separate", { count: rows.length });
          // Declining a pair must not hide a later duplicate of either row.
          if (!skipped.has(rows[i])) skipped.set(rows[i], new Set());
          skipped.get(rows[i]).add(rows[j]);
          log.push(["Kept separate", ...rows[i]], ["Kept separate", ...rows[j]]);
          draw();
        }),
        button(
          "Merge pair",
          () => {
            // How many fields differ from the suggested value, not what they say.
            tap(ctx, "contacts_merge", { count: picks.filter((p, k) => p.value !== (rows[i][k] || rows[j][k])).length });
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
// Signed cents. A leading minus or accounting parentheses mark a credit, so a
// refund of -32.95 never equals a 32.95 charge.
function amount(s) {
  const m = /^\s*(\()?\s*([+-])?\s*[$€£]?\s*([+-])?\s*(\d[\d,]*(?:\.\d{1,2})?)\s*(\))?\s*$/.exec(s ?? "");
  if (!m || !m[1] !== !m[5] || (m[2] && m[3])) return NaN;
  const cents = Math.round(Number(m[4].replaceAll(",", "")) * 100);
  return m[1] || (m[2] || m[3]) === "-" ? -cents : cents;
}
const currency = (s) =>
  s.match(/\b(USD|EUR|GBP|CAD|AUD)\b/i)?.[0].toUpperCase() ||
  (/[€]/.test(s) ? "EUR" : /£/.test(s) ? "GBP" : /\$/.test(s) ? "USD" : "");
// [year, a, b, yearFirst], with two-digit years read as 20xx (70-99 as 19xx).
function dateParts(s) {
  const a = (s || "").trim().split(/[-/.]/);
  if (a.length !== 3 || !a.every((p) => /^\d{1,4}$/.test(p))) return null;
  const yearFirst = a[0].length === 4;
  let [year, x, y] = yearFirst ? a : [a[2], a[0], a[1]];
  year = Number(year);
  if ((yearFirst ? a[0] : a[2]).length === 2) year += year < 70 ? 2000 : 1900;
  return [year, Number(x), Number(y), yearFirst];
}
// The date under one day/month order. A part over 12 settles the order itself.
function dateKey(parts, dayFirst) {
  if (!parts) return "";
  let [year, x, y, yearFirst] = parts;
  if (!yearFirst && (x > 12 || (y <= 12 && dayFirst))) [x, y] = [y, x];
  return x >= 1 && x <= 12 && y >= 1 && y <= 31 ? year + "/" + x + "/" + y : "";
}
export function reconcile(headers, rows, receipts) {
  const [di, mi, ai, ci] = [/date/i, /merchant|description|vendor/i, /amount|total/i, /currency/i].map((re) =>
    headers.findIndex((h) => re.test(h)),
  );
  if (Math.min(di, mi, ai) < 0) throw coded("The CSV needs Date, Merchant and Amount columns.", "bad_format");
  const amounts = receipts.map((r) => amount(r[3])),
    uses = new Map();
  // Credits are refunds or payments, not purchases that need a receipt.
  const matches = rows.map((row) => {
    const a = amount(row[ai]);
    return a < 0 ? [] : receipts.filter((r, k) => a === amounts[k]);
  });
  // How many rows could match each receipt.
  for (const m of matches) for (const r of m) uses.set(r, (uses.get(r) || 0) + 1);
  // Day-first when some date reads 13/... ; month-first when some reads .../13/.
  // With no such date, or both, either order stays possible.
  const rowDates = rows.map((row) => dateParts(row[di])),
    slipDates = new Map(receipts.map((r) => [r, dateParts(r[2])]));
  const loose = [...rowDates, ...slipDates.values()].filter((p) => p && !p[3]);
  const dayFirst = loose.some((p) => p[1] > 12 && p[2] <= 12),
    monthFirst = loose.some((p) => p[2] > 12 && p[1] <= 12);
  const orders = dayFirst === monthFirst ? [false, true] : [dayFirst];
  // Dates agree only when they match under every order still possible, so an
  // ambiguous pair goes to review instead of counting as a match.
  const sameDate = (a, b) =>
    orders.every((order) => {
      const key = dateKey(a, order);
      return key && key === dateKey(b, order);
    });
  return rows.map((row, i) => {
    const hits = matches[i],
      r = hits[0],
      unit = row[ci]?.trim().toUpperCase() || currency(row[ai]);
    const clear =
      hits.length === 1 &&
      uses.get(r) === 1 &&
      simple(row[mi]) &&
      simple(row[mi]) === simple(r[1]) &&
      sameDate(rowDates[i], slipDates.get(r)) &&
      (!unit || unit === r[4]);
    const status = clear ? "Matched" : hits.length || amount(row[ai]) < 0 ? "Review" : "Missing";
    return [status, ...row, hits.map((h) => h[0]).join(" / ")];
  });
}
export async function receipts(ctx, files) {
  const statements = files.filter((f) => /\.csv$/i.test(f.name));
  if (statements.length !== 1 || files.length < 2) {
    const e = coded("Choose one CSV and the receipt files together.", "empty_input");
    fail(ctx, "input_read", e);
    throw e;
  }
  const text = await reading(ctx, "input_read", () => statements[0].text());
  const [headers, ...rows] = await reading(ctx, "input_decode", () => parseCSV(text));
  const slips = [];
  await scanFiles(
    ctx,
    files.filter((f) => f !== statements[0]),
    (p) => slips.push([...receipt(p), currency(p.text)]),
  );
  const result = await reading(ctx, "input_decode", () => reconcile(headers, rows, slips)),
    list = el("div", "wf-list");
  ctx.measure?.("receipts_unmatched_rows", result.length, result.filter((r) => r[0] !== "Matched").length);
  for (const [index, row] of result.entries()) {
    const status = select("Match status", { Missing: "Missing", Matched: "Matched", Review: "Review" });
    status.value = row[0];
    status.onchange = () => {
      row[0] = status.value;
      // Row position and whether it is now matched; never statement text.
      tap(ctx, "receipts_status", { index, on: status.value === "Matched" });
    };
    list.append(line(note(row.slice(1).join(" · ")), status));
  }
  const head = ["Status", ...headers, "Possible receipts"];
  ctx.show(
    note("Ambiguous or reused amounts, unclear dates and credits need review. Check receipt details and currency."),
    ...slips.map((r) => note(r.join(" · "))),
    list,
    line(
      button(
        "Save exceptions",
        () => {
          const exceptions = result.filter((r) => r[0] !== "Matched");
          tap(ctx, "receipts_save_exceptions", { count: exceptions.length });
          download("exceptions", [head, ...exceptions]);
        },
        true,
      ),
      button("Save all", () => {
        tap(ctx, "receipts_save_all", { count: result.length });
        download("matches", [head, ...result]);
      }),
    ),
  );
}
