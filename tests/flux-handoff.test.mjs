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

test("the private site hands the last finished PNG to compatible photo tools only on request", async t => {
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
  createVoiceHarness(t, { search: "?td_probe=audit" });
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
  // The stand-in DOM only understands tag selectors. Let the shell toggle
  // the real panel visibility that guards asynchronous handoffs.
  const panels = document.getElementById("tool-panels");
  const query = panels.querySelectorAll.bind(panels);
  panels.querySelectorAll = s => query(s === "main[data-panel]" ? "main" : s);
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
  const cutout = button("Remove background");
  assert.ok(cutout.hidden);
  assert.equal(await cutout.onclick(), false);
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
  assert.ok(cutout.disabled);
  assert.equal(await cutout.onclick(), false);
  upscale.click();
  assert.equal(state.activeTab, "generate-image");
  worker.reply({ error: "Generation interrupted" });
  assert.equal(upscale.disabled, false);
  upscale.click();
  assert.equal(state.activeTab, "upscale", panel.textContent);
  const target = document.getElementById("tool-panels").querySelectorAll("main").at(-1);
  const waitForFailure = count => t.waitFor(() => {
    assert.equal(decoded.length, count);
    assert.match(target.textContent, /Could not finish processing/);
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
  // 1,024 px a side is the most a computer enlarges, and more than a phone does.
  const { userAgent } = navigator;
  navigator.userAgent = "iPhone";
  worker.reply(image(1024));
  assert.ok(upscale.hidden, "not offered on a phone");
  navigator.userAgent = userAgent;
  button("Generate image").click();
  worker.reply(image(1024));
  assert.equal(upscale.hidden, false, "offered on a computer");
  button("Generate image").click();
  const large = image(1025);
  worker.reply(large);
  assert.ok(upscale.hidden, "over the limit everywhere");
  upscale.click();
  assert.equal(state.activeTab, "generate-image");
  assert.equal(save.hidden, false);
  assert.equal(cutout.hidden, false);
  // A late header read must not pull someone back from another tool.
  const pending = cutout.onclick();
  setActiveTab("upscale");
  assert.equal(await pending, false);
  setActiveTab("generate-image");
  assert.equal(await cutout.onclick(), true);
  assert.equal(state.activeTab, "cutout");
  await t.waitFor(() => assert.match(panels.querySelectorAll("main").at(-1).textContent, /Could not finish processing/));
  assert.equal(decoded.length, 3);
  assert.deepEqual(await decoded.at(-1).bytes(), await large.blob.bytes());
  setActiveTab("generate-image");
  await save.onclick();
  assert.equal(saved.at(-1).blob, large.blob);
  const reports = fetch.mock.calls.filter(c => c.arguments[0] === "/api/events");
  assert.deepEqual(fetch.mock.calls.filter(c => !reports.includes(c)).map(c => c.arguments[0]), ["/flux/engine.js"]);
  // Reporting is allowed in this test. What it sends never names the picture or its prompt.
  assert.doesNotMatch(JSON.stringify(reports.map(c => c.arguments[1].body)), /sailboat|tooldrawer-image/i);
  const handoffs = diagnosticLog().filter(entry => entry.action === "host.handoff_tool");
  assert.deepEqual(handoffs.map(entry => entry.fields), [{ tool: "upscale" }, { tool: "cutout" }]);
});
