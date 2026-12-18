import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { runInNewContext } from "node:vm";
import { searchCatalog } from "../src/worker/catalog.js";
import { rank } from "../src/ui/atelier/rank.client.js";
import { siteTools } from "../src/worker/site-tools.js";
import { searchBoundary } from "../src/tools/search-boundary.js";

// Both searches people meet: find_tool in chat and the website's search box.
const mcp = (q) => searchCatalog(q).liveMatches.map((t) => t.id);
const web = (q) => rank(siteTools, q, { suggest: true }).map((t) => t.id);

// Plain requests from a live search review. Each must put this tool first in every catalog that includes it.
const natural = {
  "clean up a voice memo": "clean-audio",
  "remove background noise from my recording": "clean-audio",
  "turn this PDF into something I can search": "searchable-pdf",
  "hide personal information": "redact",
  "make this photo bigger": "upscale",
  "merge pdfs": "searchable-pdf",
  "pdf to text": "extract",
  "clean up my contacts": "clean-contacts",
  "convert a pdf to excel": "spreadsheet",
};

for (const [query, id] of Object.entries(natural)) {
  test(`"${query}" ranks ${id} first where available`, () => {
    assert.equal(mcp(query)[0], id, `find_tool got [${mcp(query)}]`);
    if (siteTools.some(t => t.id === id)) assert.equal(web(query)[0], id);
    else assert.ok(!web(query).includes(id));
  });
}

test("a voice memo cleanup never suggests the contacts tool", () => {
  for (const q of ["clean up a voice memo", "clean up my voice memo", "clean up a voice note"]) {
    assert.ok(!mcp(q).includes("clean-contacts"), `find_tool: ${q} -> [${mcp(q)}]`);
    assert.ok(!web(q).includes("clean-contacts"), `site search: ${q} -> [${web(q)}]`);
  }
});

// Jobs no tool can finish. Each lists no tools, names the limit and offers
// only a tool that does a related part of the job.
const unsupported = {
  "convert a PDF to Word": ["word-file", ["extract"]],
  "pdf to word": ["word-file", ["extract"]],
  "convert pdf to docx": ["word-file", ["extract"]],
  "turn this scan into an editable Word document": ["word-file", ["extract"]],
  "convert word to pdf": ["word-source", []],
  "docx to pdf": ["word-source", []],
  "turn my notes into a PowerPoint": ["slides", []],
  "convert pptx to pdf": ["slides", []],
  "convert heic to jpg": ["image-format", []],
  "png to jpg": ["image-format", []],
  "convert this webp image": ["image-format", []],
  "convert a video to mp4": ["media-format", []],
  "m4a to mp3": ["media-format", []],
  "mov to gif": ["media-format", []],
  "compress a pdf": ["compress", []],
  "reduce the file size of this video": ["compress", []],
  "make this photo smaller for email": ["compress", []],
  "translate a document": ["translate", ["translate-subtitles"]],
  "translate this pdf into french": ["translate", ["translate-subtitles"]],
};

for (const [query, [id, instead]] of Object.entries(unsupported)) {
  test(`"${query}" gets an honest ${id} answer instead of loose matches`, () => {
    const result = searchCatalog(query);
    assert.deepEqual(result.liveMatches, [], `find_tool listed [${mcp(query)}]`);
    assert.deepEqual(result.upcomingMatches, []);
    assert.equal(result.boundary?.id, id);
    assert.deepEqual(result.boundary.instead, instead);
    assert.match(result.boundary.message, /^ToolDrawer can't /);
    assert.doesNotMatch(result.boundary.message, /\u2014/, "no em dashes");

    const found = rank(siteTools, query, { suggest: true });
    assert.deepEqual([...found], [], `site search listed [${web(query)}]`);
    assert.equal(found.boundary?.id, id);
    assert.equal(found.suggested, undefined);
  });
}

test("a scoped search only offers related tools that are on screen", () => {
  const result = searchCatalog("convert a PDF to Word", { transcribe: true });
  assert.deepEqual(result.liveMatches, []);
  assert.deepEqual(result.boundary.instead, []);
});

// Near misses that a tool does handle. None may become a boundary.
const supported = {
  "I need a word for word transcript of this interview": "transcribe",
  "turn my notes into an mp3": "voice",
  "convert my notes to mp3 so I can listen": "voice",
  "jpg to png with a transparent background": "cutout",
  "translate my spanish subtitles": "translate-subtitles",
  "translate this SRT for my English viewers": "translate-subtitles",
  "shrink the long pauses in my lecture": "clean-audio",
  "turn photos of receipts into a spreadsheet": "spreadsheet",
  "mp4 to srt": "caption",
  "turn my selfie into a dumpling gif": "dumpling",
  "combine these scans into one pdf": "searchable-pdf",
};

for (const [query, id] of Object.entries(supported)) {
  test(`"${query}" is not a boundary and finds ${id}`, () => {
    assert.equal(searchBoundary(query), null);
    assert.equal(mcp(query)[0], id, `find_tool got [${mcp(query)}]`);
  });
}

test("no discovery or held-out request is treated as unsupported", () => {
  for (const folder of ["queries", "holdout"]) {
    const dir = new URL(`./${folder}/`, import.meta.url);
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json"))) {
      for (const query of JSON.parse(fs.readFileSync(new URL(file, dir), "utf8"))) {
        assert.equal(searchBoundary(query)?.id ?? null, null, `${folder}/${file}: ${query}`);
      }
    }
  }
  const phrases = JSON.parse(fs.readFileSync(new URL("./fixtures/search-phrases.json", import.meta.url), "utf8"));
  for (const [, query] of phrases) assert.equal(searchBoundary(query)?.id ?? null, null, `search-phrases: ${query}`);
});

test("searchBoundary ignores blank and non-string input", () => {
  for (const q of ["", "   ", null, undefined, 3, "word", "pdf"]) assert.equal(searchBoundary(q), null);
});

// The /tools page runs rank() as one classic script with the boundary inlined.
test("the built /tools page ranking keeps the boundary", async (t) => {
  let build;
  try {
    build = await import("../src/worker/html.generated.js");
  } catch {
    t.skip("run npm run build:ui first");
    return;
  }
  const code = build.DESIGN?.rank;
  if (!code) return t.skip("no site ranking in this build");
  const run = runInNewContext(`${code}\n;rank`);
  const found = run(siteTools, "convert a PDF to Word", { suggest: true });
  assert.equal(found.length, 0);
  assert.equal(found.boundary.id, "word-file");
  assert.equal(run(siteTools, "make this photo bigger", { suggest: true })[0].id, "upscale");
});
