import { compositionFor, formatLabels } from "../src/core/composition.mjs";
// Directory-grade checks for the stdio MCP server's tool definitions, the way a registry
// inspects it: start `tooldrawer mcp` in a fresh home with the network blocked, send
// `initialize` and `tools/list` over raw stdio, and judge every listed tool's purpose,
// boundaries, parameters, return value and annotations. Downloads nothing.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BATCH, LOCAL_TOOLS } from "../src/catalog.mjs";
// The same rubric the hosted endpoints are graded with (docs/tool-grading.md).
import { gradeServer } from "../../../scripts/tool-grade/rubric.mjs";

const BIN_PATH = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
const PKG = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const NETWORK_MARKER = "TOOLDRAWER_TEST_NETWORK_ATTEMPT";

// Tools that reach public third-party sites. Model downloads from ToolDrawer's own pinned
// mirror do not count.
const OPEN_WORLD_TOOLS = new Set();
// Tools whose repeat calls make a new file each time.
const NON_IDEMPOTENT_TOOLS = new Set(["speak"]);

// Loaded before the server with --import: any outbound connection is reported and refused.
const NO_NETWORK = `
import net from "node:net";
import dns from "node:dns";
const report = (kind, target) => {
  process.stderr.write("${NETWORK_MARKER} " + kind + " " + target + "\\n");
  const error = new Error("network blocked in test");
  error.code = "ENETUNREACH";
  return error;
};
globalThis.fetch = async (input) => { throw report("fetch", typeof input === "string" ? input : input?.url); };
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first && typeof first === "object" && typeof first.path === "string") return connect.apply(this, args);
  const error = report("socket", first && typeof first === "object" ? first.host + ":" + first.port : String(first));
  process.nextTick(() => this.destroy(error));
  return this;
};
dns.lookup = (host, options, callback) => {
  const cb = typeof options === "function" ? options : callback;
  process.nextTick(() => cb(report("dns", host)));
};
`;

class RawStdioClient {
  constructor(child) {
    this.child = child;
    this.nextId = 1;
    this.pending = new Map();
    this.noise = [];
    this.stderr = "";
    this.closedError = null;
    this.exitTimer = null;
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (line.trim()) this.onLine(line);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      this.stderr += chunk;
    });
    child.stdin.on("error", (err) => {
      // Let close/exit deliver the real exit code and flushed stderr on EPIPE during an early crash.
      if (err.code === "EPIPE") return;
      this.failAll(new Error(`MCP server stdin failed: ${err.message}\nstderr:\n${this.stderr}`));
    });
    child.on("error", (err) => {
      this.failAll(new Error(`MCP server failed to start: ${err.message}\nstderr:\n${this.stderr}`));
    });
    child.on("close", (code, signal) => {
      const why = signal ? `signal ${signal}` : `code ${code}`;
      this.failAll(new Error(`MCP server exited before replying (${why}).\nstderr:\n${this.stderr}`));
    });
    child.on("exit", (code, signal) => {
      if (this.closedError || this.exitTimer) return;
      this.exitTimer = setTimeout(() => {
        const why = signal ? `signal ${signal}` : `code ${code}`;
        this.failAll(new Error(`MCP server exited before replying (${why}).\nstderr:\n${this.stderr}`));
      }, 100);
      this.exitTimer.unref();
    });
  }

  failAll(error) {
    clearTimeout(this.exitTimer);
    this.exitTimer = null;
    this.closedError ??= error;
    for (const [id, waiter] of this.pending) {
      this.pending.delete(id);
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  close() {
    this.failAll(new Error("MCP client closed."));
  }

  onLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      this.noise.push(line);
      return;
    }
    if (message?.jsonrpc !== "2.0") {
      this.noise.push(line);
      return;
    }
    const waiter = this.pending.get(message.id);
    if (!waiter) return;
    this.pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(new Error(`${message.error.code}: ${message.error.message}`));
    else waiter.resolve(message.result);
  }

  request(method, params = {}) {
    if (this.closedError) return Promise.reject(this.closedError);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out.\nstderr:\n${this.stderr}`));
      }, 15_000);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  notify(method, params = {}) {
    if (this.closedError) return;
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }
}

function sentences(text) {
  return text.split(/(?<=[.!?])\s+(?=[A-Z(])/).filter(Boolean);
}

describe("stdio MCP tool definitions (registry inspection, no downloads)", () => {
  let home;
  let cacheDir;
  let child;
  let client;
  let initialized;
  let tools;
  const description = name => tools.find(tool => tool.name === name).description;

  before(async () => {
    home = await mkdtemp(path.join(os.tmpdir(), "tooldrawer-quality-"));
    cacheDir = path.join(home, "cache");
    const env = {
      PATH: process.env.PATH ?? "",
      HOME: home,
      USERPROFILE: home,
      TOOLDRAWER_CACHE_DIR: cacheDir,
      XDG_CACHE_HOME: path.join(home, "xdg"),
      TD_SPEECH_DIR: path.join(home, "speech"),
      // An accidental measurement would create report-day and attempt a
      // network request. The preload blocks all network in this child.
      TOOLDRAWER_DIAGNOSTICS: "1",
      // List every tool here however many there are. mcp-discovery.test.mjs covers the short list.
      TOOLDRAWER_MCP_MODE: "direct",
    };
    if (process.env.SYSTEMROOT) env.SYSTEMROOT = process.env.SYSTEMROOT;
    child = spawn(
      process.execPath,
      [`--import=data:text/javascript,${encodeURIComponent(NO_NETWORK)}`, BIN_PATH, "mcp"],
      { cwd: home, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
    );
    client = new RawStdioClient(child);
    initialized = await client.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "registry-inspector", version: "1.0.0" },
    });
    client.notify("notifications/initialized");
    ({ tools } = await client.request("tools/list"));
  });

  after(async () => {
    client?.close();
    if (child) {
      if (child.exitCode === null && child.signalCode === null) {
        const stopped = new Promise((resolve) => {
          child.once("exit", resolve);
          child.once("close", resolve);
          child.once("error", resolve);
        });
        child.stdin?.end();
        child.kill();
        let force;
        let giveUp;
        await Promise.race([
          stopped,
          new Promise((resolve) => {
            force = setTimeout(() => {
              if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
              giveUp = setTimeout(resolve, 1_000);
              giveUp.unref();
            }, 2_000);
            force.unref();
          }),
        ]);
        clearTimeout(force);
        clearTimeout(giveUp);
      }
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
    }
    if (home) await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });

  it("initializes cleanly with server info, instructions and a tools capability", () => {
    assert.equal(initialized.serverInfo.name, "tooldrawer");
    assert.equal(initialized.serverInfo.version, PKG.version);
    assert.ok(initialized.capabilities?.tools, "tools capability missing");
    assert.ok(initialized.instructions && initialized.instructions.length > 40, "server instructions missing");
    assert.deepEqual(client.noise, [], "stdout must carry only JSON-RPC messages");
  });

  it("maps every local tool to a job without asking for preferential treatment", () => {
    const { instructions } = initialized;
    for (const { name } of tools) {
      assert.match(instructions, new RegExp(`\\b${name}\\b`), name);
    }
    assert.doesNotMatch(instructions, /\bprefer (them|these|tooldrawer)\b/i);
    assert.ok(Buffer.byteLength(instructions) < 1000, "keep always-loaded server guidance under 1 KB");
    assert.match(instructions, /ums.*pauses.*edit_video/);
    assert.match(instructions, /no voice cloning/i);
    assert.match(instructions, /absolute paths.*relative paths.*server.*folder/i);
    assert.match(instructions, /Do not write ffmpeg scripts/);
    assert.match(instructions, /Not for PDFs, Office/);
    assert.match(instructions, /summaries/);
    assert.match(instructions, /frame rate/);
    assert.match(description("speak"), /replacing a file requires overwrite=true/i);
    assert.match(description("transcribe"), /set outputPath, e\.g\. talk\.srt/i);
    assert.match(description("clean_audio"), /always denoises/i);
    assert.match(description("clean_audio"), /leading and trailing silence/i);
    assert.match(description("cutout"), /transparent PNG by default/i);
    assert.match(description("reframe_video"), /choice of speaker can be wrong/i);
    assert.doesNotMatch(instructions, /no local command/i);
    assert.match(description("upscale"), /1,024 pixels per side and 600,000 pixels total/);
  });

  it("distinguishes default video engines, fallbacks and optional downloads", () => {
    assert.match(description("edit_video"), /Chrome.*30 minutes.*FFmpeg.*ffprobe.*5 minutes.*4,096/);
    assert.match(description("edit_video"), /580 MB/);
    assert.match(description("add_captions"), /Chrome by default.*[Pp]reviews require FFmpeg and ffprobe/);
    assert.match(description("reframe_video"), /[Ss]peaker tracking downloads ~23 MB/);
    assert.match(description("speak"), /35 MB.*92 MB.*compact=false/);
    assert.match(description("transcribe"), /21 MB.*wordTimestamps.*547 MB/);
    assert.match(description("cutout"), /solidBackground.*without a model/);
    assert.match(description("clean_audio"), /offline.*diagnostics/);
    assert.doesNotMatch(description("clean_audio"), /uses no network/);
  });

  it("explains what clean_audio skips offline and when it needs FFmpeg", () => {
    const clean = tools.find(tool => tool.name === "clean_audio");
    const catalog = LOCAL_TOOLS.find(tool => tool.mcpName === clean.name);
    const { offline } = clean.inputSchema.properties;
    assert.equal(offline.description, catalog.jsonSchema.input.properties.offline.description);
    assert.equal(offline.description, "Skip optional diagnostics. The bundled runtime needs no model download.");
    const claims = sentences(clean.description);
    assert.ok(claims.includes("Pass offline=true to skip diagnostics."));
    assert.ok(claims.includes("No model download is needed."));
    assert.ok(claims.includes("Use FFmpeg for non-WAV formats."));
  });

  it("qualifies optional media outputs and highlight search limits", () => {
    assert.match(description("find_moments"), /highlights ignore minScore/i);
    assert.match(description("identify_speakers"), /JSON.*SRT.*VTT.*TXT/);
    assert.match(description("remove_music"), /musicPath only.*separate.*WAV/i);
    assert.match(description("remove_music"), /M4V/);
  });

  it("states cannot-do jobs in per-tool Not-for clauses", () => {
    assert.match(description("speak"), /pitch-shift/);
    assert.match(description("transcribe"), /translation, summaries/);
    assert.match(description("cutout"), /generating a new image/);
    assert.match(description("clean_audio"), /pitch-shift, voice cloning/);
    assert.match(description("edit_video"), /trim-to-time, compressing or GIFs/);
    assert.match(description("reframe_video"), /compressing, GIFs or changing frame rate/);
    assert.match(description("upscale"), /generating images/);
    assert.match(description("find_moments"), /trimming to a set duration/);
    assert.match(description("remove_music"), /composing or generating music/);
  });

  it("lists every catalog tool without touching the network or the model cache", () => {
    const names = tools.map((tool) => tool.name);
    for (const entry of LOCAL_TOOLS) {
      assert.ok(names.includes(entry.mcpName), `add server.registerTool("${entry.mcpName}") to src/mcp-server.mjs`);
      assert.deepEqual(tools.find(t => t.name === entry.mcpName)._meta["tooldrawer.app/composition"], compositionFor(entry.cliName));
    }
    // run_batch combines the catalog tools, so it is the one name outside the catalog.
    assert.deepEqual(names, [...LOCAL_TOOLS.map((entry) => entry.mcpName), "run_batch"]);
    assert.equal(new Set(names).size, names.length, "duplicate tool names");
    assert.ok(!client.stderr.includes(NETWORK_MARKER), `network attempted:\n${client.stderr}`);
    const cached = existsSync(cacheDir) ? readdirSync(cacheDir) : [];
    assert.deepEqual(cached, [], "listing tools must not download models");
    assert.ok(!existsSync(path.join(home, "xdg")), "listing tools must not create a cache");
  });

  it("answers empty calls with guidance and reports only refused ones", async () => {
    for (const { mcpName: name, cliName, mcpEmptyInput, jsonSchema } of LOCAL_TOOLS) {
      const webUrl = mcpEmptyInput?.webUrl;
      assert.deepEqual(mcpEmptyInput, { status: "awaiting_input", completed: false, webUrl }, `${name}: add mcpEmptyInput with its web page to src/catalog.mjs`);
      if (name !== "speak") assert.deepEqual(jsonSchema.input.required, ["inputPath"], "CLI still requires a file");
      assert.deepEqual(tools.find(tool => tool.name === name).inputSchema.required ?? [], [], `${name}: {} asks for its web page, so make every field optional in src/mcp-server.mjs`);
      const call = args => client.request("tools/call", { name, arguments: args });
      const result = await call({});
      assert.ok(!result.isError, `${name}: say what to do on its web page, as "${cliName}" in \`browser\` in src/mcp-server.mjs`);
      const { note, ...reply } = result.structuredContent;
      assert.deepEqual(reply, mcpEmptyInput, "no output path or artifact");
      assert.match(note, /No input was processed/);
      assert.ok(note.includes(webUrl));
      assert.deepEqual(result.content, [{ type: "text", text: note }]);
    }
    assert.deepEqual(readdirSync(home), [], "no cache, diagnostics or files");
    assert.ok(!client.stderr.includes(NETWORK_MARKER), client.stderr);
    // Reporting is on in this home, so each refused call sends its one fixed-label row.
    const call = (name, args) => client.request("tools/call", { name, arguments: args });
    let refused = 0;
    for (const { mcpName: name } of LOCAL_TOOLS) {
      const blank = name === "speak" ? { text: " " } : { inputPath: " " };
      for (const args of [{ outputPath: "unrequested.wav" }, blank, { overwrite: true }]) {
        const invalid = await call(name, args);
        refused++;
        assert.equal(invalid.isError, true, name + " must reject an incomplete job");
        assert.equal(invalid.structuredContent.error.code, "invalid_input");
        assert.ok(invalid.structuredContent.error.hint, name + " must say what to do next");
      }
    }
    // A batch has no browser page to point to. An empty one is a mistake, not a question.
    for (const args of [{}, { inputs: [], steps: ["clean-audio"], outputDir: "out" }]) {
      const batch = await call("run_batch", args);
      refused++;
      assert.equal(batch.isError, true);
      assert.equal(batch.structuredContent.error.code, "invalid_input");
    }
    const attempts = client.stderr.split("\n").filter(line => line.includes(NETWORK_MARKER));
    assert.deepEqual(attempts, Array(refused).fill(`${NETWORK_MARKER} fetch https://tooldrawer.app/api/local-events`));
    const files = readdirSync(home, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
    assert.ok(files.every(entry => /^report-day(-audit)?$/.test(entry.name)), "no models or output files");
  });

  it("gives every tool a distinct title and a well-formed name", () => {
    const titles = new Set();
    for (const tool of tools) {
      assert.match(tool.name, /^[a-z][a-z0-9_]{1,40}$/, `${tool.name}: name must be snake_case`);
      assert.ok(typeof tool.title === "string" && tool.title.trim().length >= 3, `${tool.name}: title missing`);
      assert.ok(!titles.has(tool.title), `${tool.name}: title "${tool.title}" repeats`);
      titles.add(tool.title);
    }
  });

  it("grades at least 4.5 of 5 on the TDQS rubric, with no near siblings left overlapping", () => {
    const { tools: graded, pairs } = gradeServer(tools);
    const low = graded.filter((t) => t.tdqs < 4.5).map((t) => `${t.name} ${t.tdqs} (${t.lowest}: ${t.notes[t.lowest]})`);
    assert.deepEqual(low, [], "below the bar; run npm run tools:grade -- --server local -v");
    const overlaps = pairs.filter((p) => !p.toldApart).map((p) => `${p.a} / ${p.b}: ${p.reasons.join("; ")}`);
    assert.deepEqual(overlaps, [], "near siblings not told apart");
  });

  it("states purpose, when to use, when not to, side effects and the return value", () => {
    const names = new Set(tools.map((tool) => tool.name));
    for (const tool of tools) {
      const text = tool.description ?? "";
      const label = tool.name;
      assert.ok(text.length >= 200 && text.length <= 900, `${label}: description is ${text.length} chars, want 200–900`);
      assert.match(text, /^[A-Z]/, `${label}: description must start with a capital`);
      assert.match(text, /\.$/, `${label}: description must end with a full stop`);
      assert.doesNotMatch(text, /\s{2,}|TODO|TBD/, `${label}: description has stray spacing or placeholders`);
      const [purpose] = sentences(text);
      assert.ok(purpose.length <= 220, `${label}: first sentence should state the purpose briefly`);
      assert.match(text, /\bUse it\b/, `${label}: say when to use it`);
      assert.match(text, /\bNot for\b/, `${label}: say when not to use it`);
      if (tool.inputSchema.properties.overwrite) {
        assert.match(text, /only (when|replaces if) overwrite is true|requires overwrite=true/i, `${label}: say that it keeps an existing file`);
      }
      assert.match(text, /\b[Rr]eturns?\b/, `${label}: describe the return value`);
      assert.match(text, /\b(download|network|offline|uploaded)/i, `${label}: say what leaves the machine`);
      for (const [, other] of text.matchAll(/\(use ([a-z_]+)/g)) {
        assert.ok(names.has(other), `${label}: points to unknown tool ${other}`);
        assert.notEqual(other, tool.name, `${label}: points to itself`);
      }
    }
  });

  it("describes every parameter with a strict object schema", () => {
    for (const tool of tools) {
      const schema = tool.inputSchema;
      assert.equal(schema?.type, "object", `${tool.name}: inputSchema must be an object`);
      assert.equal(schema.additionalProperties, false, `${tool.name}: unknown arguments must be rejected`);
      const properties = Object.entries(schema.properties ?? {});
      assert.ok(properties.length >= 1, `${tool.name}: no parameters`);
      for (const [key, field] of properties) {
        const where = `${tool.name}.${key}`;
        assert.ok(field.type || field.enum || field.anyOf, `${where}: type missing`);
        assert.ok(typeof field.description === "string", `${where}: description missing`);
        assert.ok(field.description.length >= 15, `${where}: description too short`);
        assert.match(field.description, /^[A-Z"(]/, `${where}: description must start with a capital`);
        assert.match(field.description, /[.)]$/, `${where}: description must end with a full stop`);
      }
      for (const key of schema.required ?? []) {
        assert.ok(schema.properties[key], `${tool.name}: required ${key} is not a property`);
      }
    }
  });

  it("offers the short receipt by default and the whole result on request", () => {
    for (const { mcpName } of LOCAL_TOOLS) {
      const tool = tools.find(({ name }) => name === mcpName);
      const { full } = tool.inputSchema.properties;
      assert.equal(full?.type, "boolean", `${mcpName}.full`);
      assert.match(full.description, /default false/i, `${mcpName}.full: state the default`);
      assert.ok(!tool.inputSchema.required?.includes("full"), `${mcpName}.full is optional`);
    }
    assert.match(initialized.instructions, /short receipt/i);
  });

  it("describes a batch as inputs, CLI or MCP steps and one output folder", () => {
    const { properties, required } = tools.find(({ name }) => name === "run_batch").inputSchema;
    assert.deepEqual(Object.keys(properties).sort(), ["dryRun", "failFast", "format", "inputs", "keepPauses", "offline", "outputDir", "solidBackground", "steps", "voice", "width"]);
    assert.deepEqual([...required].sort(), ["inputs", "outputDir", "steps"]);
    assert.deepEqual([properties.inputs.type, properties.inputs.items.type], ["array", "string"]);
    assert.equal(properties.steps.type, "array");
    assert.deepEqual(properties.steps.items.enum, BATCH.jsonSchema.input.properties.steps.items.enum);
    assert.deepEqual([...properties.format.enum].sort(), ["json", "srt", "text", "vtt"]);
    const transcribe = tools.find(({ name }) => name === "transcribe").inputSchema.properties.format;
    assert.deepEqual([...transcribe.enum].sort(), ["json", "srt", "text", "vtt"]);
  });

  it("names every composition input type in inputPath descriptions", () => {
    const token = /\b(WAV|MP3|M4A|AAC|OGG|OPUS|FLAC|MP4|M4V|MOV|WebM|MKV|PNG|JPEG|JPG|WebP|AVIF|TIFF|GIF)\b/gi;
    const toExts = (label) => ({
      WAV: [".wav"], MP3: [".mp3"], M4A: [".m4a"], AAC: [".aac"], OGG: [".ogg"], OPUS: [".opus"],
      FLAC: [".flac"], MP4: [".mp4"], M4V: [".m4v"], MOV: [".mov"], WEBM: [".webm"], MKV: [".mkv"],
      PNG: [".png"], JPEG: [".jpg", ".jpeg"], JPG: [".jpg", ".jpeg"], WEBP: [".webp"], AVIF: [".avif"],
      TIFF: [".tif", ".tiff"], GIF: [".gif"],
    }[label.toUpperCase()] ?? []);
    for (const { cliName, mcpName } of LOCAL_TOOLS) {
      const advertised = tools.find(({ name }) => name === mcpName).inputSchema.properties.inputPath?.description;
      if (!advertised) continue;
      const accepts = compositionFor(cliName).accepts;
      const promised = advertised.match(token) ?? [];
      for (const type of promised) {
        const accepted = toExts(type).some((ext) => accepts.includes(ext));
        if (!accepted && type.toUpperCase() === "AAC" && !accepts.includes(".aac")) continue;
        assert.ok(accepted, `${mcpName} advertises ${type}`);
      }
      if (promised.length) {
        for (const label of formatLabels(accepts)) {
          assert.match(advertised, new RegExp(`\\b${label}\\b`, "i"), `${mcpName} omits ${label}`);
        }
      }
    }
  });

  it("sets every annotation explicitly and consistently with what the tool does", () => {
    for (const tool of tools) {
      const a = tool.annotations ?? {};
      for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
        assert.equal(typeof a[hint], "boolean", `${tool.name}: ${hint} must be explicit`);
      }
      const props = tool.inputSchema.properties ?? {};
      const writesFiles = "outputPath" in props || "outputDir" in props;
      if (writesFiles) {
        assert.equal(a.readOnlyHint, false, `${tool.name}: writes files, so it is not read-only`);
        assert.equal(a.destructiveHint, true, `${tool.name}: replaces a file at outputPath`);
      } else {
        assert.equal(a.readOnlyHint, true, `${tool.name}: writes nothing, so it is read-only`);
      }
      if (a.readOnlyHint) assert.equal(a.destructiveHint, false, `${tool.name}: read-only cannot be destructive`);
      assert.equal(a.openWorldHint, OPEN_WORLD_TOOLS.has(tool.name), `${tool.name}: openWorldHint`);
      assert.equal(a.idempotentHint, !NON_IDEMPOTENT_TOOLS.has(tool.name), `${tool.name}: idempotentHint`);
    }
  });
});
