import test from "node:test";
import assert from "node:assert/strict";
import { mcpAnalytics } from "../src/worker/mcp-analytics.js";
import { tagReply } from "../src/worker/observability.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";

const env = { MCP_POSTHOG: "on", POSTHOG_PROJECT_TOKEN: "phc_test", POSTHOG_REGION: "us" };
const tools = [
  { name: "read_aloud", description: "Voice", inputSchema: { required: ["text"], properties: { text: {}, voice: {} } } },
  { name: "transcribe_audio", description: "Transcribe", inputSchema: { properties: { youtube_url: {}, hint: {} } } },
  { name: "clean_audio", description: "Clean", inputSchema: { properties: {} } },
  { name: "audiobook", description: "Audiobook", inputSchema: { properties: { text: {} } } },
  { name: "cutout", description: "Cutout", inputSchema: { properties: {} } },
  { name: "find_tool", description: "Find", inputSchema: { properties: { query: {} } } },
  {
    name: "open_tool",
    description: "Open",
    inputSchema: { required: ["tool_id"], properties: { tool_id: {}, text: {}, voice: {}, hint: {} } },
  },
];
const panel = () => tagReply(new Response("{}"), { structuredContent: {}, _meta: { ui: {} } });
const rejected = (reason) => tagReply(new Response("{}"), undefined, -32602, reason);

async function record(name, args, response = panel()) {
  const sent = [];
  const pending = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_, init) => (sent.push(JSON.parse(init.body)), new Response("{}"));
  try {
    const request = new Request("https://tooldrawer.test/mcp", { method: "POST" });
    const msg = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } };
    const a = await mcpAnalytics(env, { waitUntil: (p) => pending.push(p) }, request, msg, tools, { name: "t", version: "1" });
    a.record(msg, response, 5, crypto.randomUUID());
    a.flush();
    await Promise.all(pending);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(sent.length, 1);
  assert.equal(sent[0].batch.length, 1, "one event per call");
  assert.equal(sent[0].batch[0].event, "$mcp_tool_call");
  return sent[0].batch[0].properties;
}

const audio = (p) => [p.audio_tool, p.audio_start];

test("direct audio calls carry the browser tool ID and what the panel opens with", async () => {
  assert.deepEqual(audio(await record("read_aloud", { text: "Hello there." })), ["voice", "chat_text"]);
  assert.deepEqual(audio(await record("read_aloud", { text: " \n\t" })), ["voice", "sample"]);
  assert.deepEqual(audio(await record("read_aloud", { text: "Hi", voice: "am_adam" })), ["voice", "chat_text"]);
  assert.deepEqual(audio(await record("transcribe_audio", {})), ["transcribe", "local_input"]);
  assert.deepEqual(audio(await record("transcribe_audio", { hint: "minutes" })), ["transcribe", "local_input"]);
  assert.deepEqual(
    audio(await record("transcribe_audio", { youtube_url: "https://www.youtube.com/watch?v=aaaaaaaaaaa" })),
    ["transcribe", "youtube_link"],
  );
  assert.deepEqual(audio(await record("clean_audio", {})), ["clean-audio", "local_input"]);
  assert.deepEqual(audio(await record("clean_audio", undefined)), ["clean-audio", "local_input"]);
});

test("open_tool launches resolve every key the server accepts", async () => {
  for (const id of ["voice", "transcribe", "clean-audio"]) {
    const entry = TOOLS_CATALOG.find((t) => t.id === id);
    for (const key of [id, entry.name, entry.mcpToolName, `  ${entry.name.toUpperCase()} `]) {
      const p = await record("open_tool", { tool_id: key });
      assert.equal(p.audio_tool, id, `${key} -> ${id}`);
    }
  }
  assert.deepEqual(audio(await record("open_tool", { tool_id: "voice" })), ["voice", "sample"]);
  assert.deepEqual(audio(await record("open_tool", { tool_id: "voice", text: "Read me." })), ["voice", "chat_text"]);
  assert.deepEqual(audio(await record("open_tool", { tool_id: "voice", text: "" })), ["voice", "sample"]);
  assert.deepEqual(audio(await record("open_tool", { tool_id: "transcribe", hint: "notes" })), ["transcribe", "local_input"]);
  assert.deepEqual(audio(await record("open_tool", { tool_id: "clean-audio" })), ["clean-audio", "local_input"]);
});

test("rejected audio calls keep the target but open nothing", async () => {
  const badVoice = await record("read_aloud", { text: "Hi", voice: "nobody" }, rejected());
  assert.deepEqual([...audio(badVoice), badVoice.outcome, badVoice.route], ["voice", "none", "-32602", "rejected"]);
  const badLink = await record("transcribe_audio", { youtube_url: "not a link" }, rejected());
  assert.deepEqual(audio(badLink), ["transcribe", "none"]);
  const extra = await record("open_tool", { tool_id: "clean-audio", text: "x" }, rejected("unsupported_key"));
  assert.deepEqual([...audio(extra), extra.missing_capability], ["clean-audio", "none", "unknown_input_key"]);
  const focused = await record("open_tool", { tool_id: "voice" }, rejected("unavailable"));
  assert.deepEqual([...audio(focused), focused.missing_capability], ["voice", "none", "unavailable"]);
});

test("other calls gain no audio properties", async () => {
  const calls = [
    ["find_tool", { query: "read this aloud" }],
    ["find_tool", {}],
    ["open_tool", { tool_id: "home" }],
    ["open_tool", { tool_id: "audiobook", text: "Chapter one." }],
    ["open_tool", { tool_id: "cutout" }],
    ["open_tool", { tool_id: "voiceover" }],
    ["open_tool", { tool_id: 7 }],
    ["open_tool", {}],
    ["audiobook", { text: "Chapter one." }],
    ["cutout", {}],
    ["made_up_tool", {}],
    [undefined, {}],
  ];
  for (const [name, args] of calls) {
    const p = await record(name, args);
    assert.ok(!("audio_tool" in p) && !("audio_start" in p), `${name} ${JSON.stringify(args)}`);
  }
});

test("existing tool call fields are unchanged for audio calls", async () => {
  const p = await record("read_aloud", { text: "Hello there." });
  assert.deepEqual(
    [p.tool, p.route, p.input_kind, p.intent, p.intent_source, p.$mcp_tool_name, p.outcome],
    ["voice", "direct", "prefill", "voice", "tool", "read_aloud", "panel_offered"],
  );
  assert.deepEqual(p.$mcp_input_keys, ["text"]);
  const launch = await record("open_tool", { tool_id: "clean-audio" });
  assert.deepEqual([launch.tool, launch.route, launch.input_kind], ["clean-audio", "open", "launch"]);
});

test("audio events carry no script, hint, link, voice or raw tool key", async () => {
  const canaries = ["PRIVATE_SCRIPT_CANARY", "PRIVATE_HINT_CANARY", "PRIVATECANAR", "PRIVATE_VOICE_CANARY"];
  const events = [
    await record("read_aloud", { text: "PRIVATE_SCRIPT_CANARY", voice: "PRIVATE_VOICE_CANARY" }, rejected()),
    await record("read_aloud", { text: "PRIVATE_SCRIPT_CANARY" }),
    await record("transcribe_audio", { hint: "PRIVATE_HINT_CANARY" }),
    await record("transcribe_audio", { youtube_url: "https://youtu.be/PRIVATECANAR" }),
    await record("open_tool", { tool_id: "  Text To Speech ", text: "PRIVATE_SCRIPT_CANARY", voice: "PRIVATE_VOICE_CANARY" }),
  ];
  const json = JSON.stringify(events);
  for (const canary of canaries) assert.ok(!json.includes(canary), canary);
  assert.ok(!json.includes("Text To Speech"));
  for (const p of events) {
    assert.ok(["voice", "transcribe", "clean-audio"].includes(p.audio_tool));
    assert.ok(["chat_text", "sample", "youtube_link", "local_input", "none"].includes(p.audio_start));
  }
});
