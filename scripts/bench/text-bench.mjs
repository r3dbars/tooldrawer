// The text tool tasks on the benchmark page: fixtures from text-references.mjs, the app's own
// worker programs (window.appWorkers, through models.mjs) and the panels' own post-processing
// from the shared modules below, scored by text-quality.mjs.
import { passages, compareRows, reviewNames, rankedLines, THREAD_BUDGET } from "/review-rules.js";
import { noteLines, groupNotes, replyColumn, surveyReplies, themeTitles, themeReport } from "/note-groups.js";
import { parseCSV } from "/csv-rows.js";
import { substitute, suggestedNames, nameList } from "/private-names.js";
import { pageText, passagesOf, searchPassages } from "/passage-search.js";
import { SOURCE_PASSAGES, textFixtures, TEXT_ADAPTERS } from "./text-references.mjs";
import { textScore } from "./text-quality.mjs";

export const TEXT_TASKS = ["compare", "client-check", "private-copy", "fit-thread", "cluster", "feedback", "find-source"];
// The tiers each task runs (seeded fixtures in text-references.mjs, which Node tests also load).
export { textFixtures, textScore, TEXT_ADAPTERS };
const PDF_NAME = "Handbook.pdf";

// Find the Source reads a PDF's text layer the way readPDF and scanFiles do: the same pdf.js
// build, options and page text, then one page per entry named as the panel names it.
async function pdfPages(bytes) {
  const build = typeof Promise.withResolvers === "function" ? "build/" : "legacy/build/";
  const base = "https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.624/" + build;
  const pdfjs = await import(base + "pdf.min.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = base + "pdf.worker.min.mjs";
  const doc = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, useSystemFonts: true }).promise;
  const pages = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const text = pageText((await page.getTextContent()).items);
      page.cleanup();
      if (!text) throw Error("Empty text layer on page " + i);
      pages.push({ name: PDF_NAME + " · " + i, text, pageIndex: i });
    }
  } finally {
    await doc.destroy();
  }
  return pages;
}

// What each panel shows, from the app's worker for that tool (worker(type) runs one job).
export function textAdapter(task, worker) {
  if (task === "compare") {
    const run = worker("compare");
    return async (pairs) => {
      const out = [];
      for (const [first, second] of pairs) {
        const a = passages(first), b = passages(second);
        out.push(compareRows(a, b, await run([...a, ...b].map((r) => r.value))));
      }
      return out;
    };
  }
  if (task === "client-check") {
    const run = worker("client-check");
    return async (list) => {
      const out = [];
      for (const [text, client] of list) {
        const a = passages(text);
        out.push(reviewNames(a, await run(a.map((r) => r.value)), client));
      }
      return out;
    };
  }
  if (task === "private-copy") {
    const run = worker("private-copy");
    return async (batches) => {
      const out = [];
      for (const pages of batches) {
        // The names editor starts with the detected names, accepted as they are.
        out.push(substitute(pages.join("\n\n"), nameList(suggestedNames(await run(pages)))).copy);
      }
      return out;
    };
  }
  if (task === "fit-thread") {
    const run = worker("fit-thread");
    return async ([thread, ...questions]) => {
      const a = passages(thread), out = [];
      for (const q of questions) out.push([...rankedLines(a, await run([q, ...a.map((r) => r.value)]), THREAD_BUDGET)].sort((x, y) => x - y));
      return out;
    };
  }
  if (task === "cluster") {
    const run = worker("cluster");
    return async (text) => {
      const notes = noteLines(text);
      return groupNotes(await run(notes));
    };
  }
  if (task === "feedback") {
    const run = worker("cluster");
    return async (csv) => {
      const rows = [], [fields, ...records] = parseCSV(csv, rows);
      const column = replyColumn(fields);
      if (column < 0) throw Error("No reply column suggested");
      const { replies, positions } = surveyReplies(records, rows, column);
      const notes = noteLines(replies.join("\n")), groups = groupNotes(await run(notes));
      return themeReport(notes, positions, groups, themeTitles(notes, groups), notes.map(() => true));
    };
  }
  if (task === "find-source") {
    const run = worker("cluster");
    return async (bytes) => {
      const { passages: list, lower } = passagesOf(await pdfPages(bytes));
      // The panel's find(): passage vectors once, then the phrase's vector per search.
      let vectors;
      const embed = async (q) => ({ vectors: (vectors ??= await run(list.map((p) => p.text))), target: (await run([q]))[0] });
      const hits = [];
      for (const [query, p] of SOURCE_PASSAGES.entries()) {
        for (const [mode, phrase] of [["words", p.words], ["related", p.related]]) {
          const ranked = await searchPassages(list, lower, phrase, mode === "related" && embed);
          hits.push({ query, mode, pages: [...new Set(ranked.map((h) => h.pageIndex))] });
        }
      }
      return hits;
    };
  }
  throw Error("Unknown text task " + task);
}
