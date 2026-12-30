// The pinned model modules: the manifest that delivery checks downloads
// against, and the Kokoro voice bank every voice surface shares.
import test from "node:test";
import assert from "node:assert/strict";
import { models } from "../src/tools/model-manifest.js";
import { KOKORO_VOICES } from "../src/tools/kokoro-voices.js";
import worker from "../src/worker/index.js";
import { VOICES as CLI_VOICES, DEFAULT_VOICE as CLI_DEFAULT } from "../packages/tooldrawer/src/tools/voices.mjs";
import { BLOCK, checkManifest } from "../scripts/add-model.mjs";
import { readJson } from "./helpers.mjs";

test("model-manifest re-exports the pinned model-files.json unchanged", () => {
  assert.deepEqual(models, readJson("src/tools/model-files.json"));
  assert.ok(Object.keys(models).length > 0);
});

test("every pinned model file passes the add-model checks", () => {
  assert.deepEqual(checkManifest(models), []);
  for (const [key, model] of Object.entries(models)) {
    assert.ok(model.revision || model.npm, `${key}: delivery.js fetches by revision or npm version, not from a base URL`);
    for (const [name, file] of Object.entries(model.files)) {
      assert.equal(file.parts.length, Math.ceil(file.bytes / BLOCK), `${key} ${name}`);
    }
  }
});

test("every pinned model file name is a plain relative path", () => {
  for (const [key, model] of Object.entries(models)) {
    for (const name of Object.keys(model.files)) {
      assert.match(name, /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[\w./-]+$/, `${key} ${name}`);
    }
  }
});

test("each Kokoro voice is pinned in the model manifest", () => {
  const files = models["Kokoro-82M-v1.0-ONNX"].files;
  for (const v of KOKORO_VOICES) assert.ok(files["voices/" + v.id + ".bin"], v.id + " has no pinned voice file");
  const pinned = Object.keys(files).filter((f) => f.startsWith("voices/")).map((f) => f.slice(7, -4)).sort();
  assert.deepEqual(pinned, KOKORO_VOICES.map((v) => v.id).sort(), "a pinned voice file is not offered");
});

test("Kokoro voices have unique ids, names and seeds, with a region from the id", () => {
  assert.equal(KOKORO_VOICES[0].id, "af_heart", "the first voice is the default");
  for (const key of ["id", "name", "seed"]) {
    assert.equal(new Set(KOKORO_VOICES.map((v) => v[key])).size, KOKORO_VOICES.length, key + " repeats");
  }
  for (const v of KOKORO_VOICES) {
    assert.match(v.id, /^[ab][fm]_[a-z]+$/);
    assert.equal(v.reg, v.id[0] === "a" ? "US" : "UK", v.id);
    assert.equal(v.name.toLowerCase(), v.id.slice(3), v.id);
    assert.ok(v.tone, v.id + " has no tone");
    for (const k of ["base", "varr", "rough", "fall", "syl"]) assert.ok(v[k] >= 0 && v[k] <= 1, `${v.id} ${k}`);
    assert.ok(v.rate > 0.5 && v.rate < 1.5, v.id + " rate");
    assert.ok(v.hz > 20 && v.hz < 2000, v.id + " hz");
    assert.ok(Number.isInteger(v.seed), v.id + " seed");
  }
});

test("the Worker and the CLI offer the same Kokoro voices, with the same default", async () => {
  const ids = KOKORO_VOICES.map((v) => v.id);
  const reply = async (method, params) => (await worker.fetch(new Request("https://tooldrawer.app/mcp", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }), {}, {})).json();
  const rpc = async (method, params) => (await reply(method, params)).result;
  const readAloud = (await rpc("tools/list")).tools.find((tool) => tool.name === "read_aloud");
  assert.deepEqual(readAloud.inputSchema.properties.voice.enum, ids);
  assert.ok(readAloud.description.includes(`in ${ids.length} English voices`));
  assert.ok(readAloud.inputSchema.properties.voice.description.includes(`Default ${ids[0]}.`));
  const speak = (voice) => rpc("tools/call", { name: "read_aloud", arguments: { text: "Hello", ...(voice === undefined ? {} : { voice }) } });
  // A call that names no voice reports none, so an open card keeps the one picked there. Its link still gets the default.
  const unnamed = (await speak()).structuredContent;
  assert.equal("voice" in unnamed, false);
  assert.equal(unnamed.webUrl, (await speak(ids[0])).structuredContent.webUrl);
  assert.notEqual(unnamed.webUrl, (await speak(ids[1])).structuredContent.webUrl);
  assert.equal((await speak(ids[1])).structuredContent.voice, ids[1]);
  assert.match((await reply("tools/call", { name: "read_aloud", arguments: { text: "Hello", voice: "nobody" } })).error.message, new RegExp(`Omit it for ${ids[0]}\\.`));
  assert.deepEqual(CLI_VOICES.map((v) => v.id), ids);
  assert.equal(CLI_DEFAULT, ids[0]);
  for (const v of CLI_VOICES) {
    assert.equal(v.name, KOKORO_VOICES.find((k) => k.id === v.id).name, v.id);
  }
});
