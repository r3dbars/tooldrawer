import assert from "node:assert/strict";
import { Hash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { after, before, describe, it } from "node:test";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import {
  TOOL_CONTRACT,
  argsFromCli,
  assertRegisteredTools,
  assertToolContract,
  cliFlagName,
  cliOptionsFromSchema,
  defineTool,
  inspectRegisteredTools,
  isEmptyMcpInput,
  mcpInputFromSchema,
  publicToolResult,
  runDeclaredTool,
  validateToolArgs,
  verifyToolOutput,
} from "../src/core/tool-contract.mjs";
import { countLines } from "./fixtures/count-lines-tool.mjs";
import { echoBytes } from "./fixtures/echo-bytes-tool.mjs";

const SECRET = "marmalade";
const NAMES = LOCAL_TOOLS.map((tool) => tool.cliName);

function parseCli(tool, argv) {
  const { options } = cliOptionsFromSchema(tool.jsonSchema.input);
  return parseArgs({ args: argv, options, allowPositionals: true, strict: true });
}

describe("every registered tool satisfies the first-party contract", () => {
  it("covers every LOCAL_TOOLS entry and none of the synthetic fixtures", () => {
    const reports = assertRegisteredTools();
    assert.deepEqual(reports.map((report) => report.cliName), NAMES);
    assert.equal(NAMES.includes("echo-bytes"), false);
    assert.equal(NAMES.includes("count-lines"), false);
    assert.equal(inspectRegisteredTools().every((report) => report.ok), true);
  });

  for (const tool of LOCAL_TOOLS) {
    it(`${tool.cliName} maps CLI flags and optional MCP input from its schema`, () => {
      const input = tool.jsonSchema.input;
      assertToolContract(tool);
      const mapped = mcpInputFromSchema(input);
      assert.deepEqual(mapped.required, []);
      assert.equal(mapped.additionalProperties, false);
      assert.deepEqual(Object.keys(mapped.properties), Object.keys(input.properties));
      assert.equal(isEmptyMcpInput({}), true);
      validateToolArgs(input, {}, { source: "mcp" });
      const { options } = cliOptionsFromSchema(input);
      for (const [key, field] of Object.entries(input.properties)) {
        if (["text", "inputPath", "inputs", "takeId"].includes(key)) continue;
        const flag = cliFlagName(key, field);
        const name = flag.slice(2);
        if (key === "outputPath") assert.equal(options.out.type, "string");
        else assert.ok(options[name], `${tool.cliName} is missing ${flag}`);
      }
    });
  }
});

describe("defineTool declares a catalog-shaped contract", () => {
  it("freezes catalog fields on echo-bytes", () => {
    for (const key of TOOL_CONTRACT.catalogFields) assert.ok(key in echoBytes, key);
    assert.equal(echoBytes.id, echoBytes.cliName);
    assert.equal(echoBytes.mcpName, "echo_bytes");
    assert.throws(() => {
      echoBytes.summary = "changed";
    });
    assert.equal(typeof echoBytes.run, "function");
  });

  it("rejects a spec that skips overwrite, receipts or a kebab id", () => {
    const spec = {
      id: "EchoBytes",
      title: "Bad",
      summary: "Bad.",
      inputSummary: "A file.",
      outputSummary: "A copy.",
      mcpEmptyInput: { status: "awaiting_input", completed: false, webUrl: "https://tooldrawer.app/echo-bytes" },
      jsonSchema: echoBytes.jsonSchema,
      run: echoBytes.run,
    };
    assert.throws(() => defineTool(spec), /kebab-case/);
    assert.throws(() => defineTool({ ...echoBytes, id: "no-receipt", cliName: "no-receipt", mcpName: "no_receipt", receiptFields: undefined, jsonSchema: structuredClone(echoBytes.jsonSchema), run: echoBytes.run }), /receiptFields/);
  });
});

describe("echo-bytes runs through the contract end to end", () => {
  let dir;
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "td-echo-bytes-"));
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it("maps CLI flags, validates args, copies the file and keeps contents out of the receipt", async () => {
    const source = join(dir, "note.txt");
    const dest = join(dir, "copy.txt");
    await writeFile(source, `${SECRET} keeps to the file\n`);
    const parsed = parseCli(echoBytes, [source, "--label", "keep", "-o", dest, "--json"]);
    const args = argsFromCli(echoBytes.jsonSchema.input, parsed);
    assert.deepEqual(args, { inputPath: source, outputPath: dest, label: "keep" });
    assert.equal(parsed.values.json, true);

    const receipt = await runDeclaredTool(echoBytes, args);
    assert.equal(receipt.tool, "echo-bytes");
    assert.equal(receipt.path, dest);
    assert.equal(receipt.copied, true);
    assert.equal(receipt.label, "keep");
    assert.equal(typeof receipt.bytes, "number");
    assert.match(receipt.sha256, /^[a-f0-9]{64}$/);
    assert.equal(await readFile(dest, "utf8"), `${SECRET} keeps to the file\n`);
    assert.doesNotMatch(JSON.stringify(receipt), new RegExp(SECRET));

    const full = await runDeclaredTool(echoBytes, { ...args, overwrite: true }, { full: true });
    assert.equal(full.copied, true);
    assert.doesNotMatch(JSON.stringify(full), new RegExp(SECRET));
  });

  it("rejects missing CLI input, extra keys, overlong labels and empty MCP noise", () => {
    assert.throws(() => validateToolArgs(echoBytes.jsonSchema.input, {}), { code: "invalid_input" });
    assert.throws(() => validateToolArgs(echoBytes.jsonSchema.input, { inputPath: "a.txt", extra: 1 }), { code: "invalid_input" });
    assert.throws(() => validateToolArgs(echoBytes.jsonSchema.input, { inputPath: "a.txt", label: "x".repeat(33) }), { code: "invalid_input" });
    const empty = validateToolArgs(echoBytes.jsonSchema.input, {}, { source: "mcp" });
    assert.deepEqual(empty, {});
    assert.equal(isEmptyMcpInput(empty), true);
  });

  it("honors AbortSignal and refuses to replace a file without overwrite", async () => {
    const source = join(dir, "abort.txt");
    const dest = join(dir, "abort-out.txt");
    await writeFile(source, "keep\n");
    const signal = AbortSignal.abort();
    await assert.rejects(runDeclaredTool(echoBytes, { inputPath: source, outputPath: dest }, { signal }), { name: "AbortError" });
    await writeFile(dest, "already here\n");
    await assert.rejects(runDeclaredTool(echoBytes, { inputPath: source, outputPath: dest }), { code: "invalid_input" });
    assert.equal(await readFile(dest, "utf8"), "already here\n");
  });

  it("stops checking a saved receipt when cancelled mid-hash", async t => {
    const inputPath = join(dir, "verify.txt"), data = Buffer.alloc(2 ** 20 + 1, 97);
    await writeFile(inputPath, data);
    const saved = await echoBytes.run({ inputPath });
    const stop = new AbortController(), update = Hash.prototype.update;
    const hash = t.mock.method(Hash.prototype, "update", function (...args) {
      const result = update.apply(this, args);
      stop.abort();
      return result;
    });
    await assert.rejects(runDeclaredTool({ ...echoBytes, run: async () => saved },
      { inputPath }, { signal: stop.signal }), { name: "AbortError" });
    assert.equal(hash.mock.callCount(), 1);
    assert.deepEqual(await readFile(saved.path), data);
  });

  it("verifyToolOutput rejects a result whose hash does not match the file", async () => {
    const source = join(dir, "hash.txt");
    await writeFile(source, "abc\n");
    const result = await echoBytes.run({ inputPath: source, overwrite: true });
    await assert.rejects(verifyToolOutput(echoBytes, { ...result, sha256: "0".repeat(64) }), { code: "invalid_input" });
    await verifyToolOutput(echoBytes, result);
  });
});

describe("count-lines is an independently authored second workflow", () => {
  let dir;
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "td-count-lines-"));
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it("uses the same helper without sharing echo-bytes code", async () => {
    assert.equal(countLines.id, "count-lines");
    assert.notEqual(countLines.run, echoBytes.run);
    const source = join(dir, "lines.txt");
    await writeFile(source, "one\ntwo\nthree\n");
    const parsed = parseCli(countLines, [source, "--min-lines", "2"]);
    const args = argsFromCli(countLines.jsonSchema.input, parsed);
    assert.equal(args.minLines, 2);
    const receipt = await runDeclaredTool(countLines, args);
    assert.equal(receipt.lineCount, 3);
    assert.equal(receipt.tool, "count-lines");
    const report = JSON.parse(await readFile(receipt.path, "utf8"));
    assert.equal(report.lineCount, 3);
    await assert.rejects(runDeclaredTool(countLines, { ...args, minLines: 10, overwrite: true }), { code: "invalid_input" });
  });
});

describe("runDeclaredTool cancellation during work", () => {
  it("stops after the tool sees abort", async () => {
    const stop = new AbortController();
    const delayed = defineTool({
      id: "delayed-stop",
      title: "Delayed Stop",
      summary: "Wait, then stop when aborted.",
      inputSummary: "No files.",
      outputSummary: "A flag.",
      mcpEmptyInput: { status: "awaiting_input", completed: false, webUrl: "https://tooldrawer.app/delayed-stop" },
      jsonSchema: {
        input: {
          type: "object",
          additionalProperties: false,
          properties: { full: { type: "boolean", default: false, description: "Return every field (CLI: --full)." } },
        },
        output: {
          type: "object",
          properties: { path: { type: "string" }, bytes: { type: "integer" }, sha256: { type: "string" }, stopped: { type: "boolean" } },
        },
      },
      receiptFields: { stopped: "boolean" },
      async run({ signal }) {
        signal?.throwIfAborted();
        stop.abort();
        signal?.throwIfAborted();
        return { stopped: true };
      },
    });
    await assert.rejects(runDeclaredTool(delayed, {}, { signal: stop.signal }), { name: "AbortError" });
  });
});

describe("publicToolResult", () => {
  it("keeps a short receipt until full is asked", () => {
    const result = { tool: "echo-bytes", path: "/tmp/a.txt", outputPath: "/tmp/a.txt", bytes: 4, sha256: "a".repeat(64), copied: true, label: "keep", pcm: new Uint8Array([1, 2]) };
    const receipt = publicToolResult(echoBytes, result);
    assert.equal(receipt.copied, true);
    assert.equal(receipt.pcm, undefined);
    const full = publicToolResult(echoBytes, result, { full: true });
    assert.equal(full.copied, true);
    assert.equal(full.pcm, undefined);
  });
});
