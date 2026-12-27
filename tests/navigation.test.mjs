import test from "node:test";
import assert from "node:assert/strict";
import { websiteApps } from "../src/website.js";
import { header } from "../src/home/parts/shell.mjs";
import opening from "../src/home/chapters/open/markup.mjs";
import end from "../src/home/chapters/end/markup.mjs";
import { makeTools } from "../src/home/parts/header/tools.js";
import { readSound, saveSound } from "../src/sound-preference.js";

test("the physics, opening and end share eight ordered objects", () => {
  const paths = html => [...html.matchAll(/<li[^>]*>\s*<a href="\/([^"]+)"/g)].map(m => m[1]);
  const slots = paths(header);
  assert.deepEqual(slots, ["voice", "transcribe", "clean-audio", "cutout", "upscale", "edit-video", "add-captions", "reframe-video"]);
  assert.deepEqual(paths(end), slots);
  assert.deepEqual(paths(opening), slots);
  const tools = makeTools(slots.map(() => ({ querySelector: () => ({ style: {} }) })), () => {});
  tools.size(2, 48);
  assert.equal(tools.at(7), 0);
  const routes = [...opening.matchAll(/href="\/([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(routes, [...slots, "tools"]);
  for (const id of slots) assert.ok(Object.hasOwn(websiteApps, id));
  for (const html of [header, opening, end]) assert.match(html, /class="btn[^"]*catalog" href="\/tools">All \d+ tools/);
});

test("both sound encodings distinguish mute from an absent preference", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map();
  try {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v),
    } });
    assert.equal(readSound(), undefined);
    for (const [raw, on] of [["0", false], ["1", true], ["off", false], ["on", true]]) {
      data.set("td-sound", raw);
      assert.equal(readSound(), on);
      saveSound(on);
      assert.equal(data.get("td-sound"), on ? "on" : "off");
    }
    Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw Error("blocked"); } });
    assert.equal(readSound(), undefined);
    saveSound(false);
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  }
});

async function homeSound(t, storage) {
  const { createSound } = await import("../src/home/engine/sound.js");
  const handlers = new Map();
  for (const [key, value] of Object.entries({
    document: { addEventListener() {} },
    addEventListener: (name, fn) => handlers.set(name, fn),
    localStorage: storage,
  })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    });
  }
  return { sound: createSound(), handlers };
}

test("home follows storage and back navigation without rewriting mute", async t => {
  let saved = "0";
  const { sound, handlers } = await homeSound(t, {
    getItem: () => saved, setItem: (_, v) => { saved = v; },
  });
  const seen = [];
  sound.onchange(value => seen.push(value));
  assert.equal(sound.hasChoice, true);
  assert.equal(saved, "0");
  saved = "on";
  handlers.get("storage")({ key: "td-sound" });
  saved = "off";
  handlers.get("pageshow")({ persisted: true });
  saved = "1";
  handlers.get("storage")({ key: "td-sound" });
  sound.set(false);
  assert.equal(saved, "off");
  assert.deepEqual(seen, [false, true, false, true, false]);
});

test("home keeps a session mute and distinguishes clearing it from an explicit mute", async t => {
  let saved = "on";
  const { sound, handlers } = await homeSound(t, {
    getItem: () => saved, setItem() { throw Error("Blocked"); },
  });
  const seen = [];
  sound.onchange(on => seen.push([on, sound.hasChoice]));
  sound.set(false);
  handlers.get("pageshow")({ persisted: true });
  assert.equal(sound.on, false);
  saved = null;
  handlers.get("storage")({ key: null });
  assert.deepEqual(seen, [[true, true], [false, true], [false, false]]);
});
