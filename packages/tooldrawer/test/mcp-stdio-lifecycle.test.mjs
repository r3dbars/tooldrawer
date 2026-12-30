// Feed the SDK real JSON lines. A client SDK would discard cancelled replies
// before we could check what the server actually wrote.
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer, installProcessHandlers } from "../src/mcp-server.mjs";

async function session(t) {
  const stdin = new PassThrough(), stdout = new PassThrough();
  const messages = [], runs = [], timers = new Set();
  stdout.on("data", line => messages.push(JSON.parse(line)));
  // Advance one heartbeat at a time, including while the worker ignores abort.
  t.mock.method(globalThis, "setInterval", fn => { timers.add(fn); return fn; });
  t.mock.method(globalThis, "clearInterval", fn => timers.delete(fn));
  const jobs = {
    stop: t.mock.fn(),
    run(_tool, { inputPath }, { signal, onProgress }) {
      onProgress({ message: "Listening" });
      return new Promise(resolve => runs.push({
        inputPath, signal, finish: () => resolve({ text: inputPath }),
      }));
    },
  };
  const server = createMcpServer({ jobs });
  await server.connect(new StdioServerTransport(stdin, stdout));
  t.after(async () => {
    await server.close();
    for (const run of runs) run.finish();
    stdin.destroy();
    stdout.destroy();
    await setImmediate();
  });
  const send = msg => stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  const call = (id, progressToken, offline = true) => send({
    method: "tools/call", id,
    params: { name: "transcribe", arguments: { inputPath: id + ".wav", offline }, _meta: { progressToken } },
  });
  const cancel = requestId => send({ method: "notifications/cancelled", params: { requestId, reason: "private note" } });
  const tick = async () => {
    for (const fn of timers) fn();
    await setImmediate();
  };
  return { server, stdin, stdout, messages, runs, timers, jobs, call, cancel, tick };
}

test("stdio isolates progress and ignores late results while the next call waits", async t => {
  const { call, cancel, runs, tick, messages } = await session(t);
  call(1, 0);
  call(2, "skip");
  call(3, "keep");
  await setImmediate();
  await tick();
  const progress = () => messages.filter(m => m.method === "notifications/progress")
    .map(({ params: p }) => [p.progressToken, p.progress, p.message]);
  const waiting = "Waiting for the local worker";
  assert.deepEqual(progress(), [[0, 1, "Listening"], ["skip", 1, waiting], ["keep", 1, waiting]]);
  cancel(2);
  cancel(1);
  await setImmediate();
  await tick();
  assert.equal(runs[0].signal.aborted, true);
  assert.equal(runs.length, 1, "the survivor must wait for the worker to finish");
  runs[0].finish();
  await setImmediate();
  assert.deepEqual(runs.map(r => r.inputPath), ["1.wav", "3.wav"]);
  await tick();
  runs[1].finish();
  await setImmediate();
  await tick();
  assert.deepEqual(progress().slice(3), [["keep", 2, waiting], ["keep", 3, "Listening"]]);
  assert.deepEqual(messages.filter(m => "id" in m).map(m => [m.id, m.result.structuredContent.text]), [[3, "3.wav"]]);
});

test("active and queued cancellations release their own progress timers immediately", async t => {
  const { call, cancel, timers } = await session(t);
  call(1, 0);
  call(2, "skip");
  call(3, "keep");
  await setImmediate();
  assert.equal(timers.size, 3);
  cancel(2);
  cancel(1);
  await setImmediate();
  assert.equal(timers.size, 1);
});

test("an earlier abort listener cannot keep active or queued progress timers running", async t => {
  const { server, call, cancel, runs, timers } = await session(t);
  const handlers = server.server._requestHandlers;
  const handle = handlers.get("tools/call");
  handlers.set("tools/call", (request, extra) => {
    extra.signal.addEventListener("abort", event => event.stopImmediatePropagation(), { once: true });
    return handle(request, extra);
  });
  call(1, 0);
  call(2, "queued");
  await setImmediate();
  assert.equal(timers.size, 2);
  cancel(2);
  cancel(1);
  await setImmediate();
  assert.equal(runs[0].signal.aborted, true);
  assert.equal(timers.size, 0, "both timers must stop before the busy worker returns");
});

async function audit(t, receive) {
  const cache = await mkdtemp(join(tmpdir(), "td-stdio-"));
  const saved = { ...process.env };
  t.after(async () => {
    for (const key of ["TOOLDRAWER_CACHE_DIR", "TOOLDRAWER_DIAGNOSTICS", "DO_NOT_TRACK"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    await rm(cache, { recursive: true, force: true });
  });
  process.env.TOOLDRAWER_CACHE_DIR = cache;
  process.env.TOOLDRAWER_DIAGNOSTICS = "audit";
  delete process.env.DO_NOT_TRACK;

  // Node 20 exposes fetch through an accessor that mock.method cannot replace.
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  t.after(() => Object.defineProperty(globalThis, "fetch", fetchDescriptor));
  globalThis.fetch = async (_, { body }) => {
    await receive(JSON.parse(body));
    return new Response(null, { status: 204 });
  };
}

test("a successful worker return after cancellation still reports a cancelled call", async t => {
  const reports = new EventEmitter();
  await audit(t, row => reports.emit("row", row));
  const { call, cancel, runs } = await session(t);
  call(1, 0, false);
  await setImmediate();
  const reported = once(reports, "row", { signal: AbortSignal.timeout(5000) });
  cancel(1);
  await setImmediate();
  assert.equal(runs[0].signal.aborted, true);
  runs[0].finish();
  const [row] = await reported;
  assert.deepEqual([row.ok, row.err_code], [false, "cancelled"]);
  assert.doesNotMatch(JSON.stringify(row), /private note|1\.wav/);
});

test("stdin EOF stops a busy worker once and prevents queued work from starting", async t => {
  const { server, stdin, stdout, call, runs, jobs, messages, tick } = await session(t);
  const proc = Object.assign(new EventEmitter(), { stdout, exit: t.mock.fn() });
  installProcessHandlers(server, { proc, stdin });
  call(1, 0);
  call(2, "queued");
  await setImmediate();
  stdin.end();
  await setImmediate();
  assert.equal(runs[0].signal.aborted, true);
  assert.equal(jobs.stop.mock.callCount(), 1);
  assert.deepEqual(proc.exit.mock.calls.map(c => c.arguments), [[0]]);
  runs[0].finish();
  await setImmediate();
  await tick();
  assert.equal(runs.length, 1);
  assert.deepEqual(messages, []);
});

for (const stop of ["EOF", "SIGTERM", "SIGINT"]) {
  test(stop + " drains reports in flight and cancelled active and queued calls", async t => {
    const rows = [], events = new EventEmitter();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    t.after(() => release());
    await audit(t, async row => {
      rows.push(row);
      events.emit("row");
      await gate;
    });
    const { server, stdin, stdout, call, runs, jobs } = await session(t);
    const proc = Object.assign(new EventEmitter(), { stdout, exit: t.mock.fn() });
    installProcessHandlers(server, { proc, stdin });
    call(1, 0, false);
    await setImmediate();
    const next = () => once(events, "row", { signal: AbortSignal.timeout(3000) });
    const first = next();
    runs[0].finish();
    await first;
    call(2, 1, false);
    call(3, 2, false);
    await setImmediate();
    if (stop === "EOF") stdin.end();
    else proc.emit(stop);
    await setImmediate();
    assert.equal(jobs.stop.mock.callCount(), 1);
    assert.equal(runs[1].signal.aborted, true);
    runs[1].finish();
    while (rows.length < 3) await next();
    assert.equal(proc.exit.mock.callCount(), 0);
    assert.deepEqual(rows.map(r => [r.ok, r.err_code]), [[true, undefined], [false, "cancelled"], [false, "cancelled"]]);
    release();
    await setImmediate();
    assert.deepEqual(proc.exit.mock.calls.map(c => c.arguments), [[0]]);
  });
}

test("a stalled report cannot extend shutdown beyond the shared two-second deadline", async t => {
  const { server, stdin, stdout, call, runs } = await session(t);
  const events = new EventEmitter();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await audit(t, () => { events.emit("sending"); return gate; });
  const proc = Object.assign(new EventEmitter(), { stdout, exit: t.mock.fn() });
  const shutdown = installProcessHandlers(server, { proc, stdin });
  call(1, 0, false);
  await setImmediate();
  const sending = once(events, "sending", { signal: AbortSignal.timeout(3000) });
  runs[0].finish();
  await sending;
  let expire;
  t.mock.method(globalThis, "setTimeout", (fn, ms) => {
    assert.equal(ms, 2000);
    expire = fn;
  });
  const done = shutdown(0);
  await setImmediate();
  assert.equal(proc.exit.mock.callCount(), 0);
  expire();
  await done;
  release();
  await setImmediate();
  assert.deepEqual(proc.exit.mock.calls.map(c => c.arguments), [[0]]);
});

for (const id of [0, ""]) {
  test(`stdio cancels request ${JSON.stringify(id)} without stopping the next call`, async t => {
    const { call, cancel, runs, timers, messages } = await session(t);
    call(id, "cancel");
    call("0", "keep");
    await setImmediate();
    cancel(id);
    await setImmediate();
    assert.equal(runs[0].signal.aborted, true);
    assert.equal(timers.size, 1);
    runs[0].finish();
    await setImmediate();
    assert.equal(runs[1].signal.aborted, false);
    runs[1].finish();
    await setImmediate();
    assert.deepEqual(messages.filter(m => "id" in m).map(m => m.id), ["0"]);
    assert.equal(timers.size, 0);
  });
}
