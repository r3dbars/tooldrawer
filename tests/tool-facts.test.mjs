import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker/index.js";
import { DOWNLOAD_SIZE, DRAWERS, MAX_FILE_MB, MAX_RECORDING_MINUTES } from "../src/tools/drawers.js";
import { TOOL_REGISTRY } from "../src/tools/registry.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { guides, guideFacts, VOICE_COUNT } from "../src/guides.js";
import { SEARCH_PAGES } from "../src/search-pages.js";
import { LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";
import { PANELS } from "../scripts/check-fast.mjs";
import { KOKORO_VOICES } from "../src/tools/kokoro-voices.js";
import { QUICK_DOWNLOAD_SIZE, QUICK_VOICES } from "../src/tools/quick-voices.js";
import { firstRun } from "../src/connectors.js";
import { outputName } from "../src/tools/controls.js";

const models = JSON.parse(readFileSync(new URL("../src/tools/model-files.json", import.meta.url)));
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const get = async (path, type = "text") => (await worker.fetch(new Request("https://tooldrawer.app" + path), {}))[type]();
// The bytes that cross the network: the compact file, gzip where the mirror has it, or the file itself.
const sent = file => file.compact?.bytes ?? file.gzip ?? file.bytes;
const total = id => Object.values(models[id].files).reduce((sum, file) => sum + sent(file), 0) / 1e6;

test("the website offers 4× and discovery distinguishes the chat and local 3× results", async () => {
  const { tools } = await get("/tools.json", "json");
  const upscale = tools.find(t => t.id === "upscale");
  assert.match(upscale.tagline, /4× on the web.*3× in chat.*command line/);
  assert.match(TOOLS_CATALOG.find(t => t.id === "upscale").tagline, /three times/);
  assert.match(await get("/tools"), /Image Upscaler<\/h2><p>Enlarge a small photo to four times/);
  // The last word stays with the arrow inside a separate element.
  const homeText = (await get("/")).replace(/<[^>]+>/g, "");
  assert.match(homeText, /Image Upscaler\s*Enlarge a small picture up to four times\./);
});

test("published download sizes match the pinned model files", () => {
  const kokoro = models["Kokoro-82M-v1.0-ONNX"].files;
  const range = [kokoro["onnx/model.onnx"], kokoro["onnx/model_quantized.onnx"]].map(file => Math.round(sent(file) / 1e6));
  assert.equal(DOWNLOAD_SIZE.voice, range.join("–") + " MB");
  assert.equal(DOWNLOAD_SIZE.transcribe, Math.round(total("moonshine-tiny-ONNX")) + " MB");
  assert.equal(DOWNLOAD_SIZE.cutout, Math.round(total("ormbg-ONNX")) + " MB");
  assert.equal(DOWNLOAD_SIZE["clean-audio"], Math.round(total("rnnoise")) + " MB");
});

test("every surface names the same download size", async () => {
  for (const id of ["voice", "transcribe", "cutout", "upscale"]) {
    assert.equal(TOOL_REGISTRY.find(tool => tool.id === id).size, DOWNLOAD_SIZE[id]);
    assert.equal(TOOLS_CATALOG.find(tool => tool.id === id).size, DOWNLOAD_SIZE[id]);
  }
  assert.ok(firstRun("claude").includes(`about ${DOWNLOAD_SIZE.transcribe}`));
  for (const path of Object.keys(guides)) {
    for (const url of ["/" + path, `/${path}.md`]) assert.ok((await get(url)).includes(`About ${path === "upscale" ? "8 MB" : DOWNLOAD_SIZE[path]} on first use`), url);
  }
  // The sizes before the files were compressed.
  for (const page of [...DRAWERS.map(tool => tool.path), "/voice", "/transcribe", "/free-transcription", "/remove-background", "/docs"])
    assert.doesNotMatch(await get(page), /\b(?:44|50) MB/, page);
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
  assert.ok(long.includes(`up to ${CLEAN_MAX_SECONDS / 60} minutes and ${MAX_AUDIO_FILE_BYTES / 2 ** 20} MB`));
  const pauses = read("src/tools/pauses.js");
  assert.match(pauses, /keepMs = 450, minMs = 900/);
  assert.match(JSON.stringify(SEARCH_PAGES.find(page => page.path === "/shorten-podcast-pauses")), /0\.9 seconds or more becomes 0\.45/);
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
    assert.equal(outputName(source.normalize(form), "transcript.txt"), "Reunion-equipe-final-v2-transcript.txt");
  }
  assert.equal(outputName("logo.png", "upscaled.png", "enlarged-3x.png"), "logo-upscaled.png");
  assert.equal(outputName(undefined, "upscaled.png", "enlarged-3x.png"), "enlarged-3x.png");
  assert.equal(outputName("会議.wav", "clean.wav"), "clean.wav");
  assert.equal(outputName("../../etc/passwd", "cutout.png").includes("/"), false);
});
