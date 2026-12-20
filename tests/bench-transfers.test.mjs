import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { checkTransferBudget, trackTransfers } from "../scripts/bench/transfers.mjs";

function setup() {
  const events = new EventEmitter();
  const tracker = trackTransfers(events);
  function begin(bytes, protocol = "https") {
    const req = {
      url: () => protocol + "://example.org/model.bin",
      sizes: async () => ({ responseBodySize: await bytes }),
    };
    events.emit("request", req);
    return req;
  }
  return { events, tracker, begin };
}

test("cold bytes include every finished attempt and exclude local and warm requests", async () => {
  const { events, tracker, begin } = setup();
  events.emit("requestfinished", begin(123, "http"));
  events.emit("requestfinished", begin(0));
  events.emit("requestfinished", begin(210));
  const last = begin(320);
  const result = await tracker.read(false, async () => {
    events.emit("requestfinished", begin(500));
    events.emit("requestfinished", last);
  });
  assert.deepEqual(result, { requests: 3, coldBytes: 530 });
  assert.deepEqual(events.eventNames(), []);
});

test("a completion after the grace period cannot disappear while sizes resolve", async () => {
  const { events, tracker, begin } = setup();
  let resolve;
  events.emit("requestfinished", begin(new Promise(done => { resolve = done; })));
  const late = begin(178648008);
  let ticks = 0;
  const result = tracker.read(false, async () => { ticks++; });
  await new Promise(done => setImmediate(done));
  assert.equal(ticks, 20);
  events.emit("requestfinished", late);
  resolve(100);
  assert.deepEqual(await result, { requests: 2, coldBytes: null,
    transferGaps: { failed: 0, pending: 1, unavailable: 0, measuredBytes: 100 } });
});

test("a successful original fallback does not erase failed or unmeasured transfers", async () => {
  const { events, tracker, begin } = setup();
  events.emit("requestfailed", begin(0));
  const broken = begin(0);
  broken.sizes = () => { throw Error("unavailable"); };
  events.emit("requestfinished", broken);
  events.emit("requestfinished", begin(-1));
  events.emit("requestfinished", begin(178648008));
  const result = await tracker.read(false);
  assert.throws(() => checkTransferBudget(result), /over 120 MB/);
  assert.deepEqual(result, { requests: 4, coldBytes: null,
    transferGaps: { failed: 1, pending: 0, unavailable: 2, measuredBytes: 178648008 } });
});

test("only offline jobs can report zero bytes without requests", async () => {
  assert.deepEqual(await setup().tracker.read(true), { requests: 0, coldBytes: 0 });
  assert.equal((await setup().tracker.read(false)).coldBytes, null);
});

test("the existing transfer ceiling includes the boundary", () => {
  assert.doesNotThrow(() => checkTransferBudget({ coldBytes: 120_000_000 }));
  assert.throws(() => checkTransferBudget({ coldBytes: 120_000_001 }), /over 120 MB/);
});
