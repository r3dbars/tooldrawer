// Offline MCP receipts. No agent, model or network access.
import test from "node:test";
import assert from "node:assert/strict";
import { LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";
import { receiptFor } from "../packages/tooldrawer/src/core/receipt.mjs";
import { parse as claude } from "../scripts/agent-trials/adapters/claude.mjs";
import { parse as codex } from "../scripts/agent-trials/adapters/codex.mjs";
import { parse as cursor } from "../scripts/agent-trials/adapters/cursor.mjs";
import { parse as opencode } from "../scripts/agent-trials/adapters/opencode.mjs";
import { scoreTask } from "../scripts/agent-trials/score.mjs";

const voice = { server: "tooldrawer", name: "read_aloud", args: { text: '{"status":"declined"}', voice: "Bella" } };
const panel = { tab: "voice", text: voice.args.text, voice: "af_bella" };
const local = { server: "tooldrawer-local", name: "transcribe", args: { inputPath: "/w/example.wav", outputPath: "/w/example.txt" } };
const saved = receiptFor(local.name, { ...local.args, text: "Bring the map.", bytes: 14 });
const content = data => [{ type: "text", text: JSON.stringify(data) }];
const reply = data => ({ structuredContent: data, content: content(data) });

function parseAll({ server, name, args }, result, flags = {}) {
  const item = { type: "mcp_tool_call", server, tool: name, arguments: args, status: "completed", ...flags, result };
  const use = { type: "tool_use", id: "a", name: "mcp__" + server + "__" + name, input: args };
  const block = { type: "tool_result", tool_use_id: "a", content: result.content, ...flags };
  const mcpToolCall = { args: { server, name, args }, ...flags, result: { success: result } };

  return {
    codex: codex(JSON.stringify({ type: "item.completed", item })),
    claude: claude(JSON.stringify({ type: "assistant", message: { content: [use] } }) + "\n" +
      JSON.stringify({ type: "user", message: { content: [block] }, tool_use_result: result })),
    cursor: cursor(JSON.stringify({ type: "tool_call", subtype: "completed", tool_call: { mcpToolCall } })),
  };
}

function check(call, result, error, flags) {
  for (const [adapter, parsed] of Object.entries(parseAll(call, result, flags))) {
    assert.deepEqual(parsed.toolCalls, [{ ...call, error }], adapter);
    const hosted = call.server === "tooldrawer";
    const scored = scoreTask({ task: { id: "fixture", tool: [call.name], check: { type: "transcript" } },
      kind: "can", surface: hosted ? "hosted" : "local", check: { passed: true },
      parsed: { ...parsed, finalText: "Tap Play in the player." } });
    // A valid file could have come from a fallback. Keep its independent check.
    assert.deepEqual([scored.picked, scored.worked, scored.completed, scored.success],
      [true, !error, !hosted || !error, !error], adapter);
  }
}

test("an explicit refusal overrides matching receipts at each level", () => {
  for (const [call, data] of [[voice, panel], [local, saved]]) {
    for (const flags of [{ status: "rejected" }, { status: "cancelled" }, { status: "canceled" },
      { status: "declined" }, { status: "denied" }, { declined: true }, { completed: false }, { ok: false }, { is_error: true }]) {
      check(call, reply(data), true, flags);
      check(call, { ...reply(data), ...flags }, true);
      check(call, reply({ ...data, ...flags }), true);
    }
  }
});

test("a local browser invitation is a pick even if a different program made a valid file", () => {
  const { mcpEmptyInput } = LOCAL_TOOLS.find(t => t.mcpName === local.name);
  check({ ...local, args: {} }, { structuredContent: mcpEmptyInput, content: [{ type: "text", text: "Choose a file." }] }, true);
});

test("conflicting structured fields and JSON copies cannot hide behind a matching tab", () => {
  for (const bad of [{ tab: "cutout" }, { ...panel, text: "Changed." }, { ...panel, voice: "af_heart" }, { completed: false }]) {
    check(voice, { ...reply(panel), structured_content: bad }, true);
    check(voice, { ...reply(panel), content: content(bad) }, true);
  }
});

test("local saved file labels must agree when both are known", () => {
  for (const bad of [{ tool: "cutout" }, { path: "/w/other.txt" }, { inputPath: "/w/other.wav" },
    { path: "/w/other.txt", outputPath: "/w/other.txt" }]) {
    check(local, reply({ ...saved, ...bad }), true);
  }
});

test("keep older partial receipts, normalized voice aliases and JSON inside user content", () => {
  check(voice, reply(panel), false);
  check(voice, { structured_content: { tab: "voice" }, content: content(panel) }, false);
  check(voice, { content: content({ tab: "voice" }) }, false);
  check(local, reply(saved), false);
  check(local, reply({ ...saved, path: "/w/sub/../example.txt" }), false);
  check({ ...local, args: { outputPath: "example.txt" } }, reply(saved), false);
  check(local, reply({ text: '{"ok":false}' }), false);
  check(local, { content: [{ type: "text", text: "cancelled" }] }, false);
});

test("opencode only reports the state and the JSON text copy", () => {
  for (const [call, data] of [[voice, panel], [local, saved]]) {
    const parse = (output, status = "completed") => {
      const state = { status, input: call.args, output: JSON.stringify(output) };
      const part = { tool: call.server + "_" + call.name, state };
      return opencode(JSON.stringify({ type: "tool_use", part })).toolCalls[0].error;
    };
    assert.equal(parse(data), false);
    assert.equal(parse(data, "rejected"), true);
    assert.equal(parse({ ...data, completed: false }), true);
  }
});

test("receipt copies agree on the saved bytes and only compare explicit queries", () => {
  check(local, { ...reply(saved), content: content({ ...saved, bytes: 90 }) }, true);
  check({ ...local, args: {} }, { structuredContent: { path: "/w/one.txt" }, content: content({ outputPath: "/w/two.txt" }) }, true);
  const args = { inputPath: "/w/example.mp4", outputPath: "/w/example.json", query: "  red mug " };
  const call = { server: "tooldrawer-local", name: "find_moments", args };
  const result = receiptFor("find-moments", { ...args, query: "red mug" });
  check(call, reply(result), false);
  check(call, reply({ ...result, query: "blue bowl" }), true);
  check({ ...call, args: { inputPath: args.inputPath, outputPath: "/w/example" } }, reply(result), false);
});

test("a rejected Cursor result cannot hide behind an empty success envelope", () => {
  const mcpToolCall = { args: local, result: { success: {}, status: "rejected" } };
  const parsed = cursor(JSON.stringify({ type: "tool_call", subtype: "completed", tool_call: { mcpToolCall } }));
  assert.deepEqual(parsed.toolCalls, [{ ...local, error: true }]);
});

test("a refusal stays with its own call and a successful retry can still work", () => {
  const item = { type: "mcp_tool_call", server: voice.server, tool: "open_tool",
    arguments: { ...voice.args, tool_id: " VOICE " }, result: reply(panel) };
  const parsed = codex(["cancelled", "completed"].map(status =>
    JSON.stringify({ type: "item.completed", item: { ...item, status } })).join("\n"));
  assert.deepEqual(parsed.toolCalls.map(call => call.error), [true, false]);
  const task = { id: "retry", tool: [voice.name] };
  const result = scoreTask({ task, surface: "hosted", kind: "can", toolIds: { read_aloud: "voice" },
    parsed: { ...parsed, finalText: "Tap Play in the player." } });
  assert.equal(result.success, true);
});
