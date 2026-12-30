// Favorites and recent tools when the browser refuses, then allows, saved data.
import assert from "node:assert/strict";
import test from "node:test";

test("unread library picks survive session edits and a later quota failure", async t => {
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  t.after(() => {
    if (before) Object.defineProperty(globalThis, "localStorage", before);
    else delete globalThis.localStorage;
  });
  const saved = new Map([
    ["tooldrawer:favorites", '["voice","cutout"]'],
    ["tooldrawer:recent", '["voice","cutout","upscale","clean-audio","edit-video"]'],
  ]);
  let denied = true, full = false;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem(key) {
      if (denied) throw new DOMException("Blocked", "SecurityError");
      return saved.get(key) ?? null;
    },
    setItem(key, value) {
      if (full) throw new DOMException("Full", "QuotaExceededError");
      saved.set(key, value);
    },
  } });
  const { listRecent, writeRecent, remember } = await import("../src/ui/recent-tools.js?recovery");
  assert.deepEqual(listRecent("favorites"), []);
  writeRecent("favorites", ["transcribe"]);
  remember("transcribe");
  assert.deepEqual(listRecent("favorites"), ["transcribe"]);
  assert.equal(saved.get("tooldrawer:favorites"), '["voice","cutout"]');
  denied = false;
  assert.deepEqual(listRecent("favorites"), ["transcribe", "voice", "cutout"]);
  full = true;
  writeRecent("favorites", ["transcribe", "voice"]);
  assert.equal(saved.get("tooldrawer:favorites"), '["voice","cutout"]');
  assert.deepEqual(listRecent("favorites"), ["transcribe", "voice"]);
  full = false;
  writeRecent("favorites", [...listRecent("favorites"), "upscale"]);
  remember("voice");
  const restored = await import("../src/ui/recent-tools.js?restored");
  assert.deepEqual(restored.listRecent("favorites"), ["transcribe", "voice", "upscale"]);
  assert.deepEqual(restored.listRecent("recent"), ["voice", "transcribe", "cutout", "upscale", "clean-audio"]);

  denied = true;
  const fresh = await import("../src/ui/recent-tools.js?clear");
  assert.deepEqual(fresh.listRecent("recent"), []);
  fresh.writeRecent("recent", []);
  denied = false;
  assert.deepEqual(fresh.listRecent("recent"), []);
  assert.equal(saved.get("tooldrawer:recent"), "[]");
});
