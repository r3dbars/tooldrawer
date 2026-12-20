import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { runInNewContext } from "node:vm";
import { searchTools as searchCatalog } from "../src/worker/find-tool-search.js";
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
  "I have French subtitles for a short film and need them in German": ["translate", ["translate-subtitles"]],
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
  "translate english srt subtitles to german": ["translate", ["translate-subtitles"]],
};

// More unsupported jobs that only find_tool knows (src/tools/search-boundary-more.js).
const unsupportedFindTool = {
  "Back up my receipts to the cloud": ["external-action", []],
  "Get the creation date of this screenshot": ["metadata", []],
  "Count the words in this contract": ["document-statistics", []],
  "Email the invoice to the client": ["external-action", []],
  "Schedule a meeting about customer feedback": ["external-action", []],
  "Rename the screenshot files by date": ["file-management", []],
  "Predict future sales from my receipts": ["analysis", []],
  "Analyze the sentiment of these reviews": ["analysis", []],
  "Turn this product script into a video": ["make-video", []],
  "Generate a song from my lyrics": ["make-audio", []],
  "Clone my voice from instrumental music": ["make-audio", []],
  "csv to json": ["file-format", []],
  "convert contacts.vcf to csv": ["file-format", []],
  "split a pdf into one file per page": ["pdf-pages", []],
  "rotate pages 2-4 of a scanned pdf": ["pdf-pages", []],
  "remove the password from a pdf": ["pdf-pages", []],
  "resize photos to 800px wide": ["photo-edit", []],
  "fix red eye in party photos": ["photo-edit", []],
  "stabilize shaky video": ["media-edit", []],
  "speed up this lecture recording to 1.5x": ["media-edit", []],
  "turn this clip into an animated gif": ["media-edit", []],
  "clone my voice from a sample": ["make-audio", []],
  "make my voice sound deeper by three semitones": ["make-audio", []],
  "generate an image of a lighthouse at night": ["make-image", []],
  "design a logo for a bakery": ["make-image", []],
  "summarize this pdf into bullet points": ["writing", []],
  "proofread my essay for grammar": ["writing", []],
  "fix the TypeError in my python script": ["code", []],
  "strip EXIF GPS data from my vacation photos": ["metadata", []],
  "detect the BPM and key of a song": ["make-audio", []],
  "cut the first 5 seconds off clip.mp4 and export the video": ["video-trim", []],
  "rip the audio track from talk.mov as an mp3": ["media-format", []],
  "make a bar chart from these sales numbers": ["make-chart", []],
  "design an infographic about recycling": ["make-chart", []],
  "buy new toner cartridges for the office printer": ["shopping", []],
  "explain how vaccines work for a 10 year old": ["question", []],
  "turn my outline into a 12 slide presentation": ["slides", []],
  "repair a corrupted mp4 that won't play": ["file-repair", []],
  "shift the subtitles in my srt 2 seconds later": ["subtitle-timing", []],
  "convert this floor plan scan into a dwg": ["file-format", []],
  "convert ./notes/a.m4a to mp3": ["media-format", []],
  "trim my video so it only keeps the first 30 seconds": ["video-trim", []],
  "make animated gif from video clip": ["media-edit", []],
  "merge two excel workbooks into one sheet matching rows by customer id": ["spreadsheet-edit", []],
  "write an excel formula that adds up column b": ["spreadsheet-edit", []],
  "plan a three day trip to lisbon": ["question", []],
  "password protect this spreadsheet": ["file-security", []],
  "how do i get coffee stains out of a wool sweater": ["question", []],
};

test("every can't-do agent trial prompt gets an unsupported answer", () => {
  const tasks = JSON.parse(fs.readFileSync(new URL("./agent-trials/tasks-cannot.json", import.meta.url), "utf8"));
  for (const { id, prompt } of Array.isArray(tasks) ? tasks : tasks.tasks) {
    assert.deepEqual(mcp(prompt), [], `${id}: ${prompt}`);
  }
});

// A side job no tool does ("and summarize", "for a collage") does not hide the main job.
const sideJobs = {
  "Make an acapella from this song": "split-song",
  "Generate a depth image from this photo": "depth-pop",
  "Summarize what customers say": "feedback",
  "I need to send this invoice but hide my address first": "redact",
  "make repro steps from my error screenshots and summarize the expected vs actual result": "support-ticket",
  "take one plant out of a photo of several plants so I can use it in a collage": "grab",
  "transcribe this interview and summarize it": "transcribe",
  "look up a line in a youtube tutorial": "youtube",
  "explain these steps to reproduce from my bug screenshots": "support-ticket",
};

for (const [query, id] of Object.entries(sideJobs)) {
  test(`"${query}" ranks ${id} despite its side job`, () => {
    assert.equal(mcp(query)[0], id, `find_tool got [${mcp(query)}] ${searchCatalog(query).boundary?.id ?? ""}`);
  });
}

test("a side-job rule still answers when no tool's own job is named", () => {
  for (const query of ["summarize this pdf into bullet points", "face swap two people in a photo", "proofread my cover letter"]) {
    assert.deepEqual(searchCatalog(query).liveMatches, [], query);
  }
});

for (const [query, [id, instead]] of Object.entries(unsupportedFindTool)) {
  test(`"${query}" gets an honest ${id} answer on find_tool`, () => {
    const result = searchCatalog(query);
    assert.deepEqual(result.liveMatches, [], `find_tool listed [${mcp(query)}]`);
    assert.equal(result.boundary?.id, id);
    assert.deepEqual(result.boundary.instead, instead);
    assert.match(result.boundary.message, /^ToolDrawer can't /);
    assert.doesNotMatch(result.boundary.message, /\u2014/, "no em dashes");
  });
}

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
  "listen to this 40-page pdf in chapters on my commute": "audiobook",
  "crop the figures out of a pdf as images": "charts",
  "isolate the red bag from a cluttered photo as a transparent png for a collage": "grab",
  "get the transcript of a youtube talk so I can summarize it": "youtube",
  "turn my thesis pdf into audio so I can proofread by ear": "audiobook",
  "line art trace of a toy photo for a coloring page": "trace",
  "make this image 3x larger": "upscale",
  "find where the background music starts in my podcast": "find-sound",
  "make karaoke-style captions for my video": "caption",
  "pull the messages about the deploy bug from this chat export": "fit-thread",
};

for (const [query, id] of Object.entries(supported)) {
  test(`"${query}" is not a boundary and finds ${id}`, () => {
    assert.equal(searchBoundary(query), null);
    assert.equal(mcp(query)[0], id, `find_tool got [${mcp(query)}]`);
  });
}

// A job outside every tool, with only shared words like "photo" or "pdf",
// gets the general unsupported answer on find_tool.
for (const query of ["book a flight to Denver", "what is the weather this weekend", "write a python script to sort a list",
  "solve 2x + 3 = 7", "find a hotel near the beach"]) {
  test(`"${query}" lists no tool on find_tool`, () => {
    const result = searchCatalog(query);
    assert.deepEqual(result.liveMatches, [], `find_tool listed [${mcp(query)}]`);
    assert.ok(result.boundary, "an unsupported label");
    assert.match(result.boundary.message, /^ToolDrawer can't /);
  });
}

test("a one-word or browse request still lists tools", () => {
  for (const query of ["pdf", "photo", "audio tools", "video"]) assert.ok(mcp(query).length, query);
});

test("no supported request in the tuned discovery sets is treated as unsupported", () => {
  // Every tuned set, including retired sealed rounds (docs/search-measurement.md).
  for (const folder of ["queries", "holdout", "adversarial-dev", "dev-2", "dev-3", "holdout-v2", "adversarial", "holdout-v3", "adversarial-v2", "dev-4", "dev-5", "dev-6", "dev-7", "dev-8", "dev-9"]) {
    const dir = new URL(`./${folder}/`, import.meta.url);
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json"))) {
      if (file === "unsupported.json") continue;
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
