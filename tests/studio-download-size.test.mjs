import test from "node:test";
import assert from "node:assert/strict";
import { stubNeed, setupStudio, until } from "./studio-page.mjs";

test("the download size goes only once a job has really loaded the model", async t => {
  const told = [];
  let result;
  stubNeed(t, "upscale", async (ctx, [file]) => {
    if (file.name === "ready-made.png") ctx.usedModel = false;
    result = ctx;
    ctx.show(document.createElement("button"));
  });
  const { drawer, body } = setupStudio(t, {}, { onCacheChanged: used => told.push(used) });
  t.after(() => drawer.dispose());
  const load = name => drawer.acceptFiles([new File(["input"], name)]);
  load("ready-made.png");
  await until(() => told.length === 1 && !body.inert);
  await result.run(() => {});
  assert.deepEqual(told, [false, false], "neither a ready-made sample nor saving it loads the model");
  load("own.png");
  await until(() => told.length === 3 && !body.inert);
  load("ready-made.png");
  await until(() => told.length === 4 && !body.inert);
  assert.deepEqual(told.slice(2), [true, true], "it stays loaded for this visit");
  await drawer.releaseModel();
  await result.run(() => {});
  assert.equal(told.at(-1), false, "deleting the model brings its size back");
});

test("a job that fails or stops after its download still says the model is here", async t => {
  const told = [], held = Promise.withResolvers();
  stubNeed(t, "upscale", async (ctx, [file]) => {
    if (file.name === "early.png") throw Object.assign(new Error("No picture."), { code: "decode_failed" });
    ctx.usedModel = true;
    if (file.name === "slow.png") await held.promise;
    ctx.signal.throwIfAborted();
    throw Object.assign(new Error("Nothing found."), { code: "empty_input" });
  });
  for (const [name, cancel, used] of [["early.png", false, false], ["empty.png", false, true], ["slow.png", true, true]]) {
    const { drawer, studio } = setupStudio(t, {}, { onCacheChanged: value => told.push(value) });
    t.after(() => drawer.dispose());
    told.length = 0;
    drawer.acceptFiles([new File(["input"], name)]);
    if (cancel) {
      studio.querySelectorAll("button").find(b => b.textContent === "Cancel").click();
      held.resolve();
    }
    await until(() => told.length === 1);
    assert.deepEqual(told, [used], name);
  }
});
