// A double press on Save is one file. Pressing it again after a change, or a moment later, is a new one.
import test from "node:test";
import assert from "node:assert/strict";

test("a second press on Save right after its download started saves nothing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const kept = Object.fromEntries(["document", "__SITE_BUILD__"].map((k) => [k, globalThis[k]]));
  const urls = [URL.createObjectURL, URL.revokeObjectURL];
  t.after(() => {
    for (const [k, v] of Object.entries(kept)) if (v === undefined) delete globalThis[k]; else globalThis[k] = v;
    [URL.createObjectURL, URL.revokeObjectURL] = urls;
  });
  URL.createObjectURL = () => "blob:mock";
  URL.revokeObjectURL = () => {};
  let files = 0;
  const heard = {};
  globalThis.__SITE_BUILD__ = true;
  globalThis.document = {
    addEventListener(type, fn) { (heard[type] ??= []).push(fn); },
    createElement: () => ({ click() { files++; }, remove() {} }),
    getElementById: () => null, querySelector: () => null, body: { append() {} },
  };
  const { save } = await import("../src/tools/controls.js?save-once");
  const node = (textContent, press) => ({ textContent, press, closest() { return this; } });
  const click = (target) => {
    let stopped = false;
    for (const fn of heard.click) fn({ target, preventDefault() {}, stopImmediatePropagation() { stopped = true; } });
    if (!stopped) target.press();
  };
  const saveKey = node("Save PNG", () => save(new Blob(["x"], { type: "image/png" }), "kite.png"));
  let plays = 0;
  const play = node("Play", () => plays++);

  click(saveKey); click(saveKey);
  assert.equal(files, 1, "a double press");
  t.mock.timers.tick(1900);
  click(play); click(play);
  assert.equal(plays, 2, "other buttons take every press");
  click(saveKey);
  assert.equal(files, 2, "after another button there may be something new to save");
  for (const fn of heard.input) fn({});
  click(saveKey);
  assert.equal(files, 3, "after a field changed");
  t.mock.timers.tick(101);
  click(saveKey);
  assert.equal(files, 3, "an older timer cannot unlock the replacement save");
  t.mock.timers.tick(1899);
  click(saveKey);
  assert.equal(files, 4, "a moment later, a second copy");
  // A long save can end while another button was pressed last.
  click(play);
  save(new Blob(["x"]), "talk.mp4");
  click(play);
  assert.equal(plays, 4);
});

// Encoding a video takes a while, and people play it or copy the text meanwhile.
test("a slow save belongs to the key that started it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const names = ["document", "getComputedStyle", "__SITE_BUILD__"];
  const kept = names.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  const urls = [URL.createObjectURL, URL.revokeObjectURL];
  t.after(() => {
    for (const [k, v] of kept) if (v) Object.defineProperty(globalThis, k, v); else delete globalThis[k];
    [URL.createObjectURL, URL.revokeObjectURL] = urls;
  });
  URL.createObjectURL = () => "blob:mock";
  URL.revokeObjectURL = () => {};
  let files = 0;
  const click = [], notice = { textContent: "", classList: { on: false, toggle(_, on) { this.on = on; }, remove() {} } };
  globalThis.__SITE_BUILD__ = true;
  globalThis.getComputedStyle = () => ({ color: "black" });
  globalThis.document = {
    addEventListener(type, fn) { if (type === "click") click.push(fn); },
    createElement: () => ({ click() { files++; }, remove() {} }),
    getElementById: () => notice, querySelector: () => ({}), body: { append() {} },
  };
  const { save, setHostSave } = await import("../src/tools/controls.js?slow-save");
  const node = (textContent, run, offsetWidth = 120) =>
    ({ textContent, run, offsetWidth, dataset: {}, style: { setProperty() {} }, closest() { return this; } });
  const press = (target) => {
    let stopped = false;
    for (const fn of click) fn({ target, preventDefault() {}, stopImmediatePropagation() { stopped = true; } });
    return stopped ? undefined : target.run();
  };
  // A save that waits for release(), as an encoder does.
  const slow = (label, explicit, width) => {
    const key = node(label, () => new Promise((done) => { key.release = done; })
      .then(() => save(new Blob(["x"]), "clip.mp4", ...(explicit ? [key] : []))), width);
    return key;
  };
  let toggles = 0;
  const play = node("Pause", () => { toggles++; }, 44), copy = node("Copy timestamps", () => {});
  const settle = () => t.mock.timers.tick(2000);

  for (const other of [play, copy]) {
    const key = slow("Save clip"), before = files;
    const done = press(key);
    press(other);
    key.release();
    await done;
    assert.equal(key.dataset.saved, "Saved", "the Save key says it after " + other.textContent);
    assert.equal(other.dataset.saved, undefined, other.textContent + " never does");
    assert.equal(notice.classList.on, true, "the notice stays out of the way");
    assert.equal(press(key), undefined, "pressing again at once is part of the first save");
    assert.equal(files, before + 1);
    settle();
    assert.equal(key.dataset.saved, undefined);
  }
  assert.equal(toggles, 1, "playback was toggled once");

  // Two saves at the same time, ending in the other order.
  const clip = slow("Save clip", true), frame = slow("Save frame", true);
  const both = [press(clip), press(frame)];
  frame.release();
  await both[1];
  assert.deepEqual([clip.dataset.saved, frame.dataset.saved], [undefined, "Saved"]);
  clip.release();
  await both[0];
  assert.equal(clip.dataset.saved, "Saved");
  const made = files;
  press(clip);
  press(frame);
  assert.equal(files, made, "each key ignores its own second press");
  settle();

  // A key too narrow for the word leaves it to the notice.
  const small = slow("Save", false, 60), saved = press(small);
  press(copy);
  small.release();
  await saved;
  assert.deepEqual([small.dataset.saved, copy.dataset.saved, notice.classList.on, notice.textContent], [undefined, undefined, false, "Saved"]);
  settle();

  // A cancelled link or a thrown error must leave Save available immediately.
  const revoked = [];
  URL.revokeObjectURL = url => revoked.push(url);
  const create = document.createElement;
  const retry = slow("Save clip", true);
  const capture = new Set();
  document.defaultView = {
    addEventListener(type, fn, early) { if (type === "click" && early) capture.add(fn); },
    removeEventListener(type, fn, early) { if (type === "click" && early) capture.delete(fn); },
  };
  for (const phase of ["capture", "bubble", "throw"]) {
    let removed = false;
    document.createElement = () => ({
      click() {
        if (phase === "throw") throw new Error("Download failed");
        const event = new Event("click", { cancelable: true });
        Object.defineProperty(event, "target", { value: this });
        for (const fn of capture) fn(event);
        if (phase === "bubble") this.onclick?.(event);
        event.preventDefault(); // A listener higher up the page.
      },
      remove() { removed = true; },
    });
    const done = press(retry);
    retry.release();
    if (phase !== "throw") assert.equal(await done, false);
    else await assert.rejects(done, /Download failed/);
    assert.equal(capture.size, 0);
    assert.equal(removed, true);
    assert.equal(retry.dataset.saved, undefined);
    assert.equal(notice.textContent, "");
  }
  assert.deepEqual(revoked, ["blob:mock", "blob:mock", "blob:mock"]);
  document.createElement = create;
  const retried = press(retry);
  retry.release();
  assert.equal(await retried, true);
  assert.equal(retry.dataset.saved, "Saved");
  assert.equal(capture.size, 0);
  settle();

  // A chat app that refuses the file is not a save, and one that takes it is.
  const before = files;
  for (const taken of [false, true]) {
    setHostSave(async () => taken);
    const key = slow("Save clip"), done = press(key);
    press(play);
    key.release();
    assert.equal(await done, taken);
    assert.equal(notice.textContent, taken ? "Saved" : "");
    assert.equal(play.dataset.saved, undefined);
    settle();
  }
  assert.equal(files, before, "the host has the file, so the browser downloads nothing");
});
