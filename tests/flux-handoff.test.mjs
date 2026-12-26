import test from "node:test";
import assert from "node:assert/strict";
import { encodePng, parsePng } from "../scripts/fixtures/encoders.mjs";
import { createVoiceHarness, flush } from "./voice-harness.mjs";
import { diagnosticLog } from "../src/ui/metrics.js";
import { setHostSave } from "../src/tools/controls.js";

function image(size) {
  const pixels = Buffer.alloc(size * size * 4, Buffer.from([25, 70, 140, 255]));
  return { size, blob: new Blob([encodePng(size, size, pixels)], { type: "image/png" }) };
}

test("the site hands the last finished PNG to Image Upscaler only on request", async t => {
  // Use the shell's real openLocal and the upscaler's file and PNG checks.
  // Decode in Node, then simulate a canvas failure before model inference.
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(""));
  let shell;
  t.after(() => {
    for (const tool of shell?.mountedTools.values() ?? []) tool.dispose();
    delete globalThis.__SITE_BUILD__;
    delete globalThis.__FLUX_DEV__;
    delete globalThis.createImageBitmap;
  });
  createVoiceHarness(t);
  await flush();
  fetch.mock.resetCalls(); // Ignore the voice harness's own example preload.
  globalThis.__SITE_BUILD__ = true;
  globalThis.__FLUX_DEV__ = true;
  const ids = new Map();
  const create = document.createElement;
  document.createElement = tag => {
    const node = create(tag);
    node.style.removeProperty = () => {};
    if (tag === "canvas") node.getContext = () => ({
      drawImage() { throw new Error("Simulated canvas failure"); },
    });
    return node;
  };
  document.getElementById = id => {
    if (id === "toolSwitch") return null;
    if (!ids.has(id)) ids.set(id, document.createElement("div"));
    return ids.get(id);
  };
  const decoded = [];
  globalThis.createImageBitmap = async file => {
    decoded.push(file);
    return parsePng(Buffer.from(await file.bytes()));
  };
  let worker;
  globalThis.Worker = class {
    postMessage({ action }) { worker = this; this.action = action; }
    terminate() {}
    reply(data) { this.onmessage({ data: { ready: true, stored: true, ...data } }); }
  };
  const { loadTool } = await import("../src/tools/registry-mounts-lazy.js");
  const { state, setActiveTab } = await import("../src/ui/app.js");
  shell = state;
  state.standalone = true;
  await loadTool("generate-image");
  setActiveTab("generate-image");
  await t.waitFor(() => assert.equal(worker?.action, "inspect"));
  worker.reply({});
  const panel = document.getElementById("tool-panels").querySelector("main");
  const button = label => panel.querySelectorAll("button").find(b => b.textContent === label);
  const upscale = button("Upscale PNG"), save = button("Save PNG");
  assert.ok(upscale.hidden);
  upscale.click(); // A hidden action must be inert even when invoked directly.
  panel.querySelector("textarea").value = "A blue sailboat";
  button("Generate image").click();
  assert.equal(worker.action, "generate");
  const original = image(512);
  worker.reply(original);
  assert.equal(upscale.hidden, false);
  assert.equal(state.activeTab, "generate-image");
  assert.equal(decoded.length, 0);

  button("Generate image").click();
  assert.ok(upscale.disabled);
  upscale.click();
  assert.equal(state.activeTab, "generate-image");
  worker.reply({ error: "Generation interrupted" });
  assert.equal(upscale.disabled, false);
  upscale.click();
  assert.equal(state.activeTab, "upscale", panel.textContent);
  const target = document.getElementById("tool-panels").querySelectorAll("main").at(-1);
  const waitForFailure = count => t.waitFor(() => {
    assert.equal(decoded.length, count);
    assert.match(target.textContent, /Simulated canvas failure/);
  });
  await waitForFailure(1);
  const retry = target.querySelectorAll("button").find(b => b.textContent === "Retry");
  assert.equal(retry.hidden, false);
  retry.click();
  await waitForFailure(2);
  const [file] = decoded;
  assert.equal(decoded[1], file);
  assert.ok(file instanceof File);
  assert.equal(file.name, "tooldrawer-image.png");
  assert.equal(file.type, "image/png");
  assert.deepEqual(await file.bytes(), await original.blob.bytes());
  assert.equal(parsePng(Buffer.from(await file.bytes())).width, 512);

  setActiveTab("generate-image");
  const saved = [];
  setHostSave(async (blob, name) => { saved.push({ blob, name }); return saved.length > 1; });
  assert.equal(await save.onclick(), false);
  assert.equal(await save.onclick(), true);
  for (const { blob, name } of saved) {
    assert.equal(blob, original.blob);
    assert.equal(name, file.name);
  }
  button("Check model").click();
  worker.reply({});
  button("Generate image").click();
  const large = image(1024);
  worker.reply(large);
  assert.ok(upscale.hidden);
  assert.equal(save.hidden, false);
  await save.onclick();
  assert.equal(saved.at(-1).blob, large.blob);
  assert.deepEqual(fetch.mock.calls.map(c => c.arguments[0]), ["/flux/engine.js"]);
  const handoffs = diagnosticLog().filter(entry => entry.action === "host.handoff_tool");
  assert.deepEqual(handoffs.map(entry => entry.fields), [{ tool: "upscale" }]);
});
