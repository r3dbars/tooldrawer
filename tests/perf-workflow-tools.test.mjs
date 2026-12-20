import test from "node:test";
import assert from "node:assert/strict";
import { reconcile } from "../src/tools/workflow-tables.js";
import { substitute, compareLines } from "../src/tools/workflow-text.js";
import { maskPattern } from "../src/tools/formats.js";

// Copies of the previous implementations, kept verbatim so the faster code can
// be checked for identical output.
const base_simple = (s) => (s || "").toLowerCase().replace(/[^\p{L}\d]/gu, "");
// The reference reconcile reads signed amounts and both day/month orders the
// plain way, so the faster code can be checked for identical output.
function base_amount(s) {
  const m = /^\s*(\()?\s*([+-])?\s*[$€£]?\s*([+-])?\s*(\d[\d,]*(?:\.\d{1,2})?)\s*(\))?\s*$/.exec(s ?? "");
  if (!m || !m[1] !== !m[5] || (m[2] && m[3])) return NaN;
  const cents = Math.round(Number(m[4].replaceAll(",", "")) * 100);
  return m[1] || (m[2] || m[3]) === "-" ? -cents : cents;
}
const base_currency = (s) =>
  s.match(/\b(USD|EUR|GBP|CAD|AUD)\b/i)?.[0].toUpperCase() ||
  (/[€]/.test(s) ? "EUR" : /£/.test(s) ? "GBP" : /\$/.test(s) ? "USD" : "");
function base_dateKey(s, dayFirst) {
  const a = (s || "").trim().split(/[-/.]/);
  if (a.length !== 3 || !a.every((p) => /^\d{1,4}$/.test(p))) return "";
  let year, month, day;
  if (a[0].length === 4) [year, month, day] = a.map(Number);
  else {
    [year, month, day] = [a[2], a[0], a[1]].map(Number);
    if (a[2].length === 2) year += year < 70 ? 2000 : 1900;
    if (month > 12 || (day <= 12 && dayFirst)) [month, day] = [day, month];
  }
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? [year, month, day].join("/") : "";
}
function base_reconcile(headers, rows, receipts) {
  const [di, mi, ai, ci] = [/date/i, /merchant|description|vendor/i, /amount|total/i, /currency/i].map((re) =>
    headers.findIndex((h) => re.test(h)),
  );
  if (Math.min(di, mi, ai) < 0) throw Error("The CSV needs Date, Merchant and Amount columns.");
  const matches = rows.map((row) =>
    base_amount(row[ai]) < 0 ? [] : receipts.filter((r) => base_amount(row[ai]) === base_amount(r[3])),
  );
  const loose = [...rows.map((row) => row[di]), ...receipts.map((r) => r[2])]
    .map((s) => (s || "").trim().split(/[-/.]/))
    .filter((a) => a.length === 3 && a.every((p) => /^\d{1,4}$/.test(p)) && a[0].length !== 4)
    .map(([x, y]) => [Number(x), Number(y)]);
  const dayFirst = loose.some(([x, y]) => x > 12 && y <= 12),
    monthFirst = loose.some(([x, y]) => y > 12 && x <= 12);
  const orders = dayFirst === monthFirst ? [false, true] : [dayFirst];
  return rows.map((row, i) => {
    const hits = matches[i],
      r = hits[0],
      unit = row[ci]?.trim().toUpperCase() || base_currency(row[ai]);
    const clear =
      hits.length === 1 &&
      matches.filter((m) => m.includes(r)).length === 1 &&
      base_simple(row[mi]) &&
      base_simple(row[mi]) === base_simple(r[1]) &&
      orders.every((o) => base_dateKey(row[di], o) && base_dateKey(row[di], o) === base_dateKey(r[2], o)) &&
      (!unit || unit === r[4]);
    const status = clear ? "Matched" : hits.length || base_amount(row[ai]) < 0 ? "Review" : "Missing";
    return [status, ...row, hits.map((h) => h[0]).join(" / ")];
  });
}
function base_substitute(text, names) {
  const map = new Map();
  let number = 1;
  const terms = [...new Set(names.map((s) => s.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  const esc = (s) => s.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
  const contacts = maskPattern(text).source;
  const pattern = new RegExp([contacts, ...terms.map(esc)].join("|"), "gi");
  const copy = text.replace(pattern, (match) => {
    const key = match.toLowerCase();
    if (!map.has(key)) {
      while (text.includes("[Private " + number + "]")) number++;
      map.set(key, { alias: "[Private " + number + "]", match });
      number++;
    }
    return map.get(key).alias;
  });
  return { copy, changes: [...map.values()] };
}
function base_compareLines(pages, items, suggestions) {
  return items
    .map((term) => {
      const tokens = term.toLowerCase().split(/\s+/);
      return [
        term,
        ...pages.map((p) => {
          const lines = p.text.split(/\n/).filter((l) => tokens.every((t) => l.toLowerCase().includes(t)));
          const suggested = suggestions?.get(term)?.get(p);
          if (!lines.length && suggested) return p.name + " — Possible match · " + suggested;
          return (
            p.name +
            " — " +
            (lines.length
              ? lines
                  .map((l) => {
                    const status = /\b(exclud\w*|not included|not covered|by owner|omit\w*|extra)\b/i.test(l)
                      ? "Excluded or extra"
                      : /(?:\d|included|covered)/i.test(l)
                        ? "Listed"
                        : "Unclear";
                    return status + " · " + l.trim();
                  })
                  .join("\n")
              : "Unclear")
          );
        }),
      ].join("\n");
    })
    .join("\n\n");
}

function random(seed) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}
const pick = (next, list) => list[Math.floor(next() * list.length)];
const time = (fn, ms = 250) => {
  fn();
  let n = 0;
  const start = performance.now();
  while (performance.now() - start < ms) fn(), n++;
  return (performance.now() - start) / n;
};

test("reconcile matches the previous version on random statements and receipts", () => {
  const next = random(20261214);
  const headerSets = [
    ["Date", "Merchant", "Amount", "Currency"],
    ["Posted date", "Description", "Total"],
    ["Date", "Vendor", "Amount", "currency code", "Memo"],
    ["When", "Merchant", "Amount"],
  ];
  const amounts = ["$32.95", "14.00", "14", "€9.50", "£1,200.00", "bad", "", " 7.5 ", "+3.10", "-3.10", "(3.10)", "$-14", "1,000", "0.999"];
  const dates = ["2026-11-05", "11/05/2026", "2026.11.5", "5/11/2026", "", "2026-11", "11/5/26", "25/11/2026", "11/25/2026", "13/13/2026"];
  const merchants = ["River Market", "river-market", "South Books", "Baker & Sons", "", "Café Lumen"];
  for (let t = 0; t < 400; t++) {
    const headers = pick(next, headerSets);
    const rows = Array.from({ length: Math.floor(next() * 30) }, () =>
      headers.map((h) =>
        /date/i.test(h)
          ? pick(next, dates)
          : /amount|total/i.test(h)
            ? pick(next, amounts)
            : /merchant|description|vendor/i.test(h)
              ? pick(next, merchants)
              : pick(next, ["USD", "eur", "", " gbp "]),
      ),
    );
    const receipts = Array.from({ length: Math.floor(next() * 8) }, (_, i) => [
      "receipt-" + i + ".pdf",
      pick(next, merchants),
      pick(next, dates),
      pick(next, amounts),
      pick(next, ["USD", "EUR", "GBP", ""]),
    ]);
    if (next() < 0.1 && receipts.length) receipts.push(receipts[0]);
    let expected, actual;
    try {
      expected = base_reconcile(headers, rows, receipts);
    } catch (e) {
      expected = e.message;
    }
    try {
      actual = reconcile(headers, rows, receipts);
    } catch (e) {
      actual = e.message;
    }
    assert.deepEqual(actual, expected);
  }
});

test("substitute matches the previous version, including aliases already in the text", () => {
  const next = random(314159);
  const pool = [
    "Avery Lindqvist", "avery lindqvist", "A. Okafor", "Okafor", "Brightwater (Jr.)", "c++", "Élodie", "ΣΟΦΙΑ",
    "[Private 1]", "[Private 2]", "[Private 05]", "[Private 3", "[Private 10]", "[private 4]",
    "avery@example.test", "555-123-4567", "name: Quinn Castellano", "plain words", "\n",
  ];
  const names = ["Avery Lindqvist", "Okafor", "A. Okafor", "Brightwater (Jr.)", "c++", "Élodie", "ΣΟΦΙΑ", "Absent", "  ", ""];
  for (let t = 0; t < 300; t++) {
    const text = Array.from({ length: Math.floor(next() * 40) }, () => pick(next, pool)).join(pick(next, [" ", ", ", "\n"]));
    const chosen = Array.from({ length: Math.floor(next() * 6) }, () => pick(next, names));
    assert.deepEqual(substitute(text, chosen), base_substitute(text, chosen));
  }
  // Enough distinct values to skip multi-digit aliases already in the text.
  const taken = [1, 2, 3, 5, 8, 10, 11, 13, 21, 100].map((n) => "[Private " + n + "]").join(" ");
  for (const extra of ["", " [Private 012] [Private 4", " [Private 9999999999999999999]"]) {
    const text = taken + extra + "\n" + Array.from({ length: 30 }, (_, i) => `555-123-${4000 + i} Avery Lindqvist`).join("\n");
    assert.deepEqual(substitute(text, ["Avery Lindqvist"]), base_substitute(text, ["Avery Lindqvist"]));
  }
});

test("compareLines matches the previous version on random pages and items", () => {
  const next = random(271828);
  const words = ["Installation", "included", "$250", "Delivery", "excluded", "by owner", "Extra", "cleanup", "ΟΔΟΣ", "İstanbul", "omitted", "permit", "covered", "  "];
  for (let t = 0; t < 200; t++) {
    const pages = Array.from({ length: 1 + Math.floor(next() * 3) }, (_, k) => ({
      name: "Bid " + k,
      text: Array.from({ length: Math.floor(next() * 12) }, () =>
        Array.from({ length: Math.floor(next() * 5) }, () => pick(next, words)).join(" "),
      ).join(pick(next, ["\n", "\r\n"])),
    }));
    const items = Array.from({ length: 1 + Math.floor(next() * 5) }, () =>
      pick(next, ["installation", "cleanup owner", "  ", " permit ", "delivery delivery", "οδοσ", "i̇stanbul", "missing item", "$250"]),
    );
    const suggestions = next() < 0.5 ? undefined : new Map([[items[0], new Map([[pages[0], "Possible line"]])]]);
    assert.equal(compareLines(pages, items, suggestions), base_compareLines(pages, items, suggestions));
  }
});

// Timings only; run with BENCH=1 node --test tests/perf-workflow-tools.test.mjs
test("workflow tool timings", { skip: !process.env.BENCH }, () => {
  const report = (name, before, after) =>
    console.log(name.padEnd(40), before.toFixed(2) + " ms ->", after.toFixed(2) + " ms", (before / after).toFixed(1) + "x");
  const headers = ["Date", "Merchant", "Amount", "Currency"];
  const rows = Array.from({ length: 2000 }, (_, i) => ["2026-11-" + String(1 + (i % 28)).padStart(2, "0"), "Shop " + (i % 50), "$" + (i % 300) + ".95", ""]);
  const receipts = Array.from({ length: 40 }, (_, i) => ["r" + i + ".pdf", "Shop " + i, "11/0" + (1 + (i % 9)) + "/2026", i * 7 + ".95", "USD"]);
  report("reconcile 2,000 rows x 40 receipts", time(() => base_reconcile(headers, rows, receipts)), time(() => reconcile(headers, rows, receipts)));
  const text = Array.from({ length: 3000 }, (_, i) => `Call Rowan Delacroix at 555-${100 + (i % 900)}-${String(1000 + i).slice(-4)} about item ${i}.`).join("\n");
  report("substitute 3,000 phone numbers", time(() => base_substitute(text, ["Rowan Delacroix"])), time(() => substitute(text, ["Rowan Delacroix"])));
  const pages = Array.from({ length: 4 }, (_, k) => ({
    name: "Bid " + k,
    text: Array.from({ length: 20000 }, (_, i) => `Line item ${i % 97} roofing ${i % 13 ? "included" : "excluded"} $${i}`).join("\n"),
  }));
  const items = Array.from({ length: 24 }, (_, i) => "item " + i);
  report("compareLines 4 x 20,000 lines, 24 items", time(() => base_compareLines(pages, items)), time(() => compareLines(pages, items)));
});
