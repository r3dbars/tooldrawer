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
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { getCacheDir } from "../src/core/assets.mjs";
import { finishedPieces } from "../src/core/finished.mjs";
import { trackStages } from "../src/core/stage.mjs";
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

// Stop a job when it reports its fourth piece, then run it again. Counts how often each
// piece of the second run loads or runs a model. Not timed: a kept piece takes a few
// milliseconds, so one pause on a busy computer would look like new work.
async function stopAndRepeat(run) {
  const isPiece = ({ stage }) => ["speech", "transcribe"].includes(stage);
  const controller = new AbortController();
  let reported = 0;
  await assert.rejects(run({ signal: controller.signal, onProgress: (event) => {
    if (!isPiece(event)) return;
    reported++;
    if (event.progress >= 3 / 8) controller.abort();
  } }), { name: "AbortError" });
  const modelSteps = [];
  const holder = { set stage(stage) { if (modelSteps.length && /^model_/.test(stage)) modelSteps[modelSteps.length - 1]++; } };
  const result = await trackStages(holder, () => run({ onProgress: (event) => { if (isPiece(event)) modelSteps.push(0); } }));
  // The piece it stopped at was reported, not finished.
  return { result, modelSteps, kept: reported - 1 };
}

function assertKept({ modelSteps, kept }) {
  assert.ok(kept >= 2 && kept < modelSteps.length, `${kept} of ${modelSteps.length} pieces finished before the stop`);
  modelSteps.forEach((steps, i) => assert.equal(steps > 0, i >= kept, `piece ${i + 1}, ${kept} kept, model steps: ${modelSteps}`));
}

describe("a repeated call continues", () => {
  it("speech keeps the sentences it had finished", async () => {
    const outputPath = path.join(dir, "script.wav");
    const { result, ...pieces } = await stopAndRepeat((extra) => speak({ text: SCRIPT.join(" "), outputPath, overwrite: true, ...extra }));
    assert.equal(pieces.modelSteps.length, SCRIPT.length);
    assert.equal(pieces.kept, 3);
    assertKept(pieces);
    assert.equal(result.warmSession, true);
    assert.equal(result.reusedGroups, 3);
    assert.equal(result.generatedGroups, 5);
    assert.ok(result.durationSec > 12);
  });

  it("a transcript keeps the parts it had heard", async () => {
    const inputPath = path.join(dir, "script.wav");
    const { result, ...pieces } = await stopAndRepeat((extra) => transcribe({ inputPath, chunkSec: 5, ...extra }));
    assertKept(pieces);
    for (const word of ["harbor", "apples", "market", "lighthouse", "town"]) assert.match(result.text, new RegExp(word, "i"));
  });

  it("the oldest pieces go first when the limit is reached", () => {
    const pieces = finishedPieces(100);
    for (const key of ["a", "b", "c"]) pieces.add(key, key.toUpperCase(), 40);
    assert.deepEqual(["a", "b", "c"].map(pieces.get), [undefined, "B", "C"]);
  });

  it("replacing a piece does not count its bytes twice", () => {
    const pieces = finishedPieces(100);
    pieces.add("a", "A", 40);
    pieces.add("a", "AA", 40);
    pieces.add("b", "B", 40);
    assert.deepEqual(["a", "b"].map(pieces.get), ["AA", "B"]);
    pieces.add("c", "C", 40);
    assert.deepEqual(["a", "b", "c"].map(pieces.get), [undefined, "B", "C"]);
  });
});

// Loaded into the child with --import. Writes down each voice model it opens and each time
// one runs, so reuse is counted and not guessed from how long two scripts took.
const watchModels = (log) => `
  import { appendFileSync } from "node:fs";
  if (process.argv[1]?.endsWith("job-worker.mjs")) {
    const { InferenceSession } = await import(${JSON.stringify(new URL("../src/core/ort.mjs", import.meta.url).href)});
    const note = (row) => appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, ...row }) + "\\n");
    const create = InferenceSession.create;
    let opened = 0;
    InferenceSession.create = async function (...args) {
      const session = await create.apply(this, args);
      const id = ++opened, run = session.run;
      note({ event: "open", id });
      session.run = async function (...input) {
        const began = performance.now();
        const output = await run.apply(this, input);
        note({ event: "run", id, ms: performance.now() - began });
        return output;
      };
      return session;
    };
  }
`;

// Loaded into the child with --import. The child writes down its own memory just before each
// answer, and when it is asked to stop. An idle child ends soon after it answers, so on a busy
// computer looking it up from here can come too late.
const watchChild = (log) => `
  import { appendFileSync } from "node:fs";
  if (process.argv[1]?.endsWith("job-worker.mjs")) {
    const note = (event) => appendFileSync(${JSON.stringify(log)}, JSON.stringify({ event, pid: process.pid, parent: process.ppid, rss: process.memoryUsage().rss / 1024 }) + "\\n");
    const send = process.send;
    process.send = function (message, ...rest) {
      if (!("progress" in message)) note("answer");
      return send.call(this, message, ...rest);
    };
    process.on("SIGTERM", () => note("stop"));
  }
`;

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
    const log = path.join(dir, "child.jsonl"), watch = path.join(dir, "watch-child.mjs");
    await writeFile(watch, watchChild(log));
    const noted = async (event) => (await readFile(log, "utf8")).trim().split("\n").map(JSON.parse).filter((row) => row.event === event);
    const { call, pid } = await start({ idleMs: 700 }, {}, [`--import=${pathToFileURL(watch).href}`]);
    assert.equal(children(pid).length, 0, "nothing runs before the first job");
    const first = await call({ text: SCRIPT[0] });
    assert.equal(first.error, undefined, `the first job failed: ${first.error}`);
    const [{ pid: worker, parent, rss }] = await noted("answer");
    assert.equal(parent, pid, "the job ran in the server's own child");
    assert.ok(rss > 200 * 1024, `the models are in the child: ${rss} KB`);
    assert.ok(await until(() => !alive(worker)), "the idle child ends");
    assert.deepEqual((await noted("stop")).map((row) => row.pid), [worker], "the child crashed or was killed; the server did not stop it for being idle");
    const revised = await call({ takeId: first.takeId, speed: 1.4 });
    assert.equal(revised.error, undefined, `the revision failed: ${revised.error}`);
    assert.ok(revised.durationSec < first.durationSec);
    assert.notEqual((await noted("answer")).at(-1).pid, worker);
    // The same request is answered from the finished file, without a new job.
    assert.ok(await until(() => children(pid).length === 0));
    const replayed = await call({ text: SCRIPT[0] });
    assert.equal(replayed.takeId, first.takeId);
    assert.equal(replayed.replay, true);
    assert.equal(replayed.generatedGroups, 0);
    assert.equal(children(pid).length, 0);
  });

  it("reuses the loaded speech model for a different script in the same child", async () => {
    const log = path.join(dir, "models.jsonl"), watch = path.join(dir, "watch-models.mjs");
    await writeFile(watch, watchModels(log));
    const seen = async () => (await readFile(log, "utf8")).trim().split("\n").map(JSON.parse);
    const { call, pid } = await start({ idleMs: 60_000 }, {}, [`--import=${pathToFileURL(watch).href}`]);
    const first = await call({ text: SCRIPT[0] });
    const [[worker]] = children(pid);
    const before = await seen();
    const loaded = before.filter(({ event }) => event === "open").at(-1);
    assert.equal(loaded?.pid, worker, "the first script opens the model in the child");
    assert.equal(first.warmSession, false);
    assert.equal(first.replay, false);
    assert.ok(first.generatedGroups > 0);
    assert.ok(first.firstAudioMs <= first.wavMs);
    const second = await call({ text: SCRIPT.slice(1, 3).join(" ") });
    assert.equal(children(pid)[0][0], worker);
    assert.equal(second.warmSession, true);
    assert.equal(second.replay, false);
    assert.equal(second.generatedGroups, 2);
    const work = (await seen()).slice(before.length);
    assert.deepEqual(work.map(({ pid, event, id }) => [pid, event, id]),
      [[worker, "run", loaded.id], [worker, "run", loaded.id]], "two new sentences, no model opened");
    // First audio comes after the first sentence and before the second. Both sides are the
    // same call on the same clock, so a slow computer cannot change the order. Times in the
    // result are whole milliseconds, so allow one for rounding.
    const times = `first audio ${second.firstAudioMs} ms, wav ${second.wavMs} ms, sentences ${work.map(({ ms }) => ms.toFixed(1))} ms`;
    assert.ok(second.firstAudioMs + 1 >= work[0].ms, times);
    assert.ok(second.wavMs - second.firstAudioMs + 1 >= work[1].ms, times);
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
    const { client } = await start({}, { TOOLDRAWER_CACHE_DIR: path.join(dir, "empty-cache"), QA_MODEL_DIR: path.join(dir, "none") }, [flag], server);
    const { structuredContent: { error } } = await client.callTool({ name: "speak", arguments: { text: SCRIPT[0] } });
    assert.match(error.details.cause, /through the proxy/);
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
    assert.equal(rows[0].runtime, "ort-node-1-31-1");
    assert.ok(rows[0].hits + rows[0].attempts >= 3, "model, tokenizer and voice");
    assert.equal(rows[0].process, rows[1].process);
    assert.doesNotMatch(JSON.stringify(rows), /market|report\.wav|gone/);
  });
});
