// Website start flow: empty-handed visitors get the homepage sample on
// #example and on task pages, with a visible Try a sample action.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DRAWERS } from "../src/tools/drawers.js";
import { examples } from "../src/tools/examples.js";
import { exampleLanding } from "../src/search-paths.js";
import { needs, mountDrawer } from "../src/tools/studio.js";
import { Element } from "./helpers.mjs";
import { checkReports } from "./reports.mjs";

const origin = "https://tooldrawer.app";
const css = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8");

function at(href) {
  Object.defineProperty(globalThis, "location", { configurable: true, value: new URL(href) });
}

function sitePage(t, id, href) {
  checkReports(t, id);
  const page = globalThis.document;
  const loc = Object.getOwnPropertyDescriptor(globalThis, "location");
  globalThis.__SITE_BUILD__ = true;
  globalThis.document = {
    createElement: (tag) => new Element(tag),
    body: new Element("body"),
    hasFocus: () => false,
    querySelector: () => null,
  };
  at(href);
  t.after(() => {
    globalThis.document = page;
    delete globalThis.__SITE_BUILD__;
    if (loc) Object.defineProperty(globalThis, "location", loc);
    else delete globalThis.location;
  });
}

function mount(t, id, href) {
  sitePage(t, id, href);
  const tool = DRAWERS.find((d) => d.id === id);
  const container = new Element("main");
  const drawer = mountDrawer(tool, {
    container, isStandalone: () => true, isConnected: () => false, onStatus() {},
  });
  t.after(() => drawer.dispose());
  drawer.onActivate();
  return container.querySelector(".example");
}

test("task pages and #example are example landings; a bare tool path is not", () => {
  globalThis.__SITE_BUILD__ = true;
  try {
    assert.equal(exampleLanding({ pathname: "/fan-noise", hash: "" }), true);
    assert.equal(exampleLanding({ pathname: "/free-transcription/", hash: "" }), true);
    assert.equal(exampleLanding({ pathname: "/remove-background", hash: "" }), true);
    assert.equal(exampleLanding({ pathname: "/clean-audio", hash: "#example" }), true);
    assert.equal(exampleLanding({ pathname: "/clean-audio", hash: "" }), false);
    assert.equal(exampleLanding({ pathname: "/transcribe", hash: "" }), false);
    assert.equal(exampleLanding({ pathname: "/voice", hash: "" }), false);
  } finally {
    delete globalThis.__SITE_BUILD__;
  }
  assert.equal(exampleLanding({ pathname: "/fan-noise", hash: "" }), false);
});

test("the website sample keeps the shared action style, including on Clean Up Audio", () => {
  const site = css("src/ui/craft/transcript.css");
  const studio = css("src/ui/studio.css");
  assert.match(studio, /\.studio \.example, \.tx \.tx-sample \{[\s\S]*?color:\s*var\(--purple-ink\)/);
  assert.doesNotMatch(studio, /\.example::before \{ display: none \}/);
  assert.doesNotMatch(site, /#app \.studio \.example[\s\S]{0,80}color:\s*var\(--soft\)/);
  assert.doesNotMatch(site, /#tx-sampleBtn[\s\S]{0,120}color:\s*var\(--soft\)/);
  assert.doesNotMatch(site, /#tx-sampleBtn::before \{ display: none \}/);
});

for (const [id, path, label] of [
  ["clean-audio", "/fan-noise", needs["clean-audio"].promised],
  ["clean-audio", "/clean-audio#example", needs["clean-audio"].promised],
  ["clean-audio", "/clean-audio", "Try a sample"],
  ["cutout", "/remove-background", needs.cutout.promised],
  ["upscale", "/upscale-small-image", needs.upscale.promised],
  ["upscale", "/upscale", "Try a sample"],
]) {
  test(`${path} labels the sample ${JSON.stringify(label)}`, (t) => {
    assert.equal(mount(t, id, origin + path).textContent, label);
  });
}

test("a task page fetches the homepage clip, not the generic sample", async (t) => {
  const asked = [];
  const prev = ["self", "top", "location"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  globalThis.__SITE_BUILD__ = true;
  Object.defineProperty(globalThis, "self", { configurable: true, value: globalThis });
  Object.defineProperty(globalThis, "top", { configurable: true, value: globalThis });
  t.mock.method(globalThis, "fetch", async (url) => {
    asked.push(String(url));
    return new Response("x", { headers: { "content-type": "audio/mpeg" } });
  });
  t.after(() => {
    delete globalThis.__SITE_BUILD__;
    for (const [name, desc] of prev) {
      if (desc) Object.defineProperty(globalThis, name, desc);
      else delete globalThis[name];
    }
  });
  const take = async (id, href) => {
    asked.length = 0;
    at(href);
    const files = await examples(id, { tool: { id }, signal: new AbortController().signal });
    return [asked.slice(), files[0].name];
  };
  assert.deepEqual(await take("clean-audio", origin + "/fan-noise"), [["/examples/original.mp3"], "original.mp3"]);
  assert.deepEqual(await take("clean-audio", origin + "/clean-audio#example"), [["/examples/original.mp3"], "original.mp3"]);
  assert.deepEqual(await take("clean-audio", origin + "/clean-audio"), [["/examples/street.m4a"], "street.m4a"]);
  assert.deepEqual(await take("cutout", origin + "/remove-background"), [["/examples/daisy.png"], "daisy.png"]);
  assert.deepEqual(await take("upscale", origin + "/upscale-small-image"), [["/examples/butterfly.png"], "butterfly.png"]);
  assert.deepEqual(await take("upscale", origin + "/upscale"), [["/examples/macaw.webp"], "macaw.webp"]);
});
