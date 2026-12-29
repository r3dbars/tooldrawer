// One option lives in the catalog schema, the MCP schema, a CLI flag, its help and
// the tool function. Each test names the place where it is missing. Stand-ins take
// the tools' place, so nothing is loaded or saved.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { BATCH, LOCAL_TOOLS } from "../src/catalog.mjs";
import { runBatch } from "../src/core/batch.mjs";

process.env.TOOLDRAWER_DIAGNOSTICS = "0";
const functionName = (name) => name.replace(/-(.)/g, (_, letter) => letter.toUpperCase());

let given;
globalThis.standIn = (options) => {
  given = options;
  throw new Error("only the options matter here");
};
registerHooks({
  load(url, context, next) {
    const name = /\/src\/tools\/([a-z-]+)\.mjs$/.exec(url)?.[1];
    if (!LOCAL_TOOLS.some(({ cliName }) => cliName === name)) return next(url, context);
    const extra = name === "edit-video" ? " export const addCaptions = globalThis.standIn;" : "";
    return { format: "module", shortCircuit: true, source: `export const ${functionName(name)} = globalThis.standIn;${extra}` };
  },
});
const { runCli } = await import("../src/cli.mjs");
const { createMcpServer } = await import("../src/mcp-server.mjs");
// ?real gets past the stand-ins.
const tools = async (name) => import(new URL(`../src/tools/${name === "add-captions" ? "edit-video" : name}.mjs?real`, import.meta.url).href);

const dir = import.meta.dirname, file = join(dir, "input.wav"), outputPath = join(dir, "output.wav");
// What a call cannot do without, over MCP and in a shell.
const NEEDED = {
  speak: [{ text: "Hello." }, ["Hello."]],
  batch: [{ inputs: [file], steps: ["speak"], outputDir: dir }, [file, "--steps=speak", `--out=${dir}`]],
  "clean-audio": [{ inputPath: file }, [file, "--shorten-pauses"]],
};
const SAMPLES = {
  text: "Hello again.", voice: "af_bella", inputPath: file, outputPath, layoutPath: file, wordsPath: file, background: "white",
  overrides: [{ scene: 1, layout: "fit" }], inputs: [file], steps: ["transcribe"], outputDir: dir,
  query: "red basketball shoe", queries: ["red shoe", "cell phone"], imagePath: file, endSec: 60,
  exportClipsDir: dir, thumbnailsDir: dir, transcriptPath: file, speakerNames: ["Host", "Guest"],
  musicOutputPath: outputPath,
  cuts: [{ from: 12, to: 16 }],
  font: "Inter", textColor: "#FFFFFF", highlightColor: "#FFD700",
};
const sample = (key, field) => {
  const value = field.enum?.at(-1) ?? field.minimum ?? (field.type === "boolean" ? !field.default : SAMPLES[key]);
  // Without a value, an option that never reaches its tool would look the same as one that does.
  assert.notEqual(value, undefined, `add an example of ${key} to SAMPLES in this file`);
  return value;
};

// In a shell these come without a flag. The others are --the-name, or the flag the description names.
const POSITIONAL = ["text", "inputPath", "inputs"];
const flagOf = (key, { description }) =>
  /\(CLI: (--[a-z-]+)/.exec(description)?.[1] ?? `--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;

// The server and the command use these themselves. clean-audio never downloads.
const reachesTool = (name, key) => !["full", "takeId"].includes(key) && !(name === "clean-audio" && key === "offline");

// Names and limits at every level, without the wording. MCP writes an integer's own ceiling.
const limits = ({ properties = {}, items, ...field }) => ({
  ...Object.fromEntries(["minimum", "maximum", "exclusiveMinimum", "minLength", "maxLength", "minItems", "maxItems", "enum"]
    .filter((key) => key in field && field[key] !== Number.MAX_SAFE_INTEGER)
    .map((key) => [key, key === "enum" ? [...field.enum].sort() : field[key]])),
  ...(items && { items: limits(items) }),
  ...Object.fromEntries(Object.entries(properties).map(([key, value]) => [key, limits(value)])),
});

describe("every option is the same everywhere", () => {
  let client, listed;
  before(async () => {
    client = new Client({ name: "options-test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const jobs = { run: async (_tool, options) => globalThis.standIn(options), stop() {} };
    await Promise.all([createMcpServer({ jobs, discoveryMode: "direct" }).connect(a), client.connect(b)]);
    listed = (await client.listTools()).tools;
  });
  after(() => client.close());

  async function cli(...args) {
    let out = "";
    given = undefined;
    const sink = { write: (text) => { out += text; } };
    const code = await runCli(args, { stdout: sink, stderr: sink, runBatch: globalThis.standIn });
    return { code, out };
  }

  for (const [name, destination] of [
    ["find-moments", "moments.json"], ["identify-speakers", "turns.txt"], ["remove-music", "voice.wav"],
  ]) {
    it(`${name} documents --output and forwards it like --out`, async () => {
      const path = join(dir, destination);
      const { out: help } = await cli(name, "--help");
      const { out: schema } = await cli("schema", name);
      const flags = name === "identify-speakers" ? ["--format", "text"] : [];
      await cli(name, file, "--output", path, ...flags);
      assert.equal(given.outputPath, path);
      assert.match(help, /--output\b/);
      assert.match(JSON.parse(schema).input.properties.outputPath.description, /--output\b/);
      if (flags.length) {
        assert.equal(given.format, "text");
        assert.match(help, /--format.*\btext\b/);
      }
    });
  }

  for (const { cliName } of [...LOCAL_TOOLS, BATCH]) {
    it(`${cliName} takes --output like --out, and names an option it does not have`, async () => {
      const words = (NEEDED[cliName]?.[1] ?? [file]).filter((word) => !word.startsWith("--out="));
      await cli(cliName, ...words, "--output", join(dir, "made.out"));
      assert.equal(given[cliName === "batch" ? "outputDir" : "outputPath"], join(dir, "made.out"));
      const both = await cli(cliName, ...words, "--output", "a", "-o", "b");
      assert.equal(both.code, 2);
      assert.match(both.out, /Provide either -o\/--out or --output, not both\./);
      const { code, out } = await cli(cliName, ...words, "--colour=/private/secret");
      assert.equal(code, 2);
      assert.equal(out, `Error: ${cliName} has no option --colour.\nHint: Run \`tooldrawer ${cliName} --help\` to see its options.\n`);
    });
  }

  for (const { cliName, mcpName, jsonSchema: { input } } of [...LOCAL_TOOLS, BATCH]) {
    const options = Object.entries(input.properties);
    const [needed, words] = NEEDED[cliName] ?? [{ inputPath: file }, [file]];

    it(`${mcpName} takes each one over MCP, with the same limits, and passes it on`, async () => {
      const { properties, required = [] } = listed.find(({ name }) => name === mcpName).inputSchema;
      // {} asks a tool with a browser page for its link, so only a batch cannot go without input.
      assert.deepEqual(required, cliName === "batch" ? input.required : []);
      for (const key of Object.keys(properties)) assert.ok(input.properties[key], `add ${key} to ${cliName} in src/catalog.mjs`);
      for (const [key, field] of options) {
        assert.ok(properties[key], `add ${key} to ${mcpName} in src/mcp-server.mjs`);
        assert.deepEqual(limits(properties[key]), limits(field), `the limits of ${key} differ in src/mcp-server.mjs and src/catalog.mjs`);
        assert.ok(field.description, `describe ${key} in src/catalog.mjs`);
        if (!reachesTool(cliName, key)) continue;
        given = undefined;
        const value = sample(key, field);
        const args = { ...needed, ...(key === "overwrite" && { outputPath }), [key]: value };
        const { content, structuredContent } = await client.callTool({ name: mcpName, arguments: args });
        if (cliName === "batch" && key === "dryRun") {
          // The server handles a preview directly. Starting the job worker
          // here would turn an inspection into a request to process files.
          assert.equal(given, undefined, "a preview must not launch a batch job");
          assert.equal(structuredContent?.dryRun, value, content[0].text);
          assert.equal(structuredContent.total, args.inputs.length);
          assert.equal(structuredContent.readiness.status, "no-work");
        } else {
          assert.deepEqual(given?.[key], value, `${key} does not reach the tool: ${content[0].text}`);
        }
      }
    });

    it(`${cliName} has a flag for each one, lists it in --help and passes it on`, async () => {
      const { out: help } = await cli(cliName, "--help");
      for (const [key, field] of options) {
        if (POSITIONAL.includes(key) || key === "takeId") continue;
        const flag = flagOf(key, field);
        assert.match(help, new RegExp(`${flag}(?![a-z-])`), `add ${flag} to COMMAND_HELP in src/cli.mjs, or name the flag in the description of ${key}`);

        const value = sample(key, field);
        const flagArgs = field.type === "boolean"
          ? [flag]
          : key === "queries"
            ? value.map((item) => `${flag}=${item}`)
            : key === "cuts"
              ? value.map(({ from, to }) => `${flag}=${from}-${to}`)
            : [`${flag}=${key === "steps" || key === "speakerNames" ? value.join() : typeof value === "object" ? JSON.stringify(value) : value}`];
        const { out } = await cli(cliName, ...words, ...flagArgs);
        assert.ok(given, `${flag}: ${out}`);
        if (reachesTool(cliName, key)) assert.deepEqual(given[key], value, `${flag} does not reach the tool as ${key}`);

        const { minimum, maximum, exclusiveMinimum, exclusiveMaximum } = field;
        for (const wrong of field.enum ? ["nope"] : minimum === undefined ? [] : [minimum - 1, maximum + 1]) {
          assert.equal((await cli(cliName, ...words, `${flag}=${wrong}`)).code, 2, `${flag} takes ${wrong}`);
          assert.equal(given, undefined);
        }
        if (!field.enum && exclusiveMinimum !== undefined) {
          assert.equal((await cli(cliName, ...words, `${flag}=${exclusiveMinimum}`)).code, 2, `${flag} takes exclusiveMinimum ${exclusiveMinimum}`);
          assert.equal(given, undefined);
        }
        if (!field.enum && exclusiveMaximum !== undefined) {
          assert.equal((await cli(cliName, ...words, `${flag}=${exclusiveMaximum}`)).code, 2, `${flag} takes exclusiveMaximum ${exclusiveMaximum}`);
          assert.equal(given, undefined);
        }
      }
    });

    it(`${cliName} reads each one in the tool function`, async () => {
      const { speak, speakToBuffer, ...tool } = cliName === "batch" ? { batch: runBatch } : await tools(cliName);
      const read = new Set();
      // The options are its own keys, because runBatch collects its settings with `...settings`.
      const asked = new Proxy(Object.fromEntries(options), { get: (_, key) => { read.add(key); } });
      for (const run of speak ? [speak, speakToBuffer] : [tool[functionName(cliName)]]) {
        await assert.rejects(run(asked), { code: "invalid_input" });
      }
      for (const [key] of options) {
        if (reachesTool(cliName, key)) assert.ok(read.has(key), `${key} is not a parameter of ${functionName(cliName)}`);
      }
    });
  }
});
