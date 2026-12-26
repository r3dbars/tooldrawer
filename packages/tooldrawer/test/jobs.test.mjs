// Long and idle work in the local MCP server: progress, finished work kept for a
// repeated call, memory given back, one report a call, and no process left behind.
// Uses the real speech models. Process checks need `ps`, so not on Windows.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { InferenceSession } from "onnxruntime-node";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { getCacheDir } from "../src/core/assets.mjs";
import { finishedPieces } from "../src/core/finished.mjs";
import { speak } from "../src/tools/speak.mjs";
import { transcribe } from "../src/tools/transcribe.mjs";

const SERVER = new URL("../src/mcp-server.mjs", import.meta.url).href;
const SCRIPT = [
  "The harbor is quiet before dawn.", "A small boat leaves the pier with two crates of apples.",
  "The baker opens her shop at six.", "By noon the market is full of voices.", "Rain begins to fall after lunch.",
  "Children run home along the wall.", "At dusk the lighthouse turns on.", "Nobody hurries in this town.",
];

// No sentence twice: a kept one is free, and a job has to outlast the checks below.
const LONG = Array.from({ length: 6 }, (_, i) => SCRIPT.map((line) => line.replace(".", ` ${i + 10}.`)).join(" ")).join(" ");

let dir;
before(async () => { dir = await mkdtemp(path.join(os.tmpdir(), "td-jobs-")); });
after(() => rm(dir, { recursive: true, force: true }));

// Stop a job when it reports its fourth piece, then run it again from the kept work.
async function stopAndRepeat(run) {
  const controller = new AbortController();
  await assert.rejects(run({ signal: controller.signal, onProgress: ({ progress, stage }) => {
    if (["speech", "transcribe"].includes(stage) && progress >= 3 / 8) controller.abort();
  } }), { name: "AbortError" });
  const at = [];
  const result = await run({ onProgress: ({ stage }) => { if (["speech", "transcribe"].includes(stage)) at.push(performance.now()); } });
  return { result, at };
}

describe("jobs", { concurrency: false }, () => {
describe("a repeated call continues", () => {
  it("speech keeps the sentences it had finished", async t => {
    // A CPU may retry an invalid waveform with a different graph. Pieces are
    // keyed by graph, and cancelling the retry keeps the original session, so
    // count usable inferences on one graph instead of timing startup.
    const infer = InferenceSession.prototype.run;
    const sessions = new Set();
    let rendered = 0, beforeFourth, recovered;
    t.mock.method(InferenceSession.prototype, "run", async function (...args) {
      sessions.add(this);
      const output = await infer.apply(this, args);
      const pcm = output.waveform?.data;
      if (pcm && pcm.every(Number.isFinite) && pcm.some(x => Math.abs(x) >= 0.00001)) rendered++;
      return output;
    });
    const outputPath = path.join(dir, "script.wav");
    const { result, at } = await stopAndRepeat(extra => {
      const resumed = !extra.signal;
      if (resumed) {
        assert.ok(rendered >= 3, "the cancelled run finished three sentences");
        recovered = sessions.size > 1;
        rendered = 0;
      }
      return speak({ text: SCRIPT.join(" "), outputPath, overwrite: true, ...extra,
        onProgress(event) {
          if (resumed && event.stage === "speech" && event.progress === 3 / SCRIPT.length) {
            beforeFourth = rendered;
          }
          extra.onProgress(event);
        },
      });
    });
    assert.equal(at.length, SCRIPT.length);
    if (!recovered) {
      assert.equal(beforeFourth, 0, "resuming reused all three finished sentences");
    }
    assert.ok(rendered >= SCRIPT.length - 3, "the remaining sentences were voiced");
    assert.ok(result.durationSec > 12);
  });

  it("a transcript keeps the parts it had heard", async () => {
    const inputPath = path.join(dir, "script.wav");
    const { result, at } = await stopAndRepeat((extra) => transcribe({ inputPath, chunkSec: 5, ...extra }));
    assert.ok(at[1] - at[0] < (at.at(-1) - at.at(-2)) / 2, `kept ${at[1] - at[0]} ms, new ${at.at(-1) - at.at(-2)} ms`);
    assert.ok(result.text.length > 60, result.text);
    assert.match(result.text, /boat|baker|market|rain|children/i);
  });

  it("the oldest pieces go first when the limit is reached", () => {
    const pieces = finishedPieces(100);
    for (const key of ["a", "b", "c"]) pieces.add(key, key.toUpperCase(), 40);
    assert.deepEqual(["a", "b", "c"].map(pieces.get), [undefined, "B", "C"]);
  });
});

describe("the MCP server's child process", { skip: process.platform === "win32" }, () => {
  const open = [];
  after(() => Promise.all(open.map((client) => client.close().catch(() => {}))));

  async function start(options, env = {}, flags = [], server = SERVER) {
    const script = path.join(dir, `server-${open.length}.mjs`);
    await writeFile(script, `import { startMcpServer } from ${JSON.stringify(server)}; await startMcpServer(${JSON.stringify(options)});`);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [...flags, script],
      cwd: server === SERVER ? process.cwd() : dir,
      env: { ...getDefaultEnvironment(), TOOLDRAWER_CACHE_DIR: getCacheDir(), QA_MODEL_DIR: process.env.QA_MODEL_DIR ?? "", TD_SPEECH_DIR: dir, TOOLDRAWER_DIAGNOSTICS: "0", ...env },
    });
    const client = new Client({ name: "jobs-test", version: "1.0.0" });
    await client.connect(transport);
    open.push(client);
    const call = async (args, callOptions) => {
      const reply = await client.callTool({ name: "speak", arguments: args }, undefined, callOptions);
      return reply.isError ? { error: reply.content[0].text } : reply.structuredContent;
    };
    return { client, call, pid: transport.pid };
  }
  const children = (pid) => execFileSync("ps", ["-axo", "pid=,ppid=,rss="], { encoding: "utf8" }).trim().split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number)).filter(([, parent]) => parent === pid);
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const until = async (check, ms = 10_000) => {
    for (const end = Date.now() + ms; !(await check()); await delay(50)) if (Date.now() > end) return false;
    return true;
  };

  it("ends when idle, gives its memory back and still revises an earlier take", async () => {
    const { call, pid } = await start({ idleMs: 700 });
    assert.equal(children(pid).length, 0, "nothing runs before the first job");
    const first = await call({ text: SCRIPT[0] });
    const [[worker, , rss]] = children(pid);
    assert.ok(rss > 200 * 1024, `the models are in the child: ${rss} KB`);
    assert.ok(await until(() => !alive(worker)), "the idle child ends");
    const revised = await call({ takeId: first.takeId, speed: 1.4 });
    assert.ok(revised.durationSec < first.durationSec);
    assert.notEqual(children(pid)[0][0], worker);
    // The same request is answered from the finished file, without a new job.
    assert.ok(await until(() => children(pid).length === 0));
    assert.equal((await call({ text: SCRIPT[0] })).takeId, first.takeId);
    assert.equal(children(pid).length, 0);
  });

  it("hears progress, stops on cancel and keeps working after its child is killed", async () => {
    const { call, pid } = await start({ idleMs: 300 });
    const controller = new AbortController(), heard = [];
    await assert.rejects(call({ text: LONG }, { signal: controller.signal, onprogress: ({ message }) => {
      heard.push(message);
      if (/^Preparing audio/.test(message)) controller.abort();
    } }));
    assert.match(heard.at(-1), /^Preparing audio: \d+ of 48$/);
    const [[worker]] = children(pid);
    const next = call({ text: SCRIPT[1] });
    assert.ok((await next).durationSec > 1, "the queue moves on");
    await delay(900);
    assert.equal(children(pid)[0]?.[0], worker, "work cut short is kept past the idle limit");

    const interrupted = call({ text: LONG, speed: 0.9 });
    await delay(400);
    process.kill(worker, "SIGKILL");
    assert.match((await interrupted).error, /stopped before it finished/);
    assert.ok((await call({ text: SCRIPT[2] })).durationSec > 1);
  });

  for (const [how, end] of [["closed", ({ client }) => client.close()], ["killed", ({ pid }) => process.kill(pid, "SIGKILL")]]) {
    it(`leaves no process behind when the server is ${how} during a job`, async () => {
      const server = await start({});
      server.call({ text: LONG }).catch(() => {});
      assert.ok(await until(() => children(server.pid)[0]?.[2] > 300 * 1024), "the job is running");
      const [[worker]] = children(server.pid);
      await end(server);
      assert.ok(await until(() => !alive(worker) && !alive(server.pid)), "both ended");
    });
  }

  it("passes the server's Node flags on, so proxy and certificate settings reach the downloads", async () => {
    // An empty cache alone still finds the checkout's dist/qa-models. Run a
    // scratch copy with neither the package-relative nor the cwd fallback.
    const pkg = path.join(dir, "packages", "tooldrawer");
    await cp(new URL("../src", import.meta.url), path.join(pkg, "src"), { recursive: true });
    await cp(new URL("../package.json", import.meta.url), path.join(pkg, "package.json"));
    await symlink(new URL("../node_modules", import.meta.url), path.join(pkg, "node_modules"), "dir");
    const server = pathToFileURL(path.join(pkg, "src/mcp-server.mjs")).href;
    const flag = `--import=data:text/javascript,${encodeURIComponent('globalThis.fetch = async () => { throw new Error("through the proxy"); };')}`;
    const { call } = await start({}, { TOOLDRAWER_CACHE_DIR: path.join(dir, "empty-cache"), QA_MODEL_DIR: path.join(dir, "none") }, [flag], server);
    assert.match((await call({ text: SCRIPT[0] })).error, /through the proxy/);
  });

  it("sends one report a call, with what the child learned", async () => {
    const { client, call } = await start({}, { HOME: dir, TOOLDRAWER_DIAGNOSTICS: "lab" });
    await mkdir(path.join(dir, ".local/share/tooldrawer-qa"), { recursive: true });
    await call({ text: SCRIPT[3], outputPath: path.join(dir, "report.wav") });
    await client.callTool({ name: "transcribe", arguments: { inputPath: path.join(dir, "gone.wav") } });
    const rows = (await readFile(path.join(dir, ".local/share/tooldrawer-qa/cli-lab.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((r) => [r.tool, r.surface, r.ok, r.err_code, r.stage]),
      [["speak", "stdio", true, undefined, undefined], ["transcribe", "stdio", false, "invalid_input", "input_read"]]);
    assert.equal(rows[0].runtime, "ort-node-1-24-3");
    assert.ok(rows[0].hits + rows[0].attempts >= 3, "model, tokenizer and voice");
    assert.equal(rows[0].process, rows[1].process);
    assert.doesNotMatch(JSON.stringify(rows), /market|report\.wav|gone/);
  });
});
});
