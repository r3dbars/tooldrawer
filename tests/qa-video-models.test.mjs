// The local copies of Edit Video's models that QA_MODEL_CACHE=1 browser runs use. No network here.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VIDEO_PINS, cacheVideoModels } from "../scripts/qa/video-models.mjs";
import { routeModels } from "../scripts/bench/mcp-perf-serve.mjs";
import { VIDEO_ASSETS } from "../src/tools/edit-video/assets.js";
import { REFRAME_ASSETS } from "../src/tools/reframe-video/assets.js";
import { CLARITY_URL } from "../src/tools/edit-video/clarity.js";

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), "qa-video-models-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const pinned = (name, text) => ({ name, url: "https://example.com/" + name, bytes: text.length, sha256: createHash("sha256").update(text).digest("hex") });
const quiet = { log() {} };

test("the cache knows every download for the video tools, with one entry per address", () => {
  const asked = [...VIDEO_ASSETS, ...REFRAME_ASSETS].map(a => a.url).concat(CLARITY_URL);
  assert.equal(VIDEO_PINS.length, new Set(asked).size);
  assert.deepEqual([...new Set(VIDEO_PINS.map(p => p.url))].sort(), [...new Set(asked)].sort());
  for (const { sha256, bytes } of VIDEO_PINS) {
    assert.match(sha256, /^[0-9a-f]{64}$/);
    assert.ok(bytes > 0);
  }
});

async function router(dir) {
  const routes = [];
  await routeModels({ route: async (pattern, handler) => { routes.push({ pattern, handler }); } }, "http://127.0.0.1:1234", dir);
  return (url, method = "GET") => {
    const hit = routes.find(r => r.pattern.test(url));
    return hit ? hit.handler({ request: () => ({ url: () => url, method: () => method }), fulfill: answer => answer, fallback: () => "network" }) : "unmatched";
  };
}

test("only a cached file at its exact pinned address is served from disk", async t => {
  const dir = await folder(t), [first, second] = VIDEO_PINS;
  await writeFile(join(dir, first.sha256 + ".bin"), "x");
  const ask = await router(dir);
  assert.deepEqual(ask(first.url), { status: 302, headers: { "access-control-allow-origin": "*", location: `http://127.0.0.1:1234/${first.sha256}.bin` } });
  assert.equal(ask(first.url, "HEAD"), "network");
  assert.equal(ask(second.url), "network", "not cached");
  for (const url of [first.url + "?download=true", first.url + ".bak", first.url.replace(/resolve\/[0-9a-f]+/, "resolve/main"), first.url.replace("huggingface.co", "huggingface-co.example")])
    assert.equal(ask(url), "unmatched", url);
});

test("every pinned address reaches its own file", async t => {
  const dir = await folder(t);
  for (const { sha256 } of VIDEO_PINS) await writeFile(join(dir, sha256 + ".bin"), "x");
  const ask = await router(dir);
  for (const { url, sha256 } of VIDEO_PINS) assert.equal(ask(url).headers.location, `http://127.0.0.1:1234/${sha256}.bin`);
});

test("files are kept only when they match their pins, from a folder or a download", async t => {
  const dir = await folder(t), from = await folder(t);
  const pins = [pinned("kept", "already here"), pinned("local", "in a folder"), pinned("stale", "right bytes"), pinned("damaged", "good file")];
  const at = pin => join(dir, pin.sha256 + ".bin");
  await writeFile(at(pins[0]), "already here");
  await writeFile(at(pins[3]), "bad  file");
  await mkdir(join(from, "deep"));
  await writeFile(join(from, "deep/other-name"), "in a folder");
  await writeFile(join(from, "stale"), "wrong bytes"); // Same size, other contents.
  const texts = { stale: "right bytes", damaged: "good file" }, fetched = [];
  const fetchTo = async (url, path) => { const name = url.split("/").pop(); fetched.push(name); await writeFile(path, texts[name]); };
  assert.deepEqual(await cacheVideoModels({ from: [from], dir, pins, fetchTo, ...quiet }), { kept: 1, copied: 1, downloaded: 2 });
  assert.deepEqual(fetched, ["stale", "damaged"]);
  for (const pin of pins) assert.equal(createHash("sha256").update(await readFile(at(pin))).digest("hex"), pin.sha256);
  assert.deepEqual(await cacheVideoModels({ dir, pins, fetchTo, ...quiet }), { kept: 4, copied: 0, downloaded: 0 });
  assert.equal(fetched.length, 2);
});

test("a wrong or failed download stops with the file's name and leaves nothing behind", async t => {
  const dir = await folder(t), pins = [pinned("weights", "right bytes")];
  await assert.rejects(cacheVideoModels({ dir, pins, fetchTo: (_, path) => writeFile(path, "wrong bytes"), ...quiet }), /weights: the file does not match its pin/);
  await assert.rejects(cacheVideoModels({ dir, pins, fetchTo: async (_, path) => { await writeFile(path, "ri"); throw Error("HTTP 503"); }, ...quiet }), /weights: HTTP 503/);
  assert.deepEqual(await readdir(dir), []);
});
