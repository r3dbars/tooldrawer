import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import worker from "../src/worker/index.js";
import { DOWNLOAD_SIZE, DRAWERS } from "../src/tools/drawers.js";
import { MAX_FILE_MB, MAX_RECORDING_MINUTES, MAX_UPSCALE_MB, MAX_UPSCALE_PIXELS, MAX_UPSCALE_SIDE, MAX_VIDEO_MINUTES } from "../src/tools/limits.js";
import { TOOL_REGISTRY } from "../src/tools/registry.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { websiteFacts } from "../src/website.js";
import { guides, guideFacts, VOICE_COUNT } from "../src/guides.js";
import { SEARCH_PAGES } from "../src/search-pages.js";
import { LOCAL_TOOLS, MAX_SPEECH_CHARS } from "../packages/tooldrawer/src/catalog.mjs";
import { PANELS } from "../scripts/check-fast.mjs";
import { KOKORO_VOICES } from "../src/tools/kokoro-voices.js";
import { QUICK_DOWNLOAD_SIZE, QUICK_VOICES } from "../src/tools/quick-voices.js";
import { firstRun } from "../src/connectors.js";
import { downloadMB } from "../src/tools/model-storage.js";
import { VIDEO_ASSETS } from "../src/tools/edit-video/assets.js";
import { REFRAME_TOTAL_BYTES } from "../src/tools/reframe-video/assets.js";
import { manifestWireBytes } from "../src/tools/delivery-policy.js";
import { outputName } from "../src/tools/output-name.js";
import { needs } from "../src/tools/studio.js";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const models = Object.assign({}, ...["model-files.json", "upscale-model.json"].map(file => JSON.parse(read("src/tools/" + file))));
const get = async (path, type = "text", headers = {}) => (await worker.fetch(new Request("https://tooldrawer.app" + path, { headers }), {}))[type]();
// The bytes that cross the network: the compact file, gzip where the mirror has it, or the file itself.
const sent = file => file.compact?.bytes ?? file.gzip ?? file.bytes;
const total = id => Object.values(models[id].files).reduce((sum, file) => sum + sent(file), 0) / 1e6;
// Every line with a number outside tests, scripts and generated files, as "file:line:text".
const numbered = () => execFileSync("git", ["grep", "-nI", "--no-color", "--untracked", "[0-9]", "--", "*.js", "*.mjs", "*.md", "*.json", "*.html",
  ":!tests", ":!packages/tooldrawer/test", ":!scripts", ":!*package-lock.json", ":!*skills.generated.json", ":!*/agent-skills/index.json"],
{ cwd: new URL("..", import.meta.url), encoding: "utf8", maxBuffer: 2 ** 26 }).split("\n");
const place = line => line.split(":", 2).join(":");
const SKILLS = "After changing a skill, run node scripts/build-agent-skills.mjs.";

test("the website, chat and the terminal all say 4× and Real-ESRGAN", async () => {
  const { model, size, tagline } = TOOLS_CATALOG.find(tool => tool.id === "upscale");
  const web = websiteFacts.upscale;
  assert.match(tagline, /four times/);
  assert.equal(model, web.model);
  assert.equal(tagline, web.tagline);
  assert.equal(size, web.size);

  // The website's page and its app each hold these facts too.
  const page = Object.fromEntries(guideFacts("upscale"));
  assert.ok(page.Model.startsWith(web.model + ",") && page.Download.startsWith(`About ${web.size} `) && page.Output.includes("4×"));
  globalThis.__SITE_BUILD__ = true;
  const site = (await import("../src/tools/drawers.js?site")).DRAWERS.find(tool => tool.id === "upscale");
  delete globalThis.__SITE_BUILD__;
  assert.deepEqual([site.model, site.tagline], [web.model, web.tagline]);

  for (const path of ["/tools", "/no-such-page"]) {
    const html = await get(path, "text", { accept: "text/html" });
    assert.ok(html.includes(web.tagline), path);
  }
  const homeText = (await get("/")).replace(/<[^>]+>/g, "");
  assert.match(homeText, /Image Upscaler\s*Enlarge a small picture up to four times\./);
  const terms = await get("/terms");
  assert.ok(terms.includes(`<code>${model}</code>`), model);
  const docs = await get("/docs");
  assert.ok(docs.includes(tagline) && docs.includes(model) && docs.includes("Image Upscaler enlarges up to 4×."));
  const entry = (await get("/tools.json", "json")).tools.find(tool => tool.id === "upscale");
  assert.deepEqual([entry.model, entry.size, entry.tagline, entry.web], [model, size, tagline, web]);
  for (const path of ["/tools.json", "/llms.txt", "/llms-full.txt", "/upscale.md"]) assert.ok((await get(path)).includes(guides.upscale.agentNote), path);
});

test("published download sizes match the pinned model files", () => {
  const kokoro = models["Kokoro-82M-v1.0-ONNX"].files;
  const range = [kokoro["onnx/model.onnx"], kokoro["onnx/model_quantized.onnx"]].map(file => Math.round(sent(file) / 1e6));
  assert.equal(DOWNLOAD_SIZE.voice, range.join("–") + " MB");
  assert.equal(DOWNLOAD_SIZE.transcribe, Math.round(total("moonshine-tiny-ONNX")) + " MB");
  assert.equal(DOWNLOAD_SIZE.cutout, Math.round(total("ormbg-ONNX")) + " MB");
  assert.equal(DOWNLOAD_SIZE["clean-audio"], Math.round(total("rnnoise")) + " MB");
  // The video models come whole from their publishers. Captions need only the one that reads words.
  const words = VIDEO_ASSETS.filter(file => file.path.startsWith("nano/"));
  assert.equal(DOWNLOAD_SIZE["add-captions"], Math.round(words.reduce((sum, file) => sum + file.bytes, 0) / 1e6) + " MB");
  assert.equal(DOWNLOAD_SIZE["reframe-video"], Math.round(REFRAME_TOTAL_BYTES / 1e6) + " MB");
  // Pinned direct-origin tools must advertise actual wire bytes (raw until mirrored), never unmirrored gzip sizes.
  for (const id of ["find-moments", "identify-speakers", "remove-music"]) {
    const origins = JSON.parse(read(`src/tools/${id}/origins.json`));
    const expectedMB = Math.round(manifestWireBytes(origins, { mirrored: false }) / 1e6);
    assert.equal(DOWNLOAD_SIZE[id], expectedMB + " MB", `${id} DOWNLOAD_SIZE must match actual wire bytes`);
    assert.equal(downloadMB[id], expectedMB, `${id} downloadMB must match actual wire bytes`);
  }
  // Image Upscaler adds its ONNX runtime, whose compressed size is not pinned: about 3 MB.
  assert.equal(DOWNLOAD_SIZE.upscale, Math.round(total("realesr-general-x4v3-onnx") + 3) + " MB");
  assert.equal(downloadMB.upscale, Math.round(total("realesr-general-x4v3-onnx") + 3));
});

test("every tool says what it downloads, the same in both size tables", () => {
  // Text to Speech is a range in one table.
  for (const { id } of TOOL_REGISTRY.filter(tool => tool.id !== "voice")) {
    const mb = downloadMB[id];
    assert.equal(DOWNLOAD_SIZE[id], mb ? Math.round(mb) + " MB" : "No download needed",
      `${id}: DOWNLOAD_SIZE in src/tools/drawers.js says ${DOWNLOAD_SIZE[id]}, downloadMB in src/tools/model-storage.js says ${mb}. Give both the size, or leave it out of downloadMB and write "No download needed".`);
  }
});

test("studio.js says what every file tool needs", () => {
  assert.deepEqual(Object.keys(needs).sort(), DRAWERS.map(tool => tool.id).sort());
  for (const { id } of DRAWERS.filter(tool => tool.category === "Video")) for (const field of ["supported", "verb", "leftovers"])
    assert.ok(needs[id][field], `${id}: a video tool needs ${field} in src/tools/studio.js`);
});

// The ways a sentence states a download size, which is the group. A new wording needs its own.
const TYPED_SIZES = [
  /(?:downloads|downloading|models(?: are| first,|,)?|model of|reframe[- ]video|approxSize:|\|) [("]?(?:about |a ~?|~)(\d[\d.]*) MB/gi,
  /\ba (\d[\d.]*) MB (?:first download|download|voice model)/gi,
  /about (\d[\d.]*) MB (?:more|in \w+ files|on CPU)/gi,
  /about \d+ MB (?:and|on CPU or) (\d[\d.]*) MB/gi,
];

test("a download size typed in a sentence is one some tool has", () => {
  // The npm package with its libraries is 160 MB.
  const sizes = new Set([...Object.values(DOWNLOAD_SIZE), QUICK_DOWNLOAD_SIZE, downloadMB.upscale, 160].join(" ").match(/[\d.]+/g));
  const typed = numbered().flatMap(line => TYPED_SIZES.flatMap(stated => [...line.matchAll(stated)].map(([, size]) => [place(line), size])));
  assert.ok(typed.length, "No sentence states a download size any more. Update TYPED_SIZES.");
  const wrong = typed.filter(([, size]) => !sizes.has(size)).map(([where, size]) => `${where} says ${size} MB`);
  assert.ok(!wrong.length, `No tool has these sizes now. Compare with DOWNLOAD_SIZE in src/tools/drawers.js. ${SKILLS}\n${wrong.join("\n")}`);
});

test("every surface names the same download size", async () => {
  for (const { id } of TOOLS_CATALOG) {
    assert.equal(TOOL_REGISTRY.find(tool => tool.id === id).size, DOWNLOAD_SIZE[id]);
    assert.equal(TOOLS_CATALOG.find(tool => tool.id === id).size, DOWNLOAD_SIZE[id]);
  }
  assert.ok(firstRun("claude").includes(`about ${DOWNLOAD_SIZE.transcribe}`));
  for (const path of Object.keys(guides)) {
    const size = path === "upscale" ? downloadMB.upscale + " MB" : DOWNLOAD_SIZE[path];
    for (const url of ["/" + path, `/${path}.md`]) assert.ok((await get(url)).includes(/\d/.test(size) ? `About ${size} on first use` : size), url);
  }
  // The sizes before the files were compressed.
  for (const page of [...DRAWERS.map(tool => tool.path), "/voice", "/transcribe", "/free-transcription", "/remove-background", "/docs"])
    assert.doesNotMatch(await get(page), /\b(?:44|50) MB/, page);
});

test("no guide page has a gap", async () => {
  for (const id of Object.keys(guides)) {
    const [gap] = (await get(`/${id}.md`)).match(/.*undefined.*/) ?? [];
    assert.ok(!gap, `/${id}.md says "${gap}". Complete its entry and its license in src/guides.js.`);
  }
});

test("published limits are the ones the tools enforce", async () => {
  assert.ok(read("src/tools/transcribe.js").includes("source.size > MAX_FILE_MB * 2 ** 20"));
  const facts = Object.fromEntries(guideFacts("transcribe"));
  assert.ok(facts.Limits.includes(`${MAX_FILE_MB} MB`) && facts.Limits.includes(`${MAX_RECORDING_MINUTES} minutes`));
  const html = await get("/transcribe");
  for (const page of [html, await get("/free-transcription")])
    assert.ok(page.includes("Files up to 500 MB. Microphone recordings stop after 60 minutes."));

  const { CLEAN_MAX_SECONDS, LONG_CLEAN_SECONDS, MAX_AUDIO_FILE_BYTES } = await import("../src/tools/sound.js");
  assert.ok(guides["clean-audio"].limit.includes(`${LONG_CLEAN_SECONDS / 3600} hours`));
  const long = JSON.stringify(SEARCH_PAGES.find(page => page.path === "/long-interview-audio"));
  // Past these the file is read in pieces. Nothing on the page stops there.
  assert.ok(long.includes(`Above ${CLEAN_MAX_SECONDS / 60} minutes or ${MAX_AUDIO_FILE_BYTES / 2 ** 20} MB`));
  assert.ok(JSON.stringify(SEARCH_PAGES.find(page => page.path === "/shorten-podcast-pauses")).includes(`up to ${LONG_CLEAN_SECONDS / 3600} hours`));
  const pauses = read("src/tools/pauses.js");
  assert.match(pauses, /keepMs = 450, minMs = 900/);
  assert.match(JSON.stringify(SEARCH_PAGES.find(page => page.path === "/shorten-podcast-pauses")), /0\.9 seconds or more becomes 0\.45/);
});

// Where a sentence, or a check in another package, types a limit that src/tools/limits.js or the package's catalog holds.
// The group is the number, or two sides to multiply. "Up to 30 minutes" also describes visits and
// jobs, so a video limit counts only on a line about video.
const aboutUpscale = /upscal|enlarge|super.resolution|600,?000 pixels|thumbnail fits exactly|small (?:still )?image/i;
const TYPED_LIMITS = [
  [MAX_VIDEO_MINUTES, /(?:up to|at most|\|) (\d+) minutes|(\d+) minutes? (?:long|or less|limit)/gi, /video|reframe|mp4|scene/i, /ffmpeg|ffprobe|fallback|tracking on MP4s/i],
  [MAX_UPSCALE_SIDE, /([\d,]+)(?: pixels| px)? per side|side (?:can exceed|is over) ([\d,]*\d)|max\(width, height\) > (\d+)/g, aboutUpscale, /ffmpeg|ffprobe/i],
  [MAX_UPSCALE_PIXELS, /([\d,]+) pixels(?: in)? total|up to ([\d,]{7,}) pixels|([\d,]+ × [\d,]+) thumbnail fits exactly|MAX_PIXELS = (\d+)/g, aboutUpscale],
  [MAX_UPSCALE_PIXELS / 1e6, /up to ([\d.]+) megapixels/g, aboutUpscale],
  [MAX_UPSCALE_MB, /(\d+) MB, [\d,]+ pixels per side|per side and (\d+) MB|image up to (\d+) MB|path\)\)\.size > (\d+)e6/g, aboutUpscale, /JSON file/i],
  [MAX_SPEECH_CHARS, /([\d,]{6,}) characters/g],
];

test("every typed copy of a video, upscaler or speech limit names the limit in the code", () => {
  const found = new Set(), wrong = [];
  for (const line of numbered()) for (const [limit, stated, about, except] of TYPED_LIMITS) {
    if (about && !about.test(line)) continue;
    if (except && except.test(line)) continue;
    for (const [, ...groups] of line.matchAll(stated)) {
      const typed = groups.find(Boolean);
      found.add(limit);
      if (typed.replaceAll(",", "").split(" × ").reduce((a, b) => a * b, 1) !== limit) wrong.push(`${place(line)} says ${typed}, not ${limit}`);
    }
  }
  for (const limit of [MAX_VIDEO_MINUTES, MAX_UPSCALE_SIDE, MAX_UPSCALE_PIXELS, MAX_UPSCALE_MB, MAX_SPEECH_CHARS])
    assert.ok(found.has(limit), `No sentence states ${limit} any more. Update its pattern in TYPED_LIMITS.`);
  assert.ok(!wrong.length, `src/tools/limits.js, or catalog.mjs in the package, has another number. Fix these lines. ${SKILLS}\n${wrong.join("\n")}`);
});

test("every voice has its own measured level", () => {
  for (const { name, gain } of [...KOKORO_VOICES, ...QUICK_VOICES]) assert.ok(gain > 0.4 && gain < 2.5, name);
});

test("voice counts say how many each surface offers", async () => {
  assert.equal(VOICE_COUNT, KOKORO_VOICES.length + QUICK_VOICES.length);
  const names = [...KOKORO_VOICES, ...QUICK_VOICES].map(voice => voice.name);
  const row = Object.fromEntries(guideFacts("voice")).Voices;
  for (const name of names) assert.ok(row.includes(name), name);
  const { tools } = await get("/tools.json", "json");
  const voice = tools.find(tool => tool.id === "voice");
  const callable = voice.inputSchema.properties.voice.enum;
  assert.equal(callable.length, KOKORO_VOICES.length);
  const note = `can choose ${callable.length} of the ${VOICE_COUNT} voices`;
  assert.ok(voice.description.includes(note));
  for (const path of ["/voice.md", "/llms.txt", "/llms-full.txt"]) assert.ok((await get(path)).includes(note), path);
  // Quick voices run another model, so choosing one is a second download.
  for (const path of ["/voice", "/voice.md", "/free-text-to-speech"]) {
    const page = await get(path);
    assert.ok(page.includes("Kitten TTS Nano") && page.includes(QUICK_DOWNLOAD_SIZE), path);
  }
  // A restricted chat frame has only the Kokoro voices, so the library card gives no number.
  assert.doesNotMatch(read("src/ui/library.js"), /\d+ voices/);
});

test("the tool table in AGENTS.md names the calls, commands and files the code uses", () => {
  const rows = read("AGENTS.md").split("\n").filter(line => /^\| .*`src\/tools\//.test(line))
    .map(line => line.split("|").slice(1, -1).map(cell => cell.trim().replaceAll("`", "")));
  const commands = Object.fromEntries(LOCAL_TOOLS.map(tool => [new URL(tool.mcpEmptyInput.webUrl).pathname.slice(1), tool.cliName]));
  assert.deepEqual(rows.sort(), TOOLS_CATALOG.map(tool => [tool.name, tool.id, tool.mcpToolName, commands[tool.id] ?? "none", PANELS[tool.id]]).sort());
  // The two sentences under the table.
  for (const { cliName, mcpName } of LOCAL_TOOLS) {
    const file = cliName === "add-captions" ? "edit-video" : cliName;
    assert.ok(read(`packages/tooldrawer/src/tools/${file}.mjs`));
    assert.equal(mcpName, cliName.replaceAll("-", "_"));
  }
});

test("downloads are named after the source file", () => {
  assert.equal(outputName("blue mug.jpg", "cutout.png"), "blue-mug-cutout.png");
  assert.equal(outputName("interview.final.m4a", "clean.wav"), "interview.final-clean.wav");
  const source = "Réunion équipe (final) v2.mp3";
  for (const form of ["NFC", "NFD"]) {
    assert.equal(outputName(source.normalize(form), "transcript.txt"), "Réunion-équipe-final-v2-transcript.txt");
  }
  assert.equal(outputName("logo.png", "upscaled.png", "enlarged-3x.png"), "logo-upscaled.png");
  assert.equal(outputName(undefined, "upscaled.png", "enlarged-3x.png"), "enlarged-3x.png");
  assert.equal(outputName("../../etc/passwd", "cutout.png").includes("/"), false);
});

test("a download keeps a name in any script, valid on every computer", () => {
  const name = source => outputName(source, "clean.wav");
  for (const [source, expected] of [
    ["会議.wav", "会議-clean.wav"], ["東京の録音 2.mp3", "東京の録音-2-clean.wav"], ["Интервью 3.mp3", "Интервью-3-clean.wav"],
    ["مقابلة.mp3", "مقابلة-clean.wav"], ["हिन्दी.m4a", "हिन्दी-clean.wav"], ["می\u200cخواهم.wav", "می-خواهم-clean.wav"],
    ["🎤 demo 👩🏽‍💻.wav", "🎤-demo-👩🏽💻-clean.wav"], ["🇯🇵❤️.wav", "🇯🇵❤️-clean.wav"],
    ["take 1?*<>:\"|\\.wav", "take-1-clean.wav"], ["memo. .wav", "memo-clean.wav"], [".. notes.wav", "notes-clean.wav"],
    ["CON.final.wav", "CON_.final-clean.wav"], ["com1.wav", "com1-clean.wav"], ["console.log.wav", "console.log-clean.wav"],
    ["a\u202egnp.wav", "a-gnp-clean.wav"], ["bad\ud83d half.wav", "bad-half-clean.wav"], ["\u200d.wav", "clean.wav"], ["???.wav", "clean.wav"],
  ]) assert.equal(name(source), expected, JSON.stringify(source));
  // Two Korean spellings of one name are the same download.
  assert.equal(name("인터뷰.wav".normalize("NFD")), name("인터뷰.wav"));
  for (const long of ["録音".repeat(80), "🧑🏽".repeat(40), "é".normalize("NFD").repeat(200), "क्षि".repeat(60), "x".repeat(59) + "😀 tail"]) {
    const saved = name(long + ".wav"), base = saved.slice(0, -"-clean.wav".length);
    assert.ok(base.length > 40 && base.length <= 60, base);
    assert.ok(long.normalize("NFC").startsWith(base));
    // The next character starts a new one, so nothing was cut in half.
    const whole = [...new Intl.Segmenter().segment(long.normalize("NFC"))].map(part => part.index);
    assert.ok(whole.includes(base.length), "split at " + base.length);
    assert.ok(Buffer.byteLength(saved) <= 255);
    assert.doesNotThrow(() => encodeURIComponent(saved));
  }
});

test("side limits belong to the tool making the claim", () => {
  const [, pattern, about] = TYPED_LIMITS.find(([limit]) => limit === MAX_UPSCALE_SIDE);
  const sides = line => about.test(line) ? [...line.matchAll(pattern)].map(m => m[1]) : [];
  assert.deepEqual(sides("Scan a page up to 4,096 pixels per side."), []);
  assert.deepEqual(sides("Image Upscaler accepts 4,096 pixels per side."), ["4,096"]);
});
