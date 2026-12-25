import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { queryObjects } from "node:v8";
import { DRAWERS } from "../src/tools/drawers.js";
import { mountDrawer, needs } from "../src/tools/studio.js";
import { Element } from "./helpers.mjs";
import { checkReports } from "./reports.mjs";

test("Start over releases the preview even if a late callback still holds the job", async t => {
  const tool = DRAWERS.find(item => item.id === "upscale");
  checkReports(t, tool.id);
  const page = globalThis.document;
  globalThis.document = { createElement: tag => new Element(tag), body: new Element("body"), hasFocus: () => false };
  t.after(() => { globalThis.document = page; });

  class Preview extends Element {}
  let job;
  t.mock.method(needs.upscale, "open", async ctx => {
    job = ctx;
    ctx.show(new Preview("canvas"));
  });
  const container = new Element("main");
  const drawer = mountDrawer(tool, { container, onStatus() {}, isStandalone: () => true });
  t.after(() => drawer.dispose());
  drawer.acceptFiles([new File(["image"], "fixture.png", { type: "image/png" })]);
  await setImmediate();
  assert.ok(container.querySelector("canvas"));
  container.querySelectorAll("button").find(b => b.textContent === "Start over").click();
  await setImmediate();
  assert.equal(container.querySelector("canvas"), null);
  // Counts reachable instances after a full GC, independent of process memory.
  assert.equal(queryObjects(Preview), 0);
  assert.ok(job.signal.aborted);
});
