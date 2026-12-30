import test from "node:test";
import assert from "node:assert/strict";
import { needs, registerNeed } from "../src/tools/studio.js";
import { onDiagnostic } from "../src/ui/metrics.js";
import { MockNode, privateError, stubNeed, withSiteBuild, setupStudio, flush, until } from "./studio-page.mjs";

test("studio drop handler accepts files directly in chat panels and calls preventDefault", (t) => {
  const originalCutout = needs.cutout;
  t.after(() => registerNeed("cutout", originalCutout));
  registerNeed("cutout", { open: async (ctx) => new Promise((_, reject) => ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason), { once: true })) });
  const { drawer, studio, fileName } = setupStudio(t, { id: "cutout", name: "Background Remover" });
  t.after(() => drawer.dispose());
  const file = new File([new Uint8Array([1, 2, 3])], "first.png", { type: "image/png" });
  const over = Object.assign(new Event("dragover", { cancelable: true }), {
    dataTransfer: { types: ["Files"], files: [] },
  });
  studio.dispatchEvent(over);
  assert.equal(over.defaultPrevented, true);
  assert.equal(over.dataTransfer.dropEffect, "copy");

  const drop = Object.assign(new Event("drop", { cancelable: true }), {
    dataTransfer: { types: ["Files"], files: [file] },
  });
  studio.dispatchEvent(drop);
  assert.equal(drop.defaultPrevented, true);
  assert.equal(fileName.textContent, "first.png");
});

test("studio replaces an active job or completed result on new drop without blocking", async (t) => {
  const originalUpscale = needs.upscale;
  t.after(() => registerNeed("upscale", originalUpscale));
  registerNeed("upscale", { open: async (ctx) => new Promise((_, reject) => ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason), { once: true })) });
  const { drawer, face, body, notice, fileName } = setupStudio(t, { id: "upscale" });
  t.after(() => drawer.dispose());

  // First drop starts a run.
  const first = new File([new Uint8Array([1, 2, 3])], "first.png", { type: "image/png" });
  drawer.acceptFiles([first], { via: "drop" });
  assert.equal(fileName.textContent, "first.png");

  // Second drop while first job is still in flight replaces it immediately instead of dropping it.
  const second = new File([new Uint8Array([4, 5, 6])], "second.png", { type: "image/png" });
  drawer.acceptFiles([second], { via: "drop" });
  assert.equal(fileName.textContent, "second.png");
  assert.doesNotMatch(notice.textContent, /Choose Start over/);

  // Simulate a completed result shown on screen, then accept a third file (e.g. second handoff).
  drawer.dispose();
  face.hidden = true;
  body.append(new MockNode("div"));
  const third = new File([new Uint8Array([7, 8, 9])], "third.png", { type: "image/png" });
  drawer.acceptFiles([third], { via: "other" });
  assert.equal(fileName.textContent, "third.png");
  assert.doesNotMatch(notice.textContent, /Choose Start over/);
  assert.equal(body.children.length, 1, "completed result stays visible while replacement loads");
  assert.equal(body.inert, true, "previous result is locked while replacement loads");
});

test("studio keeps an existing result intact when an invalid drop arrives", (t) => {
  const { drawer, face, body, notice } = setupStudio(t, { id: "cutout" });
  face.hidden = true;
  const resultNode = new MockNode("div");
  body.append(resultNode);

  // Two files dropped on a single-file tool warn without wiping the current result.
  const a = new File([new Uint8Array([1])], "a.png", { type: "image/png" });
  const b = new File([new Uint8Array([2])], "b.png", { type: "image/png" });
  drawer.acceptFiles([a, b], { via: "drop" });
  assert.equal(notice.textContent, "Choose one file at a time.");
  assert.equal(face.hidden, true);
  assert.equal(body.children[0], resultNode);

  // Empty file warns without wiping the current result.
  drawer.acceptFiles([new File([], "empty.png", { type: "image/png" })], { via: "drop" });
  assert.equal(notice.textContent, "This file is empty. Choose another copy.");
  assert.equal(face.hidden, true);
  assert.equal(body.children[0], resultNode);
});

test("a replacement interrupts outstanding actions immediately but the old result can be used again after Cancel", async t => {
  let original, interruptions = 0, saves = 0;
  const waiting = Promise.withResolvers();
  stubNeed(t, "upscale", async (ctx, [file]) => {
    if (file.name === "first.png") {
      original = ctx;
      ctx.onInterrupt?.(() => interruptions++);
    } else if (file.name === "slow.png") {
      await waiting.promise;
    }
    ctx.show(document.createElement("button"));
  });
  const { drawer, studio, body } = setupStudio(t);
  t.after(() => drawer.dispose());
  const load = name => drawer.acceptFiles([new File(["input"], name)]);
  load("first.png");
  await until(() => original && !body.inert);
  const before = original.activation;
  drawer.acceptFiles([new File([], "empty.png")]);
  assert.equal(original.activation, before, "a rejected drop changes nothing");
  load("slow.png");
  assert.notEqual(original.activation, before);
  assert.equal(interruptions, 1);
  assert.equal(original.signal.aborted, false);
  studio.querySelectorAll("button").find(b => b.textContent === "Cancel").click();
  await original.run(() => saves++);
  assert.equal(saves, 1);
  load("last.png");
  await until(() => original.signal.aborted && !body.inert);
  waiting.resolve();
  await original.run(() => saves++);
  assert.equal(saves, 1, "a discarded result cannot start another export");
  drawer.onDeactivate();
  assert.equal(interruptions, 2, "discarded result listeners have been released");
});

test("a failed replacement restores lost focus without taking it from another control or frame", async t => {
  stubNeed(t, "upscale", async (ctx, [file]) => {
    if (file.name === "bad.png") throw new Error("Try again");
    const result = document.createElement("button");
    result.setAttribute("data-focus-result", "");
    ctx.show(result);
  });
  const { drawer, body, retry } = setupStudio(t);
  t.after(() => drawer.dispose());
  drawer.acceptFiles([new File(["ok"], "original.png")]);
  await until(() => !body.inert);
  const result = body.children[0], other = document.createElement("button");
  for (const [foreground, active, expected] of [
    [false, document.body, document.body],
    [true, other, other],
    [true, document.body, retry],
  ]) {
    document.hasFocus = () => foreground;
    drawer.acceptFiles([new File(["bad"], "bad.png")]);
    document.activeElement = active;
    await until(() => !body.inert);
    assert.equal(retry.hidden, false);
    assert.equal(body.children[0], result);
    assert.equal(document.activeElement, expected);
  }
});

test("a blocked download keeps the result and returns to Save after the result stops being inert", async t => {
  const save = new MockNode("button"), preview = new MockNode("div");
  preview.setAttribute("data-focus-result", "");
  stubNeed(t, "upscale", async ctx => {
    save.onclick = () => ctx.run(async step => {
      step.exportReady();
      throw new DOMException("Download refused", "SecurityError");
    });
    ctx.show(preview, save);
  });
  const { drawer, body, notice } = setupStudio(t);
  t.after(() => drawer.dispose());
  drawer.acceptFiles([new File(["ok"], "original.png")]);
  await until(() => !body.inert);
  document.hasFocus = () => true;
  save.focus();
  save.click();
  assert.ok(body.inert);
  document.activeElement = document.body;
  await until(() => !body.inert);
  assert.match(notice.textContent, /Your result is still here/);
  assert.ok(document.activeElement === save, "retry the export in place");
});

test("failed replacement preserves completed result, filename, resources and exportability across input paths", async (t) => {
  const disposals = [];
  const exports = [];
  let mode = "ok";
  let runSeq = 0;

  const originalNeed = needs.upscale;
  t.after(() => registerNeed("upscale", originalNeed));
  registerNeed("upscale", {
    open: async (ctx, [file]) => {
      const n = ++runSeq;
      const url = ctx.url(file);
      let disposed = false;
      ctx.cleanup(() => {
        disposed = true;
        disposals.push(`run-${n}`);
      });
      if (mode === "encoding") {
        throw Object.assign(new Error("Could not decode replacement."), { name: "EncodingError" });
      }
      if (mode === "unsupported") {
        throw Object.assign(new Error("Unsupported replacement format."), { code: "unsupported_format" });
      }
      if (mode === "too_large") {
        throw Object.assign(new Error("Replacement exceeds limit."), { code: "too_large" });
      }
      if (mode === "unreadable") {
        throw Object.assign(new Error("Permission lost."), { name: "NotReadableError" });
      }
      const saveBtn = document.createElement("button");
      saveBtn.textContent = "Save PNG";
      saveBtn.onclick = () =>
        ctx.run(async () => {
          assert.equal(disposed, false, "preserved result must not be disposed before export");
          assert.equal(revoked.includes(url), false, "preserved result URL must stay live");
          exports.push({ run: n, file: file.name, url });
        });
      const wrap = document.createElement("div");
      wrap.textContent = `result-${n}:${file.name}`;
      wrap.append(saveBtn);
      ctx.show(wrap);
    },
  });
  const { drawer, studio, face, body, notice, fileName, retry, revoked } = setupStudio(t, { id: "upscale" });
  t.after(() => drawer.dispose());

  const picker = studio.querySelector("input");
  let pickerClicks = 0;
  picker.click = () => { pickerClicks++; };

  // Run 1 succeeds.
  const good = new File([new Uint8Array([1, 2, 3])], "good.png", { type: "image/png" });
  drawer.acceptFiles([good], { via: "drop" });
  await flush();
  assert.equal(face.hidden, true);
  assert.equal(fileName.textContent, "good.png");
  assert.equal(body.children.length, 1);
  assert.equal(body.children[0].textContent, "result-1:good.png");
  assert.equal(body.inert, false);

  // 1) Drop -> EncodingError: preserves Run 1, disposes Run 2 staged resources, Retry opens picker.
  mode = "encoding";
  const dropEvent = Object.assign(new Event("drop", { cancelable: true }), {
    dataTransfer: { types: ["Files"], files: [new File(["bad"], "bad-drop.png", { type: "image/png" })] },
  });
  studio.dispatchEvent(dropEvent);
  await until(() => !body.inert);
  assert.equal(face.hidden, true);
  assert.equal(fileName.textContent, "good.png");
  assert.equal(body.children[0].textContent, "result-1:good.png");
  assert.equal(body.inert, false);
  assert.match(notice.textContent, /previous result.*Could not open bad-drop\.png.*JPG/);
  assert.deepEqual(disposals, ["run-2"]);
  assert.deepEqual(revoked, ["blob:mock-2"]);
  assert.equal(retry.hidden, false);
  retry.click();
  assert.equal(pickerClicks, 1, "EncodingError Retry still opens the file picker");

  // 2) Paste -> unsupported_format: preserves Run 1 and hides useless Retry button.
  mode = "unsupported";
  drawer.acceptFiles([new File(["bad"], "bad-paste.bin")], { via: "paste" });
  await flush();
  assert.equal(fileName.textContent, "good.png");
  assert.equal(body.children[0].textContent, "result-1:good.png");
  assert.match(notice.textContent, /previous result.*JPG.*PNG/);
  assert.equal(retry.hidden, true);
  assert.deepEqual(disposals, ["run-2", "run-3"]);
  assert.deepEqual(revoked, ["blob:mock-2", "blob:mock-3"]);

  // 3) Cross-tool handoff -> too_large: preserves Run 1 and hides Retry.
  mode = "too_large";
  drawer.acceptFiles([new File(["big"], "huge.png")], { via: "other" });
  await flush();
  assert.equal(fileName.textContent, "good.png");
  assert.equal(body.children[0].textContent, "result-1:good.png");
  assert.equal(retry.hidden, true);
  assert.deepEqual(disposals, ["run-2", "run-3", "run-4"]);

  // 4) Picker onchange -> NotReadableError: preserves Run 1 and prompts reselect.
  mode = "unreadable";
  picker.files = [new File(["x"], "unreadable.png")];
  picker.onchange();
  await flush();
  assert.equal(fileName.textContent, "good.png");
  assert.equal(body.children[0].textContent, "result-1:good.png");
  assert.match(notice.textContent, /Choose it again/);
  retry.click();
  assert.equal(pickerClicks, 2, "Retry asks for a new file handle when the earlier one is unreadable");
  assert.deepEqual(disposals, ["run-2", "run-3", "run-4", "run-5"]);

  // Preserved Run 1 is still exportable via ctx.run()!
  const saveBtn = body.querySelectorAll("button").find((b) => b.textContent === "Save PNG");
  saveBtn.click();
  await flush();
  assert.deepEqual(exports, [{ run: 1, file: "good.png", url: "blob:mock-1" }]);
  assert.equal(notice.textContent, "", "successful export on preserved result clears prior error notice");
  assert.equal(disposals.includes("run-1"), false);
  assert.equal(revoked.includes("blob:mock-1"), false);
});

test("cancelled and raced replacements dispose only staged work, and successful replacement disposes prior result", async (t) => {
  const disposals = [];
  const pending = [];
  let runSeq = 0;

  const originalNeed = needs.upscale;
  t.after(() => registerNeed("upscale", originalNeed));
  registerNeed("upscale", {
    open: async (ctx, [file]) => {
      const n = ++runSeq;
      const url = ctx.url(file);
      ctx.cleanup(() => disposals.push(`pre-${n}`));
      if (file.name.startsWith("slow")) {
        await new Promise((resolve, reject) => {
          ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason), { once: true });
          pending.push({ n, resolve, reject });
        });
      }
      if (file.name.startsWith("bad")) throw new Error("Corrupt file");
      const node = document.createElement("div");
      node.textContent = `done-${n}:${file.name}:${url}`;
      ctx.show(node);
      // Post-show cleanup (like photos.js:253) must attach to the active result too.
      ctx.cleanup(() => disposals.push(`post-${n}`));
    },
  });

  const { drawer, studio, face, body, notice, fileName, revoked } = setupStudio(t, { id: "upscale" });
  t.after(() => drawer.dispose());
  const cancelBtn = studio.querySelectorAll("button").find((b) => b.textContent === "Cancel");

  // Run 1 finishes.
  drawer.acceptFiles([new File(["ok1"], "first.png")], { via: "drop" });
  await flush();
  assert.equal(fileName.textContent, "first.png");
  assert.match(body.children[0].textContent, /^done-1:first\.png:/);

  // Slow Run 2 starts, then user clicks Cancel -> Run 2 staged resources disposed, Run 1 intact.
  drawer.acceptFiles([new File(["slow"], "slow-cancel.png")], { via: "drop" });
  assert.equal(fileName.textContent, "slow-cancel.png");
  assert.equal(body.inert, true);
  cancelBtn.click();
  await flush();
  assert.equal(face.hidden, true);
  assert.equal(fileName.textContent, "first.png");
  assert.equal(body.inert, false);
  assert.match(body.children[0].textContent, /^done-1:first\.png:/);
  assert.match(notice.textContent, /Stopped/);
  assert.deepEqual(disposals, ["pre-2"]);
  assert.deepEqual(revoked, ["blob:mock-2"]);

  // Slow Run 3 starts, then onDeactivate() cancels it -> Run 1 intact on return.
  drawer.acceptFiles([new File(["slow"], "slow-switch.png")], { via: "drop" });
  drawer.onDeactivate();
  await flush();
  assert.equal(fileName.textContent, "first.png");
  assert.match(body.children[0].textContent, /^done-1:first\.png:/);
  assert.deepEqual(disposals, ["pre-2", "pre-3"]);
  assert.deepEqual(revoked, ["blob:mock-2", "blob:mock-3"]);

  // Slow Run 4 starts, then bad Run 5 arrives mid-flight -> Run 4 aborted, Run 5 fails, Run 1 & its filename survive.
  drawer.acceptFiles([new File(["slow"], "slow-raced.png")], { via: "drop" });
  drawer.acceptFiles([new File(["bad"], "bad-raced.png")], { via: "drop" });
  await flush();
  assert.equal(fileName.textContent, "first.png");
  assert.match(body.children[0].textContent, /^done-1:first\.png:/);
  assert.equal(body.inert, false);
  assert.deepEqual(disposals, ["pre-2", "pre-3", "pre-4", "pre-5"]);
  assert.deepEqual(revoked, ["blob:mock-2", "blob:mock-3", "blob:mock-4", "blob:mock-5"]);

  // Valid Run 6 commits -> Run 1 (both pre-1 and post-1 + blob:mock-1) disposed cleanly, Run 6 displayed.
  drawer.acceptFiles([new File(["ok6"], "second.png")], { via: "drop" });
  await flush();
  assert.equal(fileName.textContent, "second.png");
  assert.match(body.children[0].textContent, /^done-6:second\.png:/);
  assert.equal(body.inert, false);
  assert.equal(notice.textContent, "");
  assert.deepEqual(disposals, ["pre-2", "pre-3", "pre-4", "pre-5", "pre-1", "post-1"]);
  assert.deepEqual(revoked, ["blob:mock-2", "blob:mock-3", "blob:mock-4", "blob:mock-5", "blob:mock-1"]);

  // Start over disposes Run 6 cleanly (both pre-6 and post-6 + blob:mock-6).
  const startOver = studio.querySelectorAll("button").find((b) => b.textContent === "Start over");
  startOver.click();
  assert.deepEqual(disposals, ["pre-2", "pre-3", "pre-4", "pre-5", "pre-1", "post-1", "pre-6", "post-6"]);
  assert.deepEqual(revoked, ["blob:mock-2", "blob:mock-3", "blob:mock-4", "blob:mock-5", "blob:mock-1", "blob:mock-6"]);
});

test("retrying a transient replacement failure preserves Run 1 until retry succeeds", async (t) => {
  const disposals = [];
  let attempt = 0;
  const originalNeed = needs.upscale;
  t.after(() => registerNeed("upscale", originalNeed));
  registerNeed("upscale", {
    open: async (ctx, [file]) => {
      const n = ++attempt;
      ctx.url(file);
      ctx.cleanup(() => disposals.push(`run-${n}`));
      if (file.name === "flaky.png" && n < 4) throw privateError({ code: "worker_crashed" });
      const node = document.createElement("div");
      node.textContent = `ok-${n}:${file.name}`;
      ctx.show(node);
    },
  });

  const { drawer, face, body, notice, fileName, retry, revoked } = setupStudio(t, { id: "upscale" });
  t.after(() => drawer.dispose());

  // Run 1 succeeds.
  drawer.acceptFiles([new File(["a"], "one.png")], { via: "drop" });
  await flush();
  assert.equal(body.children[0].textContent, "ok-1:one.png");

  // Attempt 2 fails transiently -> Run 1 preserved, Retry offered.
  drawer.acceptFiles([new File(["b"], "flaky.png")], { via: "drop" });
  await flush();
  assert.equal(fileName.textContent, "one.png");
  assert.equal(body.children[0].textContent, "ok-1:one.png");
  assert.match(notice.textContent, /previous result.*stopped.*new file again/);
  assert.equal(retry.hidden, false);

  // Attempt 3 (first Retry) also fails -> Run 1 STILL preserved (retry must not pre-reset).
  retry.click();
  await flush();
  assert.equal(face.hidden, true);
  assert.equal(fileName.textContent, "one.png");
  assert.equal(body.children[0].textContent, "ok-1:one.png");
  assert.equal(disposals.includes("run-1"), false);
  assert.deepEqual(disposals, ["run-2", "run-3"]);
  assert.deepEqual(revoked, ["blob:mock-2", "blob:mock-3"]);

  // Attempt 4 (second Retry) succeeds -> Run 1 disposed, flaky.png committed.
  retry.click();
  await flush();
  assert.equal(fileName.textContent, "flaky.png");
  assert.equal(body.children[0].textContent, "ok-4:flaky.png");
  assert.equal(notice.textContent, "");
  assert.equal(retry.hidden, true);
  assert.deepEqual(disposals, ["run-2", "run-3", "run-1"]);
  assert.deepEqual(revoked, ["blob:mock-2", "blob:mock-3", "blob:mock-1"]);
});

test("Clean Up Audio keeps the last recording until a confirmed voice handoff succeeds", async t => {
  stubNeed(t, "clean-audio", async (ctx, [file]) => {
    if (file.name === "broken.wav") throw new Error("Could not clean recording");
    ctx.guard(() => true);
    ctx.show(Object.assign(document.createElement("div"), { textContent: file.name }));
  });
  const { drawer, body, fileName, retry } = setupStudio(t, { id: "clean-audio", name: "Clean Up Audio" });
  t.after(() => drawer.dispose());
  const send = name => drawer.acceptFiles([new File(["wav"], name)], { via: "other" });
  const confirm = () => document.querySelector("dialog[open]").querySelectorAll("button")
    .find(b => b.textContent === "Replace recording").click();
  send("first.wav");
  await until(() => body.children[0]?.textContent === "first.wav" && !body.inert);
  send("second.wav");
  document.querySelector("dialog[open]").close();
  assert.equal(fileName.textContent, "first.wav");
  send("broken.wav");
  confirm();
  await until(() => !body.inert);
  assert.equal(body.children[0].textContent, "first.wav");
  assert.equal(fileName.textContent, "first.wav");
  // The person already agreed to this replacement, so Retry starts it.
  retry.click();
  assert.equal(document.querySelector("dialog[open]"), null);
  assert.ok(body.inert);
  await until(() => !body.inert);
  assert.equal(body.children[0].textContent, "first.wav");
  send("second.wav");
  confirm();
  await until(() => body.children[0]?.textContent === "second.wav" && !body.inert);
  assert.equal(fileName.textContent, "second.wav");
});

for (const [id, name, over, replace, keep] of [
  ["clean-audio", "Clean Up Audio", "Start over and lose this recording? Save the current WAV first to keep it.",
    "Replace this recording? Save the current WAV first to keep it.", "Keep this one"],
  ["remove-music", "Remove Background Music", "Start over and lose these tracks? Save them first to keep them.",
    "Replace these tracks? Save them first to keep them.", "Keep these"],
]) test(name + " asks before finished sound goes, and never once it is saved", async t => {
  const saved = new Set();
  stubNeed(t, id, async (ctx, files) => {
    const file = files[0];
    ctx.guard(() => !saved.has(file.name));
    ctx.show(Object.assign(document.createElement("div"), { textContent: file.name }));
  });
  const { drawer, studio, body, face, fileName } = setupStudio(t, { id, name });
  t.after(() => drawer.dispose());
  const shows = async name => until(() => body.children[0]?.textContent === name && !body.inert);
  const send = name => drawer.acceptFiles([new File(["wav"], name)], { via: "drop" });
  const dialog = () => document.querySelector("dialog[open]");
  const answer = label => dialog().querySelectorAll("button").find(b => b.textContent === label).click();
  const startOver = () => studio.querySelectorAll("button").find(b => b.textContent === "Start over").click();
  const asks = text => assert.equal(dialog().querySelector(".note").textContent, text);
  send("one.wav");
  assert.equal(dialog(), null, "nothing to lose yet");
  await shows("one.wav");
  startOver();
  asks(over);
  assert.equal(dialog().querySelector("button").textContent, keep, "the safe answer comes first");
  answer(keep);
  send("two.wav");
  asks(replace);
  dialog().close(); // Escape
  assert.equal(body.children[0].textContent, "one.wav");
  assert.equal(fileName.textContent, "one.wav");
  saved.add("one.wav");
  send("two.wav");
  assert.equal(dialog(), null, "a saved result is replaced without a question");
  await shows("two.wav");
  startOver();
  answer("Start over");
  assert.equal(face.hidden, false);
  assert.equal(body.children.length, 0);
  send("one.wav");
  await shows("one.wav");
  startOver();
  assert.equal(dialog(), null);
  assert.equal(face.hidden, false, "a saved result starts over at once");
});

for (const id of ["clean-audio", "remove-music", "cutout"]) test(id + " offers Start over only once there is a result", async t => {
  let finish;
  stubNeed(t, id, (ctx, [file]) => new Promise((resolve, reject) => {
    ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason), { once: true });
    finish = () => { ctx.show(Object.assign(document.createElement("div"), { textContent: file.name })); resolve(); };
  }));
  const { drawer, studio, body, fileName, retry } = setupStudio(t, { id });
  t.after(() => drawer.dispose());
  const button = label => studio.querySelectorAll("button").find(b => b.textContent === label);
  const offered = () => button("Start over").style.visibility !== "hidden";
  assert.equal(offered(), false);
  drawer.acceptFiles([new File(["1"], "one.wav")]);
  button("Cancel").click();
  assert.equal(offered(), false, "the first screen is already the start");
  assert.equal(fileName.textContent, "one.wav");
  assert.equal(retry.hidden, false);
  retry.click();
  await until(() => finish);
  await flush();
  finish();
  await until(() => body.children.length && !body.inert);
  assert.equal(offered(), true);
  button("Start over").click();
  assert.equal(offered(), false);
});

test("website meter mode defers replacement commit until meter finishes and cleans up post-show disposers on failure", async (t) => {
  const prevSite = globalThis.__SITE_BUILD__;
  globalThis.__SITE_BUILD__ = true;
  t.after(() => {
    if (prevSite === undefined) delete globalThis.__SITE_BUILD__;
    else globalThis.__SITE_BUILD__ = prevSite;
  });

  const disposals = [];
  let seq = 0;
  const originalNeed = needs.upscale;
  t.after(() => registerNeed("upscale", originalNeed));
  registerNeed("upscale", {
    open: async (ctx, [file]) => {
      const n = ++seq;
      ctx.url(file);
      ctx.cleanup(() => disposals.push(`pre-${n}`));
      ctx.status("Working…", 0.5);
      const node = document.createElement("div");
      node.textContent = `site-${n}:${file.name}`;
      ctx.show(node);
      ctx.cleanup(() => disposals.push(`post-${n}`));
      if (file.name === "fail-after-show.png") throw new Error("Late validation error");
    },
  });

  const { drawer, face, body, notice, fileName, revoked } = setupStudio(t, { id: "upscale" });
  t.after(() => drawer.dispose());

  // Run 1 finishes through meter.finish().
  drawer.acceptFiles([new File(["1"], "one.png")], { via: "drop" });
  for (let i = 0; i < 60 && body.children.length === 0; i++) await new Promise((r) => setTimeout(r, 15));
  assert.equal(face.hidden, true);
  assert.equal(body.children[0].textContent, "site-1:one.png");

  // Run 2 fails after calling ctx.show() while meter had deferred presentResult ->
  // BOTH pre-2 and post-2 staged disposers run, blob:mock-2 is revoked, Run 1 survives!
  drawer.acceptFiles([new File(["2"], "fail-after-show.png")], { via: "drop" });
  await until(() => !body.inert);
  assert.match(notice.textContent, /previous result.*new file again/);
  assert.equal(fileName.textContent, "one.png");
  assert.equal(body.children[0].textContent, "site-1:one.png");
  assert.equal(body.inert, false);
  assert.deepEqual(disposals, ["pre-2", "post-2"]);
  assert.deepEqual(revoked, ["blob:mock-2"]);

  // Valid Run 3 commits -> Run 1 (pre-1, post-1, blob:mock-1) disposed; Run 3 (pre-3, post-3) adopted.
  drawer.acceptFiles([new File(["3"], "two.png")], { via: "drop" });
  for (let i = 0; i < 60 && body.children[0]?.textContent !== "site-3:two.png"; i++) await new Promise((r) => setTimeout(r, 15));
  assert.equal(fileName.textContent, "two.png");
  assert.deepEqual(disposals, ["pre-2", "post-2", "pre-1", "post-1"]);
  assert.deepEqual(revoked, ["blob:mock-2", "blob:mock-1"]);

  drawer.dispose();
  assert.deepEqual(disposals, ["pre-2", "post-2", "pre-1", "post-1", "pre-3", "post-3"]);
  assert.deepEqual(revoked, ["blob:mock-2", "blob:mock-1", "blob:mock-3"]);
});

test("step export after a failed replacement clears stale Retry, keeps Cancel focus off Start over, and skips first_result TTFV", async (t) => {
  const disposals = [];
  const exports = [];
  let failReplace = false;
  let exportMode = "hold";

  const originalNeed = needs.upscale;
  t.after(() => registerNeed("upscale", originalNeed));
  registerNeed("upscale", {
    open: async (ctx, [file]) => {
      ctx.url(file);
      ctx.cleanup(() => disposals.push(file.name));
      if (failReplace) throw new Error("Temporary worker error");
      const preview = document.createElement("div");
      preview.setAttribute("data-focus-result", "");
      const saveBtn = document.createElement("button");
      saveBtn.textContent = "Save PNG";
      saveBtn.onclick = () =>
        ctx.run(async (job) => {
          if (exportMode === "hold") {
            await new Promise((_, reject) => {
              job.signal.addEventListener("abort", () => reject(job.signal.reason), { once: true });
            });
          } else if (exportMode === "fail") {
            throw new Error("Export encoder failed");
          }
          exports.push(file.name);
        });
      const wrap = document.createElement("div");
      wrap.textContent = `result:${file.name}`;
      wrap.append(preview, saveBtn);
      ctx.show(wrap);
    },
  });

  const { drawer, studio, body, notice, fileName, retry } = setupStudio(t, { id: "upscale" });
  t.after(() => drawer.dispose());
  const cancelBtn = studio.querySelectorAll("button").find((b) => b.textContent === "Cancel");

  // Run 1 succeeds.
  drawer.acceptFiles([new File(["1"], "one.png")], { via: "drop" });
  await flush();
  assert.equal(fileName.textContent, "one.png");
  const focusTarget = body.querySelector("[data-focus-result]");
  const saveBtn = body.querySelectorAll("button").find((b) => b.textContent === "Save PNG");

  // Failed replacement leaves Retry pointing at flaky.png.
  failReplace = true;
  drawer.acceptFiles([new File(["2"], "flaky.png")], { via: "drop" });
  await flush();
  assert.equal(fileName.textContent, "one.png");
  assert.equal(retry.hidden, false);

  // Starting a Save PNG step and cancelling must NOT resurrect flaky.png's Retry or focus Start over.
  saveBtn.click();
  assert.equal(body.inert, true);
  cancelBtn.click();
  await flush();
  assert.equal(retry.hidden, true, "stale replacement Retry must not reappear after cancelling export");
  assert.equal(notice.textContent, "Stopped.");
  assert.equal(document.activeElement, focusTarget, "Cancel focuses the result control rather than Start over");
  assert.equal(body.inert, false);
  assert.deepEqual(disposals, ["flaky.png"]);

  // A failing Save PNG step after another failed replacement must NOT resurrect Retry either.
  drawer.acceptFiles([new File(["3"], "flaky-2.png")], { via: "drop" });
  await flush();
  assert.equal(retry.hidden, false);
  exportMode = "fail";
  saveBtn.click();
  document.hasFocus = () => true;
  document.activeElement = document.body;
  await flush();
  assert.equal(retry.hidden, true, "stale replacement Retry must not reappear after failing export");
  assert.equal(document.activeElement, focusTarget, "the original result remains reachable");
  assert.equal(notice.textContent, "That step didn’t finish. Your result is still here, so press the same button again.");
  assert.equal(fileName.textContent, "one.png");

  // A succeeding Save PNG step after a failed replacement must not emit a bogus first_result TTFV.
  const ttfvEvents = [];
  t.after(onDiagnostic((e) => { if (e.event === "ttfv") ttfvEvents.push(e); }));
  exportMode = "ok";
  saveBtn.click();
  await flush();
  assert.deepEqual(exports, ["one.png"]);
  assert.deepEqual(ttfvEvents, [], "step export should not emit first_result TTFV for an earlier failed drop");
});

test("chat panel post-show failure and mid-export invalid replacement both preserve Run 1 without leaks", async (t) => {
  const disposals = [];
  const exports = [];
  let seq = 0;
  let exportAborted = false;

  const originalNeed = needs.upscale;
  t.after(() => registerNeed("upscale", originalNeed));
  registerNeed("upscale", {
    open: async (ctx, [file]) => {
      const n = ++seq;
      ctx.url(file);
      ctx.cleanup(() => disposals.push(`pre-${n}`));
      if (file.name === "broken.png") {
        throw Object.assign(new Error("Unsupported replacement."), { code: "unsupported_format" });
      }
      const saveBtn = document.createElement("button");
      saveBtn.textContent = "Save PNG";
      saveBtn.onclick = () =>
        ctx.run(async (job) => {
          if (file.name === "one.png" && exports.length === 0 && !exportAborted) {
            await new Promise((_, reject) => {
              job.signal.addEventListener("abort", () => {
                exportAborted = true;
                reject(job.signal.reason);
              }, { once: true });
            });
          }
          exports.push(`export-${n}`);
        });
      const wrap = document.createElement("div");
      wrap.textContent = `chat-${n}:${file.name}`;
      wrap.append(saveBtn);
      ctx.show(wrap);
      ctx.cleanup(() => disposals.push(`post-${n}`));
      if (file.name === "fail-after-show.png") throw new Error("Late chat validation error");
    },
  });

  const { drawer, face, body, notice, fileName, revoked } = setupStudio(t, { id: "upscale" });
  t.after(() => drawer.dispose());

  // Run 1 finishes in non-meter (chat panel) mode.
  drawer.acceptFiles([new File(["1"], "one.png")], { via: "drop" });
  await flush();
  assert.equal(face.hidden, true);
  assert.equal(body.children[0].textContent, "chat-1:one.png");

  // Run 2 throws AFTER ctx.show() in non-meter mode -> Run 1 survives and BOTH pre-2 and post-2 dispose!
  drawer.acceptFiles([new File(["2"], "fail-after-show.png")], { via: "drop" });
  await flush();
  assert.equal(fileName.textContent, "one.png");
  assert.equal(body.children[0].textContent, "chat-1:one.png");
  assert.equal(body.inert, false);
  assert.match(notice.textContent, /previous result.*new file again/);
  assert.deepEqual(disposals, ["pre-2", "post-2"]);
  assert.deepEqual(revoked, ["blob:mock-2"]);

  // Invalid replacement dropped while Run 1's Save PNG step is in flight -> aborts export, preserves Run 1!
  const saveBtn = body.querySelectorAll("button").find((b) => b.textContent === "Save PNG");
  saveBtn.click();
  assert.equal(body.inert, true);
  drawer.acceptFiles([new File(["3"], "broken.png")], { via: "drop" });
  await flush();
  assert.equal(exportAborted, true);
  assert.equal(fileName.textContent, "one.png");
  assert.equal(body.children[0].textContent, "chat-1:one.png");
  assert.equal(body.inert, false);
  assert.match(notice.textContent, /previous result.*JPG.*PNG/);
  assert.deepEqual(disposals, ["pre-2", "post-2", "pre-3"]);
  assert.deepEqual(revoked, ["blob:mock-2", "blob:mock-3"]);

  // Preserved Run 1 still exports cleanly afterwards.
  saveBtn.click();
  await flush();
  assert.deepEqual(exports, ["export-1"]);
  assert.equal(notice.textContent, "");
});

test("uncommitted replacement returning without ctx.show restores filename, disposes staged resources, aborts signal, and skips meter.finish and false TTFV", async (t) => {
  withSiteBuild(t);
  const disposals = [];
  let noopCtx = null;
  stubNeed(t, "upscale", async (ctx, [file]) => {
    ctx.url(file);
    ctx.cleanup(() => disposals.push(file.name));
    ctx.status("Working…", 0.5);
    if (file.name === "noop.png") { noopCtx = ctx; return; }
    const wrap = document.createElement("div");
    wrap.textContent = `result:${file.name}`;
    ctx.show(wrap);
  });

  const diag = [];
  t.after(onDiagnostic((e) => diag.push(e)));
  const { drawer, studio, body, notice, fileName, revoked } = setupStudio(t, { id: "upscale" });
  t.after(() => drawer.dispose());

  drawer.acceptFiles([new File(["1"], "good.png")], { via: "drop" });
  await until(() => body.children[0]?.textContent === "result:good.png" && !body.inert);
  assert.equal(fileName.textContent, "good.png");
  const ttfvBefore = diag.filter((e) => e.event === "ttfv").length;

  drawer.acceptFiles([new File(["2"], "noop.png")], { via: "drop" });
  await until(() => !body.inert && disposals.includes("noop.png"));
  assert.equal(fileName.textContent, "good.png", "filename restores when replacement never calls ctx.show");
  assert.equal(body.children[0].textContent, "result:good.png");
  assert.equal(notice.textContent, "");
  assert.equal(notice.children.length, 0, "meter.finish must not leave a Done meter node behind");
  assert.equal(noopCtx.signal.aborted, true, "uncommitted noop replacement aborts its ctx.signal");
  let lateCleaned = false;
  noopCtx.cleanup(() => { lateCleaned = true; });
  assert.equal(lateCleaned, true);
  assert.deepEqual(disposals, ["noop.png"], "staged disposer cleans up immediately");
  assert.deepEqual(revoked, ["blob:mock-2"], "staged URL revokes immediately");
  assert.equal(diag.filter((e) => e.event === "ttfv").length, ttfvBefore, "no false first_result TTFV emitted");
  assert.equal(diag.filter((e) => e.event === "run_finished").at(-1)?.action, "cancelled");

  studio.querySelectorAll("button").find((b) => b.textContent === "Start over").click();
  assert.deepEqual(disposals, ["noop.png", "good.png"]);
  assert.deepEqual(revoked, ["blob:mock-2", "blob:mock-1"]);
});

test("in-flight replacement disables Start over, supersedes cleanly on 3rd drop without re-prompting, and preserves stale-dialog invalidation", async (t) => {
  let resolveRun2;
  let dirty1 = false;
  stubNeed(t, "upscale", async (ctx, [file]) => {
    if (file.name === "one.png") ctx.guard(() => dirty1);
    else if (file.name === "two.png") {
      await new Promise((resolve, reject) => {
        resolveRun2 = resolve;
        ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason), { once: true });
      });
      ctx.guard(() => false);
    } else if (file.name === "bad-three.png") {
      throw Object.assign(new Error("Corrupt 3rd file"), { code: "unsupported_format" });
    } else if (file.name === "flaky.png") {
      throw new Error("Transient");
    }
    const wrap = document.createElement("div");
    wrap.textContent = `result:${file.name}`;
    ctx.show(wrap);
  });

  const { drawer, studio, body, fileName, retry } = setupStudio(t, { id: "upscale" });
  t.after(() => drawer.dispose());
  const startOver = studio.querySelectorAll("button").find((b) => b.textContent === "Start over");

  drawer.acceptFiles([new File(["1"], "one.png")], { via: "drop" });
  await until(() => body.children[0]?.textContent === "result:one.png" && !body.inert);
  dirty1 = true;

  drawer.acceptFiles([new File(["2"], "two.png")], { via: "drop" });
  const dlg1 = document.querySelector("dialog[open]");
  assert.ok(dlg1);
  dlg1.querySelectorAll("button").find((b) => b.textContent === "Discard edits").click();
  await until(() => typeof resolveRun2 === "function");

  assert.equal(startOver.disabled, true);
  startOver.onclick?.();
  assert.equal(document.querySelector("dialog[open]"), null);

  // 3rd drop supersedes an already-confirmed uncommitted replacement without re-prompting.
  drawer.acceptFiles([new File(["3"], "bad-three.png")], { via: "drop" });
  assert.equal(document.querySelector("dialog[open]"), null);
  await until(() => !body.inert);
  assert.equal(fileName.textContent, "one.png");
  assert.equal(body.children[0].textContent, "result:one.png");
  assert.equal(startOver.disabled, false);

  // Surviving unsaved edits still guard idle drops after failed superseding replacement.
  drawer.acceptFiles([new File(["4"], "four.png")], { via: "drop" });
  const dlgAfterFail = document.querySelector("dialog[open]");
  assert.ok(dlgAfterFail);
  drawer.dispose();
  assert.equal(dlgAfterFail.open, false);
  assert.equal(document.querySelector("dialog[open]"), null);

  // Idle empty drop after a transient failure clears any stale Retry button.
  drawer.acceptFiles([new File(["1"], "good.png")], { via: "drop" });
  await until(() => body.children[0]?.textContent === "result:good.png" && !body.inert);
  drawer.acceptFiles([new File(["2"], "flaky.png")], { via: "drop" });
  await until(() => !body.inert && !retry.hidden);
  drawer.acceptFiles([new File([], "empty.png")], { via: "drop" });
  assert.equal(retry.hidden, true, "invalid empty drop clears stale Retry button");
});

test("website brief timer is cleared on rapid re-drop and never flashes activity early on subsequent runs", async (t) => {
  withSiteBuild(t);
  stubNeed(t, "upscale", async (ctx, [file]) => {
    await new Promise((resolve, reject) => {
      ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason), { once: true });
      void resolve;
    });
    const wrap = document.createElement("div");
    wrap.textContent = `done:${file.name}`;
    ctx.show(wrap);
  });

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { drawer, studio } = setupStudio(t, { id: "upscale" });
  t.after(() => drawer.dispose());
  const activity = studio.querySelector(".activity");

  drawer.acceptFiles([new File(["a"], "a.png")], { via: "drop" });
  assert.equal(activity.hidden, true);
  t.mock.timers.tick(150);
  drawer.acceptFiles([new File(["b"], "b.png")], { via: "drop" });
  assert.equal(activity.hidden, true);
  t.mock.timers.tick(150);
  assert.equal(activity.hidden, true, "orphaned brief timer from Run A must not reveal activity early in Run B");
  t.mock.timers.tick(150);
  assert.equal(activity.hidden, false);
});

test("late async Run 1 cleanup/url/guard never leaks into Run 2, step abort spares Run 1 async resources, and chat first-run post-show crash leaves intake clean", async (t) => {
  const disposals = [];
  let ctx1 = null;
  let dirty1 = false;
  stubNeed(t, "upscale", async (ctx, [file]) => {
    ctx.url(file);
    ctx.cleanup(() => disposals.push(`pre:${file.name}`));
    const saveBtn = document.createElement("button");
    saveBtn.textContent = "Save PNG";
    saveBtn.onclick = () =>
      ctx.run(async (job) => {
        job.url(new Blob(["step"]));
        job.cleanup(() => disposals.push("step-cleanup"));
        ctx.url(new Blob(["run1-late-during-step"]));
        ctx.cleanup(() => disposals.push("run1-late-during-step"));
        await new Promise((_, reject) => job.signal.addEventListener("abort", () => reject(job.signal.reason), { once: true }));
      });
    const wrap = document.createElement("div");
    wrap.textContent = `ok:${file.name}`;
    wrap.append(saveBtn);
    if (file.name === "one.png") { ctx1 = ctx; ctx.guard(() => dirty1); }
    ctx.show(wrap);
    ctx.cleanup(() => disposals.push(`post:${file.name}`));
    if (file.name === "first-crash.png") throw new Error("First run post-show crash");
  });

  const { drawer, studio, face, body, notice, revoked } = setupStudio(t, { id: "upscale" });
  t.after(() => drawer.dispose());
  const cancelBtn = studio.querySelectorAll("button").find((b) => b.textContent === "Cancel");

  drawer.acceptFiles([new File(["0"], "first-crash.png")], { via: "drop" });
  await until(() => !body.inert);
  assert.match(notice.textContent, /again.*same file/);
  assert.equal(face.hidden, false);
  assert.equal(body.children.length, 0);
  assert.deepEqual(disposals, ["pre:first-crash.png", "post:first-crash.png"]);
  assert.deepEqual(revoked, ["blob:mock-1"]);

  drawer.acceptFiles([new File(["1"], "one.png")], { via: "drop" });
  await until(() => body.children[0]?.textContent === "ok:one.png" && !body.inert);
  assert.equal(ctx1.signal.aborted, false);

  const saveBtn = body.querySelectorAll("button").find((b) => b.textContent === "Save PNG");
  saveBtn.click();
  await until(() => body.inert);
  cancelBtn.click();
  await until(() => !body.inert);
  assert.equal(disposals.includes("step-cleanup"), true);
  assert.equal(disposals.includes("run1-late-during-step"), false, "cancelling step must not dispose Run 1's async cleanup");
  assert.equal(revoked.includes("blob:mock-3"), true);
  assert.equal(revoked.includes("blob:mock-4"), false);

  drawer.acceptFiles([new File(["2"], "two.png")], { via: "drop" });
  await until(() => body.children[0]?.textContent === "ok:two.png" && !body.inert);
  assert.equal(ctx1.signal.aborted, true, "replaced Run 1 ctx.signal aborts on commit");
  assert.equal(disposals.includes("run1-late-during-step"), true);
  assert.equal(revoked.includes("blob:mock-4"), true);

  let lateDisposedImmediately = false;
  ctx1.cleanup(() => { lateDisposedImmediately = true; });
  assert.equal(lateDisposedImmediately, true, "late Run 1 cleanup runs immediately instead of attaching to Run 2");
  assert.throws(() => ctx1.url(new Blob(["leak"])), { name: "AbortError" });
  dirty1 = true;
  ctx1.guard(() => true);
  studio.querySelectorAll("button").find((b) => b.textContent === "Start over").click();
  assert.equal(document.querySelector("dialog[open]"), null);
  assert.equal(body.children.length, 0);
});

test("a file that will not open says so over the result until the next action", async t => {
  let original, refuse = true;
  stubNeed(t, "upscale", async (ctx, [file]) => {
    if (file.name === "bad.png") throw new Error("Try again");
    original ??= ctx;
    ctx.show(document.createElement("button"));
  });
  const { drawer, studio, body, notice } = setupStudio(t), over = studio.classList;
  t.after(() => drawer.dispose());
  const load = async (name, text = "ok") => {
    drawer.acceptFiles([new File([text], name)]);
    await until(() => !body.inert);
  };
  await load("first.png");
  assert.equal(over.contains("replacing"), false);
  await load("bad.png");
  assert.match(notice.textContent, /^Your previous result is still here\. /);
  assert.equal(over.contains("replacing"), true);
  // A step on the result reports beside its own button again.
  await original.run(() => { if (refuse) throw new Error("Save failed"); });
  assert.notEqual(notice.textContent, "");
  assert.equal(over.contains("replacing"), false);
  await load("empty.png", "");
  assert.equal(over.contains("replacing"), true);
  refuse = false;
  await original.run(() => {});
  assert.equal(over.contains("replacing"), false);
  await load("bad.png");
  await load("second.png");
  assert.equal(over.contains("replacing"), false, "a new result has no message over it");
});

test("Cancel scrolls an offscreen keyboard Retry into view", t => {
  stubNeed(t, "upscale", ctx => new Promise((_, reject) => {
    ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason), { once: true });
  }));
  const { drawer, studio, retry } = setupStudio(t, { id: "upscale" });
  t.after(() => drawer.dispose());
  const previous = globalThis.innerHeight;
  globalThis.innerHeight = 220;
  t.after(() => {
    if (previous === undefined) delete globalThis.innerHeight;
    else globalThis.innerHeight = previous;
  });
  const scroll = t.mock.fn();
  retry.matches = selector => selector === ":focus-visible";
  retry.getBoundingClientRect = () => ({ top: 210, bottom: 254 });
  retry.scrollIntoView = scroll;
  drawer.acceptFiles([new File(["1"], "photo.png")]);
  const cancel = studio.querySelectorAll("button").find(b => b.textContent === "Cancel");
  cancel.focus();
  cancel.click();
  assert.equal(document.activeElement, retry);
  assert.deepEqual(scroll.mock.calls.map(call => call.arguments), [[{ block: "nearest" }]]);
});
