import assert from "node:assert/strict";
import { test } from "node:test";
import { runCli } from "../src/cli.mjs";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import { enableTwoStageDiscovery, searchLocalTools } from "../src/mcp-discovery.mjs";
import { createMcpServer } from "../src/mcp-server.mjs";

const tasks = [
  ["read my script to me", "speak"],
  ["write down everything they said in this recording", "transcribe"],
  ["who said what in my interview", "identify-speakers"],
  ["how many people are talking in this recording", "identify-speakers"],
  ["tell me when each person starts talking", "identify-speakers"],
  ["when does the red bicycle appear in my video", "find-moments"],
  ["show me where the dog jumps in this footage", "find-moments"],
  ["find the parts of the video where the cat appears", "find-moments"],
  ["find the red car in this video", "find-moments"],
  ["locate a striped umbrella in my footage", "find-moments"],
  ["spot the dog in the clip", "find-moments"],
  ["find an orange traffic cone in my footage", "find-moments"],
  ["keep the person talking centered in my phone video", "reframe-video"],
  ["take out the dead air in my podcast", "clean-audio"],
  ["tighten up the long silences in my video", "edit-video"],
  ["make the words appear as they are spoken on this video", "add-captions"],
  ["make this tiny photo twice the size", "upscale"],
];

test("searches for words, audio or metadata do not become visual searches", () => {
  for (const query of [
    "find the word red in this video", "locate the song in my footage",
    "find a speaker by name in the clip", "find the frame rate in the video",
    "locate an email address in the footage",
  ]) {
    assert.ok(!searchLocalTools(query).matches.some(tool => tool.cliName === "find-moments"), query);
  }
});

const unsupported = [
  "split each speaker into a separate wav", "save each speaker as a separate audio file",
  "identify the speaker by name from a recording", "recognize speakers by voice",
  "remove the background from my video", "upscale my video to 4k",
  "remove background noise from a photo", "summarize this transcript",
  "when did I record this video", "find where they say hello in this video", "remove the ums from my podcast.wav",
];

test("natural tasks and neighboring unsupported jobs agree with two-stage find_tool", async (t) => {
  const server = createMcpServer({ discoveryMode: "two-stage" });
  t.after(() => server.close());
  const call = server.server._requestHandlers.get("tools/call");
  for (const [query, expected] of [...tasks, ...unsupported.map(q => [q, undefined])]) {
    const ids = searchLocalTools(query).matches.map(tool => tool.cliName);
    let output = "";
    const code = await runCli(["list", "--query", query, "--json"], {
      stdout: { write: text => { output += text; } },
    });
    assert.equal(code, 0);
    assert.deepEqual(JSON.parse(output).tools.map(tool => tool.cliName), ids, query);
    const result = await call({ method: "tools/call", params: { name: "find_tool", arguments: { query } } }, {});
    assert.deepEqual(result.structuredContent.matches.map(m => m.tool_id), ids, query);
    assert.equal(ids[0], expected, query);
  }
});

test("a restricted catalog blocks excluded direct calls, guesses and mixed batches before dispatch", async (t) => {
  const server = createMcpServer({ discoveryMode: "direct" });
  t.after(() => server.close());
  const handlers = server.server._requestHandlers;
  const dispatched = [];
  const native = handlers.get("tools/call");
  handlers.set("tools/call", (request, extra) => {
    if (["find_tool", "run_tool"].includes(request.params.name)) return native(request, extra);
    dispatched.push(request.params.name);
    return { content: [] };
  });
  const tools = LOCAL_TOOLS.filter(tool => tool.cliName === "clean-audio");
  tools.push({ ...LOCAL_TOOLS.find(tool => tool.cliName === "transcribe"), hidden: true });
  assert.equal(searchLocalTools("", tools).total, 1);
  enableTwoStageDiscovery(server, { tools });
  const call = (name, args) => handlers.get("tools/call")({ method: "tools/call", params: { name, arguments: args } }, {});
  for (const query of ["transcribe", "transcibe", "speech to text", "stt"]) {
    const found = await call("find_tool", { query });
    assert.deepEqual(found.structuredContent.matches, [], query);
  }
  for (const name of ["transcribe", "clean_audo", "denoise"]) {
    assert.equal((await call(name, {})).isError, true);
    assert.equal((await call("run_tool", { tool_id: name })).isError, true);
  }
  for (const step of ["transcribe", "denoise", "clean-audo"]) {
    assert.equal((await call("run_batch", { steps: ["clean-audio", step] })).isError, true);
  }
  assert.deepEqual(dispatched, []);
  const listed = await handlers.get("tools/list")({ method: "tools/list", params: {} }, {});
  const batch = listed.tools.find(tool => tool.name === "run_batch");
  assert.deepEqual(batch.inputSchema.properties.steps.items.enum, ["clean-audio", "clean_audio"]);
  await call("clean_audio", {});
  await call("run_tool", { tool_id: "clean-audio" });
  await call("run_batch", { steps: ["clean_audio"] });
  assert.deepEqual(dispatched, ["clean_audio", "clean_audio", "run_batch"]);
});

test("a running server keeps the jobs and schemas enabled at setup", async (t) => {
  const server = createMcpServer({ discoveryMode: "direct" });
  t.after(() => server.close());
  const captions = LOCAL_TOOLS.find(tool => tool.id === "add-captions");
  // A defineTool entry can carry a function alongside its catalog metadata.
  const tools = [{ ...structuredClone(captions), run() { assert.fail("discovery ran a job"); } }];
  enableTwoStageDiscovery(server, { tools });
  const handlers = server.server._requestHandlers;
  const call = (name, args) => handlers.get("tools/call")({ method: "tools/call", params: { name, arguments: args } }, {});

  // The host reuses its catalog to configure another session.
  tools[0].jsonSchema.input.properties = {};
  Object.assign(tools[0], LOCAL_TOOLS.find(tool => tool.id === "transcribe"));
  const browse = await call("find_tool", { includeSchema: true });
  assert.deepEqual(browse.structuredContent.matches.map(row => row.tool_id), ["add-captions"]);
  assert.deepEqual(browse.structuredContent.matches[0].inputSchema, captions.jsonSchema.input);
  const listed = await handlers.get("tools/list")({ method: "tools/list", params: {} }, {});
  const steps = listed.tools.find(tool => tool.name === "run_batch").inputSchema.properties.steps;
  assert.deepEqual(steps.items.enum, ["add-captions", "add_captions"]);
  assert.equal((await call("run_tool", { tool_id: "transcribe" })).isError, true);
  assert.equal((await call("run_tool", { tool_id: "add-captions" })).structuredContent.status, "awaiting_input");
});
