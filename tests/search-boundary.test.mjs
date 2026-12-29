import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { searchTools as searchCatalog } from "../src/worker/find-tool-search.js";
import { rankTools } from "../src/tools/intent.js";
import { startingTools } from "../src/tools/registry.js";
import { matchingBoundaries, searchBoundary } from "../src/tools/search-boundary.js";
import { DISCOVERY_SETS } from "./discovery-sets.mjs";

// Both searches people meet: find_tool in chat, and the search box on the website and in the chat panel.
const mcp = (q) => searchCatalog(q).liveMatches.map((t) => t.id);
const likely = ({ tools, matched }) => tools.slice(0, matched).map((t) => t.id);
const web = (q) => likely(rankTools(q, startingTools));

// Plain requests from a live search review. Each must put this tool first in every catalog that includes it.
const natural = {
  "remove background music from my video and save as MOV": "remove-music",
  "find highlights in my video and save a JPEG": "find-moments",
  "remove noise and add captions to this video and export as MP4": "add-captions",
  "save a JPEG as a transparent PNG": "cutout",
  "save MP3 interview as text": "transcribe",
  "remove music and save a WAV, not an MP3": "remove-music",
  "add captions to a music video": "add-captions",
  "add noise reduction to my voice memo": "clean-audio",
  "label speakers without separate audio tracks": "identify-speakers",
  "make a video vertical and follow the speaker": "reframe-video",
  "make a video of my interview vertical": "reframe-video",
  "make a video about gardening show captions": "add-captions",
  "create a clip of my video without ums": "edit-video",
  "add captions to a short film about trains": "add-captions",
  "transcribe a video about making a film": "transcribe",
  "make the video vertical and follow who is speaking": "reframe-video",
  "transcribe an interview with two speakers": "transcribe",
  "make a transcript without speaker labels": "transcribe",
  "transcribe an English interview about Japanese food": "transcribe",
  "remove background noise from a Spanish recording": "clean-audio",
  "show word by word captions on my video": "add-captions",
  "put the words on my video as I talk": "add-captions",
  "make subtitles for my mp4": "transcribe",
  "clean up a voice memo": "clean-audio",
  "remove background noise from my recording": "clean-audio",
  "make this photo bigger": "upscale",
};

for (const [query, id] of Object.entries(natural)) {
  test(`"${query}" ranks ${id} first where available`, () => {
    assert.equal(mcp(query)[0], id, `find_tool got [${mcp(query)}]`);
    assert.equal(web(query)[0], id);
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
  "make a short film about a dragon": ["make-video", []],
  "create a video of a cat on a skateboard": ["make-video", []],
  "generate a movie from this prompt": ["make-video", []],
  "transcribe Japanese audio": ["english-only", []],
  "a transcript of my Spanish interview": ["english-only", []],
  "convert a PDF to Word": ["word-file", []],
  "I have French subtitles for a short film and need them in German": ["translate", []],
  "pdf to word": ["word-file", []],
  "convert pdf to docx": ["word-file", []],
  "turn this scan into an editable Word document": ["word-file", []],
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
  "translate a document": ["translate", []],
  "translate this pdf into french": ["translate", []],
  "translate english srt subtitles to german": ["translate", []],
  // Next to Add Captions, so the search box names these limits too.
  "add spanish captions to my english video": ["translate", []],
  "dub an English training video into German with lip sync": ["translate", []],
  "remove the existing captions from this video": ["remove-captions", []],
  "remove hardcoded subtitles from this clip": ["remove-captions", []],
  "remove the logo and captions from my video": ["remove-captions", []],
  "turn off the captions": ["remove-captions", []],
  "burned in subtitle remover": ["remove-captions", []],
  "write a caption for my instagram photo": ["photo-caption", []],
  "add captions to a photo": ["photo-caption", []],
  "caption a screenshot": ["photo-caption", []],
  "photo caption generator": ["photo-caption", []],
  "burn my SRT into an MP4": ["import-subtitles", ["add-captions"]],
  "put my existing srt on the video": ["import-subtitles", ["add-captions"]],
  "make my video square": ["video-shape", ["reframe-video"]],
  "turn my vertical video into a horizontal one": ["video-shape", ["reframe-video"]],
  "reframe my interview video to 4:5": ["video-shape", ["reframe-video"]],
};

// More unsupported jobs that only find_tool knows (src/tools/search-boundary-more.js).
const unsupportedFindTool = {
  "captions for this youtube video": ["youtube", []],
  "reframe this photo to focus on my dog": ["photo-edit", []],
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
  "cut the first 5 seconds off clip.mp4 and export the video": ["video-trim", ["edit-video"]],
  "rip the audio track from talk.mov as an mp3": ["media-format", []],
  "make a bar chart from these sales numbers": ["make-chart", []],
  "design an infographic about recycling": ["make-chart", []],
  "buy new toner cartridges for the office printer": ["shopping", []],
  "explain how vaccines work for a 10 year old": ["question", []],
  "a gluten free banana bread recipe for a bake sale": ["question", []],
  "check the yen to dollar exchange rate this morning": ["question", []],
  "turn my outline into a 12 slide presentation": ["slides", []],
  "repair a corrupted mp4 that won't play": ["file-repair", []],
  "shift the subtitles in my srt 2 seconds later": ["subtitle-timing", []],
  "convert this floor plan scan into a dwg": ["file-format", []],
  "convert ./notes/a.m4a to mp3": ["media-format", []],
  "trim my video so it only keeps the first 30 seconds": ["video-trim", ["edit-video"]],
  "make animated gif from video clip": ["media-edit", []],
  "merge two excel workbooks into one sheet matching rows by customer id": ["spreadsheet-edit", []],
  "write an excel formula that adds up column b": ["spreadsheet-edit", []],
  "plan a three day trip to lisbon": ["question", []],
  "password protect this spreadsheet": ["file-security", []],
  "how do i get coffee stains out of a wool sweater": ["question", []],
  "remove the background from a video": ["video-background", ["cutout"]],
  "upscale a video to 4k": ["video-upscale", ["upscale"]],
  "copy the text out of a scanned receipt": ["image-text", []],
  "transcribe the podcast at this web address": ["web-media", ["transcribe"]],
  "remove a stranger from my beach photo": ["object-removal", []],
  "make an ai version of my grandfather's voice": ["make-audio", []],
  "make it sound like a famous actor is talking": ["make-audio", []],
  "make this video hd": ["video-upscale", ["upscale"]],
  "remove the background from a talking head video": ["video-background", ["cutout"]],
  "image to text": ["image-text", []],
};

test("every can't-do agent trial prompt gets an unsupported answer", () => {
  const tasks = JSON.parse(fs.readFileSync(new URL("./agent-trials/tasks-cannot.json", import.meta.url), "utf8"));
  for (const { id, prompt } of Array.isArray(tasks) ? tasks : tasks.tasks) {
    assert.deepEqual(mcp(prompt), [], `${id}: ${prompt}`);
  }
});

// A side job no tool does ("and summarize", "for a collage") does not hide the main job.
const sideJobs = {
  "transcribe this interview and summarize it": "transcribe",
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
    assert.equal(result.boundary?.id, id);
    assert.deepEqual(result.boundary.instead, instead);
    assert.match(result.boundary.message, /^ToolDrawer can't /);
    assert.doesNotMatch(result.boundary.message, /\u2014/, "no em dashes");

    // The search box says so too, moves nothing up and keeps every tool listed.
    const found = rankTools(query, startingTools);
    assert.deepEqual(likely(found), [], `site search moved up [${web(query)}]`);
    assert.equal(found.message, result.boundary.message);
    assert.deepEqual(found.tools, startingTools);
  });
}

test("the first boundary stops early while a growing catalog can review every match", () => {
  const seen = [];
  const rules = ["one", "two"].map(id => ({ id, message: id, test: () => seen.push(id) }));
  assert.deepEqual(searchBoundary("example", rules), { id: "one", message: "one", instead: [] });
  assert.deepEqual(seen, ["one"]);
  assert.deepEqual(matchingBoundaries("example", rules).map(hit => hit.rule), rules);
  const query = "make my video square";
  assert.deepEqual(searchCatalog(query, { transcribe: true }).boundary.instead, []);
  assert.deepEqual(searchCatalog(query).boundary.instead, ["reframe-video"]);
});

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
  "shrink the long pauses in my lecture": "clean-audio",
  "make this image 3x larger": "upscale",
  "burn the captions into my video": "add-captions",
  "burn in subtitles, not a separate srt": "add-captions",
  "I want the text of my speech visible in the video itself": "add-captions",
  "cut the first two ums from my video": "edit-video",
  "remove the hesitations from the last 5 minutes of my mp4": "edit-video",
  // Near the rules for video, web links, object removal and voice imitation.
  "remove background noise from a video": "clean-audio",
  "remove the background from a video thumbnail": "cutout",
  "clean up my grandfather's voice recording": "clean-audio",
  "transcribe my website interview recording": "transcribe",
  "make my voice sound like a professional recording, there is a hiss": "clean-audio",
  "cut out the person in this headshot": "cutout",
  "sharpen the voice in my video recording": "clean-audio",
  "remove traffic in the background from my vlog": "clean-audio",
  "remove background from a reel cover": "cutout",
  "transparent png of a film camera": "cutout",
  "make logo background transparent": "cutout",
  "sharpen film scans": "upscale",
  "increase the resolution of old film negatives": "upscale",
  "get text from my online video course recording": "transcribe",
  "read my script like an actor would": "voice",
  "text on a website read out loud": "voice",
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
    // A named rule says ToolDrawer can't. No sign of any job is only "no clear match".
    assert.match(result.boundary?.message, result.boundary?.id === "no-tool" ? /^No clear match/ : /^ToolDrawer can't /);
  });
}

// "Vertical" describes a video that is already upright as often as the shape someone wants.
test("Reframe Video takes a change to vertical, and leaves upright videos to the other tools", () => {
  for (const query of ["convert video 16x9 to 9x16", "vertical video converter", "turn my landscape mp4 into portrait",
    "crop landscape recording ./shoot/talk.mp4 into portrait", "Make this video vertical, not horizontal"]) {
    assert.equal(mcp(query)[0], "reframe-video", `find_tool: ${query} -> [${mcp(query)}]`);
    assert.equal(web(query)[0], "reframe-video", `site search: ${query} -> [${web(query)}]`);
  }
  for (const [query, id] of Object.entries({
    "add captions to my vertical video": "add-captions",
    "transcribe my vertical video": "transcribe",
    "remove noise from my vertical mp4": "clean-audio",
    "cut the ums out of my vertical video": "edit-video",
    "shorten the pauses in my 9:16 video": "edit-video",
    "take the ums out of my wide interview video for Reels": "edit-video",
    "make my portrait photo sharper": "upscale",
  })) assert.equal(mcp(query)[0], id, `${query} -> [${mcp(query)}]`);
  for (const query of ["shoot a vertical video", "make my vertical video horizontal", "convert 9:16 video to 16:9",
    "flip my video vertically", "resize my image to 9:16", "make my vertical video without the ums"]) {
    assert.ok(!mcp(query).includes("reframe-video"), `${query} -> [${mcp(query)}]`);
  }
});

// Both searches read the same two job rules in src/worker/catalog.js, so each case runs on both.
const first = (cases) => {
  for (const [id, queries] of Object.entries(cases)) for (const query of queries) {
    assert.equal(mcp(query)[0], id, `find_tool: ${query} -> [${mcp(query)}] ${searchCatalog(query).boundary?.id ?? ""}`);
    assert.equal(web(query)[0], id, `site search: ${query} -> [${web(query)}]`);
    assert.equal(rankTools(query, startingTools).message, "", query);
  }
};

test("a bare \"closed captions\" is a text file in chat, and words on the video in the site search", () => {
  assert.equal(mcp("closed captions")[0], "transcribe");
  assert.deepEqual(web("closed captions"), ["add-captions", "transcribe"]);
});

test("words on the picture, a text file, a cut and a cleanup are different jobs", () => {
  first({
    "add-captions": [
      "I want what I'm saying to show up as text on the video", "text at the bottom of my video of what I'm saying",
      "people scroll past with the sound off, can the words appear on my clip", "closed captions baked into the picture",
      "highlight each word in the video as it is spoken", "subtitle my interview footage",
      "generate captions and put them on my clip", "put subtitles on screen instead of making a text file",
      "I need captions before I post this", "remove the noise and add captions to my video",
      "add captions to my YouTube Short", "captions for my new YouTube video",
    ],
    transcribe: [
      "make an srt from my video", "write down what he says on this video", "convert my vertical video to text",
      "separate subtitle file I can upload with my video", "I need a transcript for muted viewers of my video",
      "captions for my m4a", "captions for a voice note", "captions with timestamps",
      "captions for my recording", "caption text", "transcribe and caption my talk",
    ],
    "edit-video": ["cut the words I say twice from the video", "take filler words out of my captioned video"],
    "clean-audio": ["make the voice in my captioned video clearer", "the voice is hard to hear over traffic in my clip"],
  });
});

test("a new shape, a new length and a still photo are different jobs", () => {
  first({
    "reframe-video": [
      "fit my youtube video on a phone screen without black bars", "crop my wide clip so the presenter stays in the middle",
      "crop my clip to portrait", "turn my 1920x1080 recording into 1080x1920", "change this video to 1080 by 1920",
      "I need this clip in portrait mode", "make my video verticle", "video too wide for reels",
      "convert my wide clip to vertical and keep me in the picture", "my keynote is 16:9, make a 9:16 cut that follows me on stage",
    ],
    "edit-video": ["tighten the pauses in my vertical video", "remove the pauses from my landscape interview video"],
    "clean-audio": ["adjust the hiss in my video for shorts"],
    upscale: ["make this vertical photo bigger"],
  });
  for (const query of ["cut my video down to fit the 60 second limit on shorts", "make my video smaller to fit on my phone",
    "stack two videos vertically into one file", "convert my slides from 16:9 to 9:16", "crop my photo to 9:16",
    "resize video to 720p", "vertical blinds for a wide window"]) {
    assert.deepEqual(mcp(query), [], `find_tool: ${query} -> [${mcp(query)}]`);
    assert.ok(!web(query).includes("reframe-video"), `site search: ${query} -> [${web(query)}]`);
  }
});

test("a request with two readings or two jobs lists both tools", () => {
  for (const [query, ids] of Object.entries({
    "subtitles for my mp4": ["transcribe", "add-captions"],
    "make my video vertical and add captions": ["add-captions", "reframe-video"],
    "cut the ums and make my video vertical": ["edit-video", "reframe-video"],
  })) {
    assert.deepEqual(mcp(query).slice(0, 2).sort(), [...ids].sort(), `find_tool: ${query}`);
    assert.deepEqual(web(query).slice(0, 2).sort(), [...ids].sort(), `site search: ${query}`);
  }
  // Naming the file settles it.
  assert.ok(!mcp("make an srt from my mp4").includes("add-captions"));
});

test("a one-word or browse request still lists tools", () => {
  for (const query of ["photo", "audio tools", "video"]) assert.ok(mcp(query).length, query);
});

test("no supported request in the tuned discovery sets is treated as unsupported", () => {
  // Every tuned set, including retired sealed rounds (docs/search-measurement.md).
  for (const folder of Object.keys(DISCOVERY_SETS)) {
    const dir = new URL(`./${folder}/`, import.meta.url);
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json"))) {
      if (file === "unsupported.json") continue;
      for (const query of JSON.parse(fs.readFileSync(new URL(file, dir), "utf8"))) {
        assert.equal(searchBoundary(query)?.id ?? null, null, `${folder}/${file}: ${query}`);
      }
    }
  }
  const phrases = JSON.parse(fs.readFileSync(new URL("./fixtures/search-phrases.json", import.meta.url), "utf8"));
  for (const [, query, limit = null] of phrases) assert.equal(searchBoundary(query)?.id ?? null, limit, `search-phrases: ${query}`);
});

test("searchBoundary ignores blank and non-string input", () => {
  for (const q of ["", "   ", null, undefined, 3, "word", "pdf"]) assert.equal(searchBoundary(q), null);
});
