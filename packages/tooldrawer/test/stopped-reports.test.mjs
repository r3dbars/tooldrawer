// What an opted-in report says when a job is stopped or a call is refused, and
// that every off switch still sends nothing. No models, no network.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { after, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { measure, reportStopped } from "../src/core/diagnostics.mjs";
import { createMcpServer, installProcessHandlers } from "../src/mcp-server.mjs";

const SECRET = "marigold-ledger";
const BIN = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
const KEYS = ["TOOLDRAWER_DIAGNOSTICS", "DO_NOT_TRACK", "TOOLDRAWER_CACHE_DIR", "TOOLDRAWER_QA_RUN"];
const labels = row => [row.tool, row.ok, row.err_code, row.stage];

describe("reports for stopped and refused work", () => {
  const saved = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  let dir, rows, clients;
  before(async () => { dir = await mkdtemp(path.join(tmpdir(), "td-stopped-")); });
  beforeEach(() => {
    rows = [];
    process.env.TOOLDRAWER_CACHE_DIR = dir;
    process.env.TOOLDRAWER_DIAGNOSTICS = "audit";
    process.env.TOOLDRAWER_QA_RUN = "stopped123";
    delete process.env.DO_NOT_TRACK;
    globalThis.fetch = async (_url, { body }) => {
      rows.push(JSON.parse(body));
      return new Response(null, { status: 204 });
    };
  });
  after(async () => {
    Object.defineProperty(globalThis, "fetch", fetchDescriptor);
    for (const key of KEYS) saved[key] === undefined ? delete process.env[key] : process.env[key] = saved[key];
    for (const client of clients ?? []) await client.close();
    await rm(dir, { recursive: true, force: true });
  });

  const connect = async (jobs = { run: async () => assert.fail("a refused call started a job"), stop() {} }) => {
    const client = new Client({ name: SECRET, version: "1.0.0" });
    const server = createMcpServer({ jobs, speechDir: dir });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    (clients ??= []).push(client);
    return { client, server };
  };
  const call = (client, name, args) => client.callTool({ name, arguments: args });

  it("sends one row with a fixed code for each refused MCP call", async () => {
    const { client } = await connect();
    const refused = [
      ["transcribe", { inputPath: SECRET, format: SECRET }, "transcribe"],
      ["clean_audio", { [SECRET]: true }, "clean-audio"],
      ["cutout", { outputPath: `/${SECRET}.png` }, "cutout"],
      ["speak", { voice: SECRET }, "speak"],
      ["run_batch", { steps: SECRET }, "batch"],
    ];
    for (const [name, args] of refused) assert.equal((await call(client, name, args)).isError, true, name);
    assert.deepEqual(rows.map(labels), refused.map(([, , tool]) => [tool, false, "invalid_input", "run"]));
    assert.ok(rows.every(row => row.surface === "stdio" && row.agent === "other"));
    assert.doesNotMatch(JSON.stringify(rows), new RegExp(SECRET));
  });

  it("sends nothing for a request for guidance or a name that is not a tool", async () => {
    const { client } = await connect();
    await call(client, "transcribe", {});
    assert.equal((await call(client, SECRET, { inputPath: SECRET })).isError, true);
    assert.deepEqual(rows, []);
  });

  it("sends nothing for a refused call with reporting off", async () => {
    const { client } = await connect();
    const bad = { inputPath: SECRET, format: SECRET };
    for (const mode of [undefined, "0", "off", ""]) {
      if (mode === undefined) delete process.env.TOOLDRAWER_DIAGNOSTICS;
      else process.env.TOOLDRAWER_DIAGNOSTICS = mode;
      assert.equal((await call(client, "transcribe", bad)).isError, true);
    }
    process.env.TOOLDRAWER_DIAGNOSTICS = "audit";
    process.env.DO_NOT_TRACK = "1";
    await call(client, "transcribe", bad);
    delete process.env.DO_NOT_TRACK;
    await call(client, "transcribe", { ...bad, offline: true });
    await call(client, "clean_audio", { offline: true });
    await call(client, "run_batch", { dryRun: true, steps: SECRET });
    assert.deepEqual(rows, []);
  });

  it("reports a job once when it is stopped, even if it ends later", async () => {
    assert.equal(reportStopped(), undefined);
    let finish;
    const job = measure("speak", "1.0.0", null, false, () => new Promise(resolve => { finish = resolve; }));
    await reportStopped();
    finish(0);
    await job;
    assert.deepEqual(rows.map(labels), [["speak", false, "cancelled", "run"]]);
    assert.equal(reportStopped(), undefined);
  });

  it("reports the running call before the MCP server exits, and exits at once with reporting off", async () => {
    for (const mode of ["audit", "0"]) {
      process.env.TOOLDRAWER_DIAGNOSTICS = mode;
      rows.length = 0;
      let started, endJob = () => {};
      const running = new Promise(resolve => { started = resolve; });
      const { client, server } = await connect({
        // Closing the server ends the worker, and with it the job.
        stop: () => endJob(new Error("worker ended")),
        run: () => new Promise((_resolve, reject) => { endJob = reject; started(); }),
      });
      const sentAtExit = [];
      const proc = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
      const exited = new Promise(resolve => { proc.exit = code => { sentAtExit.push(rows.length); resolve(code); }; });
      installProcessHandlers(server, { proc, stdin: new PassThrough() });
      call(client, "transcribe", { inputPath: `/${SECRET}.wav` }).catch(() => {});
      await running;
      proc.emit("SIGINT");
      assert.equal(await exited, 0);
      assert.deepEqual(rows.map(labels), mode === "audit" ? [["transcribe", false, "cancelled", "run"]] : []);
      assert.deepEqual(sentAtExit, [rows.length]);
      assert.doesNotMatch(JSON.stringify(rows), new RegExp(SECRET));
    }
  });

  it("reports a Ctrl-C, and a forced second one, from the command", { skip: process.platform === "win32" && "needs POSIX SIGINT" }, async () => {
    // `speak` waits for its script on stdin, or never lets go when STUCK is set.
    const shim = path.join(dir, "shim.mjs");
    await writeFile(shim, `import { appendFileSync } from "node:fs";
      globalThis.fetch = async (_url, { body }) => { appendFileSync(process.env.ROWS, body + "\\n"); return new Response(null, { status: 204 }); };
      if (process.env.STUCK) AbortSignal.prototype.throwIfAborted = () => {};
      if (process.env.STUCK) process.stdin[Symbol.asyncIterator] = () => ({ next: () => new Promise(() => setInterval(() => {}, 1000)) });`);
    const stop = async (name, env, presses) => {
      const file = path.join(dir, name + ".jsonl");
      const child = spawn(process.execPath, ["--import", pathToFileURL(shim).href, BIN, "speak", "--json"],
        { env: { ...process.env, ROWS: file, ...env }, timeout: 15_000 });
      child.stdout.resume();
      child.stderr.once("data", () => {
        for (const ms of presses) setTimeout(() => child.kill("SIGINT"), ms);
      });
      const code = await new Promise(resolve => child.on("close", resolve));
      const text = await readFile(file, "utf8").catch(() => "");
      return [code, text.split("\n").filter(Boolean).map(line => labels(JSON.parse(line)))];
    };
    const cancelled = [["speak", false, "cancelled", "run"]];
    const [once, npx, forced, quiet, quietForced] = await Promise.all([
      stop("once", {}, [0]),
      stop("npx", {}, [0, 5]),
      stop("forced", { STUCK: "1" }, [0, 800]),
      stop("quiet", { TOOLDRAWER_DIAGNOSTICS: "0" }, [0]),
      stop("dnt", { STUCK: "1", DO_NOT_TRACK: "1" }, [0, 800]),
    ]);
    assert.deepEqual(once, [1, cancelled]);
    assert.deepEqual(npx, [1, cancelled]);
    assert.deepEqual(forced, [130, cancelled]);
    assert.deepEqual(quiet, [1, []]);
    assert.deepEqual(quietForced, [130, []]);
  });
});
