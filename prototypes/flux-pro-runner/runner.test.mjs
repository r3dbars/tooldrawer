import test from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { setTimeout as delay } from "node:timers/promises";
import { imageWorker } from "./runner.mjs";
import { fixturePNG } from "./fixture.mjs";

const input = {
  action: "generate", prompt: "A paper boat on a blue lake", width: 512, height: 512,
  delivery: "direct", allowDownload: true, retain: true, consent: true,
};

function simulate(options = {}) {
  const messages = [];
  const requests = [];
  const worker = imageWorker({
    route: "pro-simulation",
    local: () => assert.fail("unexpected local fallback"),
    requestConsent: request => requests.push(request),
    ...options,
  });
  const done = Promise.withResolvers();
  worker.onmessage = ({ data }) => {
    messages.push(data);
    if (!data.status) done.resolve(data);
  };
  return { worker, messages, requests, result: done.promise };
}

test("default stays local even on failure and unknown routes fail closed", () => {
  const options = {
    local() { throw Error("device_unavailable"); },
    requestConsent() { assert.fail(); },
  };
  assert.throws(() => imageWorker(options), /device_unavailable/);
  assert.throws(() => imageWorker({ ...options, route: "auto" }), /unknown_route/);
  const local = { postMessage() {} };
  assert.equal(imageWorker({ local: () => local }), local);
});

test("one decision covers only the reviewed job and PNG is readable", async () => {
  const { worker, messages, requests, result } = simulate();
  const job = { ...input, reference: new File([fixturePNG(512, 512)], "private.png", { type: "image/png" }) };
  worker.postMessage(job);
  job.width = 1024;
  await delay(5);
  assert.deepEqual(messages, []);
  assert.equal(worker.dispatched, false);
  const { notice, decide, signal } = requests[0];
  assert.match(notice, /reference image.*server.*discard/);
  assert.doesNotMatch(JSON.stringify(requests), /paper boat|private.png/);
  decide(true);
  assert.equal(worker.dispatched, true);
  decide(true);
  const { blob, origin, width, height } = await result;
  assert.equal(origin, "pro-simulation");
  assert.deepEqual([width, height], [512, 512]);
  assert.equal(blob.type, "image/png");
  const png = Buffer.from(await blob.arrayBuffer());
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [512, 512]);
  const pixels = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
  assert.equal(pixels.length, 512 * (1 + 512 * 3));
  assert.deepEqual([...pixels.subarray(0, 4)], [0, 240, 120, 48]);
  assert.equal(messages.length, 2);
  assert.equal(worker.active, false);
  assert.equal(signal.aborted, true);
  assert.throws(() => worker.postMessage(input), /worker_used/);
  const retry = simulate();
  retry.worker.postMessage(input);
  decide(true);
  assert.equal(retry.requests.length, 1);
  assert.doesNotMatch(retry.requests[0].notice, /reference/);
  retry.requests[0].decide("yes");
  assert.equal((await retry.result).code, "declined");
  assert.equal(retry.worker.active, false);
  assert.equal(retry.worker.dispatched, false);
});

for (const stage of ["waiting", "running"]) {
  test("terminate while " + stage + " drops input and suppresses late responses", async () => {
    const { worker, messages, requests } = simulate();
    worker.postMessage(input);
    const { signal, decide } = requests[0];
    if (stage === "running") decide(true);
    worker.terminate();
    worker.terminate();
    decide(true);
    await delay(5);
    assert.equal(signal.aborted, true);
    assert.equal(worker.dispatched, stage === "running");
    assert.equal(worker.active, false);
    assert.deepEqual(messages.map(m => !!m.status), stage === "running" ? [true] : []);
  });
}

test("missing or throwing consent handler cannot dispatch or expose raw errors", async () => {
  for (const requestConsent of [undefined, () => { throw Error(input.prompt); }, async () => { throw Error(input.prompt); }]) {
    const { worker, result } = simulate({ requestConsent });
    worker.postMessage(input);
    assert.deepEqual(await result, { code: "declined", error: "Nothing was sent." });
    assert.equal(worker.active, false);
  }
});

test("simulated failure releases input without fallback", async () => {
  const { worker, requests, result } = simulate({ simulateFailure: true });
  worker.postMessage(input);
  requests[0].decide(true);
  assert.equal((await result).code, "pro_failed");
  assert.equal(worker.active, false);
});

test("reject invalid jobs and local maintenance before consent", async () => {
  for (const patch of [{ action: "inspect" }, { action: "remove" }, { prompt: " " },
    { width: 0 }, { reference: "private.png" }]) {
    const { worker, requests, result } = simulate();
    worker.postMessage({ ...input, ...patch });
    assert.equal((await result).code, "invalid_input");
    assert.equal(requests.length, 0);
    assert.equal(worker.active, false);
  }
});
