// A large download that stopped goes on from the blocks it already checked.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { downloadVerifiedAsset, fetchOriginAsset, forgetHosts } from "../src/tools/origin-assets.js";
import { tidyBlocks } from "../src/tools/kept-parts.js";

const BLOCK = 4 * 1024 * 1024;
const url = "https://example.test/v1/big.bin", bucket = "td-test";
const keep = { bucket, url };
const data = new Uint8Array(BLOCK * 3 + 99).map((_, i) => (i * 7 + (i >> 16)) & 255);
const hash = (bytes, as) => createHash("sha256").update(bytes).digest(as);
const pin = {
  bytes: data.length, sha256: hash(data, "hex"),
  parts: [0, 1, 2, 3].map(i => hash(data.subarray(i * BLOCK, (i + 1) * BLOCK), "base64")),
};
const block = i => url + "?td-block=" + i;
const allow = { allowDownload: true, checkOffline: false, retryBusy: false, keep };

// A disk with buckets, and a server that breaks off after `end` bytes.
function setup(t, { quota = 1e12, put } = {}) {
  const buckets = new Map(), asked = [];
  const open = async name => {
    if (!buckets.has(name)) buckets.set(name, new Map());
    const files = buckets.get(name);
    return {
      match: async key => files.has(key) ? new Response(files.get(key)) : undefined,
      put: async (key, response) => {
        await put?.(key);
        files.set(key, new Uint8Array(await response.arrayBuffer()));
      },
      delete: async key => files.delete(key),
      keys: async () => [...files.keys()].map(key => ({ url: key })),
    };
  };
  const server = { end: data.length, status: 0, ranges: true, body: data };
  const old = {};
  for (const [name, value] of Object.entries({
    caches: { open, has: async name => buckets.has(name) },
    navigator: { onLine: true, storage: { estimate: async () => ({ quota, usage: 0 }) } },
  })) {
    old[name] = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  t.after(() => {
    for (const name in old) old[name] ? Object.defineProperty(globalThis, name, old[name]) : delete globalThis[name];
  });
  t.mock.method(globalThis, "fetch", async (_url, { headers } = {}) => {
    const from = server.ranges ? Number(/\d+/.exec(headers?.Range ?? "0")[0]) : 0;
    asked.push(headers?.Range ?? "all");
    // 404 ends a try at once, without the waits of a lost connection.
    if (server.status) return new Response("", { status: server.status });
    const { end, body } = server;
    let at = from;
    return new Response(new ReadableStream({
      pull(c) {
        if (at >= end) {
          if (end === data.length) return c.close();
          server.status = 404;
          return c.error(new TypeError("lost"));
        }
        c.enqueue(body.subarray(at, at = Math.min(at + 1e6, end)));
      },
    }, { highWaterMark: 0 }), { status: from ? 206 : 200, headers: from ? { "content-range": `bytes ${from}-${data.length - 1}/${data.length}` } : {} });
  });
  return { files: () => [...buckets.get(bucket)?.keys() ?? []].sort(), buckets, asked, server, open };
}

async function until(check) {
  for (let i = 0; i < 400 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(check(), "in time");
}
const start = (signal, report, options = {}) => downloadVerifiedAsset(url, pin, signal, report, { ...allow, ...options });

// Breaks off a little after two blocks, then puts the server back.
async function lose(world) {
  world.server.end = BLOCK * 2 + 5000;
  await assert.rejects(start());
  await until(() => world.files().length === 2);
  assert.deepEqual(world.files(), [block(0), block(1)], "nothing sits at the file's own address");
  Object.assign(world.server, { end: data.length, status: 0 });
  world.asked.length = 0;
}

test("Retry after a lost connection asks only for the rest and leaves no blocks", async t => {
  const world = setup(t);
  await lose(world);
  const seen = [];
  assert.equal(hash(await start(null, f => seen.push(f)), "hex"), pin.sha256);
  assert.deepEqual(world.asked, [`bytes=${BLOCK * 2}-`]);
  assert.equal(seen[0], BLOCK * 2 / data.length, "progress starts where it stopped");
  assert.deepEqual(world.files(), []);
});

test("starting again after Cancel goes on too", async t => {
  const world = setup(t), controller = new AbortController();
  await assert.rejects(start(controller.signal, f => { if (f > 0.8) controller.abort(Error("cancelled")); }), /cancelled/);
  await until(() => world.files().length === 2);
  world.asked.length = 0;
  assert.equal(hash(await start(), "hex"), pin.sha256);
  assert.deepEqual(world.asked, [`bytes=${BLOCK * 2}-`]);
});

test("a damaged or short block is deleted and downloaded again", async t => {
  for (const bad of [new Uint8Array(BLOCK), new Uint8Array(9)]) {
    const world = setup(t);
    await lose(world);
    world.buckets.get(bucket).set(block(1), bad);
    assert.equal(hash(await start(), "hex"), pin.sha256);
    assert.deepEqual(world.asked, [`bytes=${BLOCK}-`]);
    assert.deepEqual(world.files(), []);
  }
});

test("a server that ignores the range or refuses it still delivers the file", async t => {
  const world = setup(t);
  await lose(world);
  world.server.ranges = false;
  assert.equal(hash(await start(), "hex"), pin.sha256);

  await lose(world);
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (at, init) => init.headers ? Promise.resolve(new Response("", { status: 416 })) : real(at, init));
  assert.equal(hash(await start(), "hex"), pin.sha256);
  assert.deepEqual(world.files(), []);
});

test("blocks the rest never fits do not fail the file for good", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tick = setInterval(() => t.mock.timers.tick(1000), 1);
  t.after(() => clearInterval(tick));
  const world = setup(t);
  const cache = await world.open(bucket);
  for (const i of [0, 1]) await cache.put(block(i), new Response(data.slice(i * BLOCK, (i + 1) * BLOCK)));
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (at, init) => {
    world.server.body = init.headers ? new Uint8Array(data.length) : data;
    return real(at, init);
  });
  assert.equal(hash(await start(), "hex"), pin.sha256);
  assert.deepEqual(world.asked, [`bytes=${BLOCK * 2}-`, `bytes=${BLOCK * 2}-`, "all"]);
});

// Two hosts hold the same file. `refuse(host, range)` gives a status to fail with.
function twoHosts(t, refuse) {
  const asked = [], real = globalThis.fetch;
  forgetHosts();
  t.after(forgetHosts);
  t.mock.method(globalThis, "fetch", (at, init) => {
    const host = new URL(at).host, range = init.headers?.Range ?? "all";
    asked.push([host, range]);
    const status = refuse(host, range);
    return status ? Promise.resolve(new Response("", { status })) : real(at, init);
  });
  const targets = ["ours", "publisher"].map(name => ({ kind: "origin", url: `https://${name}.test/big.bin`, gzip: false }));
  return { asked, fetchBoth: () => downloadVerifiedAsset(targets, pin, undefined, undefined, allow) };
}
const rest = `bytes=${BLOCK * 2}-`;

test("a download that stopped on one host goes on from the other", async t => {
  const world = setup(t);
  const { asked, fetchBoth } = twoHosts(t, host => host === "ours.test" && asked.length > 1 ? 404 : 0);
  world.server.end = BLOCK * 2 + 5000;
  await assert.rejects(fetchBoth());
  await until(() => world.files().length === 2);
  assert.deepEqual(asked.splice(1), [["publisher.test", rest], ["ours.test", rest]], "the first try already took turns");

  Object.assign(world.server, { end: data.length, status: 0 });
  assert.equal(hash(await fetchBoth(), "hex"), pin.sha256);
  assert.deepEqual(asked.slice(1), [["ours.test", rest], ["publisher.test", rest]], "only the rest, from the host that has it");
  assert.deepEqual(world.files(), []);
});

test("one host that cannot continue leaves the blocks for the other, and only then is the file begun again", async t => {
  const world = setup(t);
  await lose(world);
  let refusing = ["ours.test"];
  const { asked, fetchBoth } = twoHosts(t, (host, range) => refusing.includes(host) && range !== "all" ? 416 : 0);
  assert.equal(hash(await fetchBoth(), "hex"), pin.sha256);
  assert.deepEqual(asked.splice(0), [["ours.test", rest], ["publisher.test", rest]]);

  await lose(world);
  asked.length = 0;
  refusing = ["ours.test", "publisher.test"];
  assert.equal(hash(await fetchBoth(), "hex"), pin.sha256);
  assert.deepEqual(asked, [["ours.test", rest], ["publisher.test", rest], ["ours.test", "all"]]);
  assert.deepEqual(world.files(), []);
});

test("every block saved but not the whole file needs no connection", async t => {
  const world = setup(t), cache = await world.open(bucket);
  for (let i = 0; i < 4; i++) await cache.put(block(i), new Response(data.slice(i * BLOCK, (i + 1) * BLOCK)));
  assert.equal(hash(await start(), "hex"), pin.sha256);
  assert.deepEqual([world.asked, world.files()], [[], []]);
});

test("without room, storage or permission the download is as before", async t => {
  await t.test("little room", async t => {
    const world = setup(t, { quota: data.length * 2 });
    assert.equal(hash(await start(), "hex"), pin.sha256);
    assert.deepEqual(world.files(), []);
  });
  await t.test("the disk fills up", async t => {
    const puts = [];
    const world = setup(t, { put: key => { if (puts.push(key) > 1) throw new DOMException("full", "QuotaExceededError"); } });
    world.server.end = BLOCK * 3 + 9;
    await assert.rejects(start());
    await until(() => !world.files().length && puts.length === 2);
    assert.equal(puts.length, 2, "it does not try again");
  });
  await t.test("blocked", async t => {
    setup(t);
    globalThis.caches.open = async () => { throw new DOMException("no", "SecurityError"); };
    assert.equal(hash(await start(), "hex"), pin.sha256);
  });
  await t.test("not allowed to download", async t => {
    const world = setup(t);
    await lose(world);
    await assert.rejects(start(null, null, { allowDownload: false }), { code: "cancelled" });
    assert.equal(world.files().length, 2);
  });
});

test("two tabs with the same file both finish and leave nothing", async t => {
  const world = setup(t);
  await lose(world);
  const both = await Promise.all([start(), start()]);
  for (const bytes of both) assert.equal(hash(bytes, "hex"), pin.sha256);
  assert.deepEqual(world.files(), []);
});

test("a tab stops keeping blocks once another has finished or cleared them", async t => {
  let gate;
  const world = setup(t, { put: key => key === block(1) ? new Promise(resolve => { gate = resolve; }) : undefined });
  world.server.end = BLOCK * 3 + 9;
  const lost = assert.rejects(start());
  await until(() => gate);
  world.buckets.get(bucket).clear();
  gate();
  await lost;
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(world.files(), []);
});

test("fetchOriginAsset saves the whole file and no blocks", async t => {
  const world = setup(t);
  const origins = { demo: { base: "https://example.test/v1/", files: { "big.bin": pin } } };
  world.server.end = BLOCK * 2 + 5000;
  await assert.rejects(fetchOriginAsset(origins, "demo", "big.bin", bucket, { allowDownload: true }));
  await until(() => world.files().length === 2);
  Object.assign(world.server, { end: data.length, status: 0 });
  assert.equal(hash(await fetchOriginAsset(origins, "demo", "big.bin", bucket, { allowDownload: true }), "hex"), pin.sha256);
  assert.deepEqual(world.files(), [url]);
});

test("blocks of an old version or a finished file are cleared, others stay", async t => {
  const world = setup(t), cache = await world.open("td-tidy");
  const [done, half, old] = ["done", "half", "old"].map(name => "https://example.test/" + name);
  for (const key of [done, done + "?td-block=0", half + "?td-block=0", old + "?td-block=0", old]) await cache.put(key, new Response("x"));
  await tidyBlocks("td-tidy", [done, half]);
  assert.deepEqual([...world.buckets.get("td-tidy").keys()], [done, half + "?td-block=0", old]);
});
