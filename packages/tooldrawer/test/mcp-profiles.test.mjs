import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import { enableTwoStageDiscovery, searchLocalTools } from "../src/mcp-discovery.mjs";
import { createMcpServer } from "../src/mcp-server.mjs";
import { skills } from "../src/skills.mjs";

async function session(t, tools) {
  const server = createMcpServer({ discoveryMode: tools ? "direct" : "two-stage" });
  if (tools) enableTwoStageDiscovery(server, { tools });
  const client = new Client({ name: "profile-test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(() => client.close());
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, call: (name, args = {}) => client.callTool({ name, arguments: args }) };
}

const cleanOnly = () => structuredClone(LOCAL_TOOLS.filter(tool => tool.cliName === "clean-audio"));

test("a restricted server describes only enabled jobs and gives structured refusals", async t => {
  const { client, call } = await session(t, cleanOnly());
  const { tools } = await client.listTools();
  assert.match(client.getInstructions(), /find_tool/);
  assert.doesNotMatch(client.getInstructions() + JSON.stringify(tools), /transcribe|cutout|edit[_-]video|speak\b|upscale/);
  const batch = tools.find(tool => tool.name === "run_batch");
  assert.deepEqual(batch.inputSchema.properties.steps.items.enum, ["clean-audio", "clean_audio"]);
  for (const [name, args] of [
    ["transcribe", {}], ["run_tool", { tool_id: "transcribe" }],
    ["run_batch", { steps: ["clean-audio", "transcribe"] }],
    ["run_batch", { steps: ["clean_audio"], voice: "af_heart" }],
  ]) {
    const reply = await call(name, args);
    assert.equal(reply.isError, true);
    assert.equal(reply.structuredContent.error.code, "invalid_input");
    assert.match(reply.structuredContent.error.hint, /find_tool/);
  }
  assert.equal((await call("clean_audio")).structuredContent.status, "awaiting_input");
  const invalid = await call("run_tool", { tool_id: "clean-audio", arguments: { offline: "yes" } });
  assert.match(invalid.structuredContent.error.hint, /find_tool/);
});

test("mutating the caller's catalog after setup cannot grant a tool or batch step", async t => {
  const tools = cleanOnly();
  const { client, call } = await session(t, tools);
  Object.assign(tools[0], LOCAL_TOOLS.find(tool => tool.cliName === "transcribe"));
  assert.equal((await call("run_tool", { tool_id: "transcribe" })).isError, true);
  assert.equal((await call("run_tool", { tool_id: "clean-audio" })).structuredContent.status, "awaiting_input");
  assert.deepEqual((await call("find_tool")).structuredContent.matches.map(row => row.tool_id), ["clean-audio"]);
  const batch = (await client.listTools()).tools.find(tool => tool.name === "run_batch");
  assert.deepEqual(batch.inputSchema.properties.steps.items.enum, ["clean-audio", "clean_audio"]);
});

test("empty profiles offer discovery alone and exclude full-catalog workflow guides", async t => {
  const { client, call } = await session(t, []);
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ["find_tool"]);
  assert.doesNotMatch(client.getInstructions(), /run_tool|run_batch/);
  assert.deepEqual((await call("find_tool")).structuredContent.matches, []);
  for (const name of ["speak", "run_tool", "run_batch"]) {
    assert.equal((await call(name)).structuredContent.error.code, "invalid_input");
  }
  assert.deepEqual((await client.listResources()).resources, []);
  const list = await client.request({ method: "skills/list" }, z.object({ skills: z.array(z.unknown()) }));
  assert.deepEqual(list.skills, []);
  const { uri } = skills[0];
  await assert.rejects(client.readResource({ uri }), { code: -32602 });
  await assert.rejects(client.readResource({ uri: "tooldrawer://doctor" }), { code: -32602 });
  await assert.rejects(client.request({ method: "skills/get", params: { uri } }, z.unknown()), { code: -32602 });
});

test("browsing stays short, task queries include schemas, and callers can override both", async t => {
  const { client, call } = await session(t);
  const browse = await call("find_tool");
  assert.ok(browse.structuredContent.matches.every(entry => !entry.inputSchema));
  assert.equal(browse.structuredContent.matches.length, searchLocalTools("").matches.length);
  assert.match(browse.structuredContent.note, /find_tool/);
  const plain = await call("find_tool", { query: "list all tools" });
  assert.deepEqual(plain.structuredContent.matches, browse.structuredContent.matches);
  const query = "clean-audio";
  const schema = (await call("find_tool", { query })).structuredContent.matches[0].inputSchema;
  assert.deepEqual(schema, cleanOnly()[0].jsonSchema.input);
  assert.ok((await call("find_tool", { includeSchema: true, limit: 1 })).structuredContent.matches[0].inputSchema);
  assert.equal((await call("find_tool", { query, includeSchema: false })).structuredContent.matches[0].inputSchema, undefined);
  // Every bundled guide, then the readiness report.
  assert.equal((await client.listResources()).resources.length, skills.length + 1);
});

test("refused arguments are named in plain words, and their values are not repeated", async t => {
  const { client, call } = await session(t);
  assert.ok(client);
  for (const [name, args, message] of [
    ["run_batch", {}, "run_batch needs inputs, steps and outputDir."],
    ["speak", { text: "Hi", speed: 9 }, "speed must be 0.5 to 2."],
    ["transcribe", { inputPath: "a.wav", out: "b.txt" }, "transcribe has no field out. Use outputPath."],
    ["transcribe", { inputPath: "a.wav", input_path: "b.txt" }, "transcribe has no field input_path. Use inputPath."],
    ["run_batch", { inputs: ["a.wav"], steps: ["transcribe"], output: "b" }, "run_batch needs outputDir. run_batch has no field output. Use outputDir."],
    ["speak", { text: "Hi", "/home/PRIVATE/a.wav": true }, "speak does not have one of the fields given."],
    ["run_batch", { inputs: ["a.wav"], steps: ["transcribe"], outputDir: "b", dryRun: true, PRIVATE: 1 }, "Invalid batch preview arguments. Check the run_batch input schema."],
    ["run_batch", { inputs: [], steps: ["transcribe"], outputDir: "" }, "inputs cannot be empty. outputDir cannot be empty."],
    ["transcribe", { inputPath: "a.wav", format: "PRIVATE" }, "format must be one of json, text, srt, vtt."],
    ["find_moments", { inputPath: "a.mp4", top: 1.5 }, "top must be a whole number."],
    ["edit_video", { inputPath: "a.mp4", cuts: [{ from: "PRIVATE" }] }, "cuts[0].from must be a number."],
  ]) {
    const reply = await call(name, args);
    assert.equal(reply.isError, true);
    assert.deepEqual({ code: reply.structuredContent.error.code, message: reply.structuredContent.error.message }, { code: "invalid_input", message });
    assert.ok(reply.structuredContent.error.hint, name);
    assert.doesNotMatch(JSON.stringify(reply), /PRIVATE|MCP error|expected/);
  }
});
