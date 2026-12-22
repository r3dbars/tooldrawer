import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker/index.js";
import { DRAWERS, FORMER_NAMES } from "../src/tools/drawers.js";
import { TOOLS_CATALOG, getToolById } from "../src/worker/catalog.js";
import { OTHER_NAMES, retiredTool } from "../src/tools/tool-names.js";
import { suggestCommand } from "../packages/tooldrawer/src/suggest.mjs";

const FIVE = TOOLS_CATALOG.map((t) => t.id);
async function call(name, args, path = "/mcp") {
  const res = await worker.fetch(new Request("https://tooldrawer.app" + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }), {}, { waitUntil() {}, passThroughOnException() {} });
  const { result, error } = await res.json();
  return { error, ...result?.structuredContent };
}
const find = (query, path) => call("find_tool", { query }, path);
const open = (tool_id, path) => call("open_tool", { tool_id }, path);

for (const path of ["/mcp", "/mcp/claude"]) {
  test(`${path}: no clear match is not a refusal and lists what every tool makes`, async () => {
    for (const query of ["recreate this antique lamp", "quitar el fondo de una foto", "zqxj"]) {
      const { readyNow, unsupported, instead, note } = await find(query, path);
      assert.deepEqual(readyNow, [], query);
      assert.equal(unsupported, "no-tool", query);
      assert.deepEqual(instead.map((t) => t.id).sort(), [...FIVE].sort(), query);
      assert.ok(instead.every((t) => t.mcpToolName && t.makes), query);
      assert.match(note, /^No clear match/);
      assert.doesNotMatch(note, /Tell the user ToolDrawer can't do it/);
    }
  });

  test(`${path}: a subtitle request gets Speech to Text, its limit and the command that works`, async () => {
    for (const query of ["make subtitles for my video file", "create an SRT file from a recording", "generate captions from audio"]) {
      const { readyNow, unsupported, note } = await find(query, path);
      assert.equal(readyNow[0]?.id, "transcribe", query);
      assert.equal(unsupported, undefined, query);
      assert.match(readyNow[0].localCli, /tooldrawer transcribe .*--format srt -o captions\.srt --json$/);
      assert.match(note, /panel saves plain text.*https:\/\/tooldrawer\.app\/local-subtitles/);
    }
    for (const query of ["transcribe an interview, no subtitles", "transcribe audio without timestamps or subtitles"]) {
      const plain = await find(query, path);
      assert.match(plain.readyNow[0].localCli, /--format text/, query);
      assert.doesNotMatch(plain.note, /SRT/, query);
    }
  });
}

test("translating, retiming and burning in subtitles stay unsupported", async () => {
  for (const [query, id] of [["translate an srt file into French", "translate"], ["shift my subtitles two seconds later", "subtitle-timing"],
    ["burn subtitles into my video", "captions-in-video"]]) {
    const { readyNow, unsupported, note } = await find(query);
    assert.deepEqual([readyNow, unsupported], [[], id], query);
    assert.match(note, /^ToolDrawer can't .*Tell the user ToolDrawer can't do it/);
  }
});

test("a request with no English words is not presented as five matches", async () => {
  for (const query of ["画像の背景を透明にする", "удалить фон с фотографии"]) {
    const { readyNow, unsupported, note } = await find(query);
    assert.deepEqual([readyNow, unsupported], [[], "no-tool"], query);
    assert.match(note, /Search reads English/);
  }
  // Asking what there is still lists everything.
  for (const query of ["", "what tools do you have"]) {
    const all = await find(query);
    assert.equal(all.readyNow.length, FIVE.length, query);
    assert.doesNotMatch(all.note, /for this/);
  }
});

test("open_tool accepts the other names people use for a tool", async () => {
  const names = {
    voice: ["Text to Speech", "text-to-speech", "text_to_speech", "tts", "speak", "read-aloud"],
    transcribe: ["speech-to-text", "speech_to_text", "stt", "transcribe-audio"],
    cutout: ["background-remover", "background_remover", "remove-background"],
    "clean-audio": ["clean-up-audio", "clean_up_audio", "denoise", "audio-enhancer"],
    upscale: ["image-upscaler", "photo-upscaler", "image_upscaler"],
  };
  for (const [id, list] of Object.entries(names)) for (const name of list) assert.equal((await open(name)).tab, id, name);
  // Every display, former and call name, in any spelling, on this server and in the CLI's hints.
  for (const { id, name, mcpToolName } of TOOLS_CATALOG) {
    for (const known of [name, mcpToolName, ...(FORMER_NAMES[id] ?? [])]) {
      for (const spelled of [known, known.replace(/[ _]/g, "-"), known.replace(/[ -]/g, "_").toLowerCase()]) {
        assert.equal(getToolById(spelled)?.id, id, spelled);
      }
    }
  }
  // The CLI's hint knows the same names.
  for (const { id, name, mcpToolName } of TOOLS_CATALOG) {
    for (const known of [id, name, mcpToolName, ...(FORMER_NAMES[id] ?? []), ...names[id], ...OTHER_NAMES[id]]) {
      assert.equal(getToolById(known)?.id, id, `server: ${known}`);
      assert.equal(getToolById(suggestCommand(known, { toolsOnly: true }))?.id, id, `CLI: ${known}`);
    }
  }
});

test("a retired tool is explained and never swapped for an unrelated panel", async () => {
  for (const name of ["redact", "extract", "youtube_transcript", "Split Any Song"]) {
    const { status, message, suggestions } = await open(name);
    assert.equal(status, "not_found", name);
    assert.match(message, /^ToolDrawer no longer has /, name);
    assert.deepEqual(suggestions, [], name);
  }
  for (const [name, nearest] of [["audiobook", "voice"], ["caption", "transcribe"], ["grab", "cutout"]]) {
    const { status, message, suggestions } = await open(name);
    assert.equal(status, "not_found", name);
    assert.match(message, /^ToolDrawer no longer has .*Open it only if/, name);
    assert.deepEqual(suggestions.map((s) => s.id), [nearest], name);
  }
  assert.match((await open("redact", "/mcp/claude")).error.message, /^ToolDrawer no longer has Redact/);
  for (const { id, name, mcpToolName } of [...DRAWERS, ...TOOLS_CATALOG]) {
    for (const known of [id, name, mcpToolName]) assert.equal(retiredTool(known), null, `${known} is live`);
  }
});

test("a call by its name on the local server says which call works here", async () => {
  for (const [name, right] of [["speak", "read_aloud"], ["transcribe", "transcribe_audio"], ["clean-audio", "clean_audio"]]) {
    const { error } = await call(name, { inputPath: "/private/canary.wav" });
    assert.equal(error.code, -32602);
    assert.match(error.message, new RegExp(`^Unknown tool\\. On this server the call is ${right}\\.`));
    assert.ok(!error.message.includes("canary"));
  }
  assert.match((await call("transcribe", {})).error.message, /takes no file path.*npx -y tooldrawer transcribe/);
  assert.equal((await call("nope", {})).error.message, "Unknown tool. Call tools/list for the tool names.");
});
