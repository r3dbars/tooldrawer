import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { installDirectory } from "../src/ui/craft/directory.js";
import { siteTools, websiteCatalog } from "../src/worker/site-tools.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";

// Exercise the real page renderers without building browser assets or starting a Worker.
async function pages(flag) {
  const assets = `export const STATIC_ASSETS = {"/tools.js":{version:1},"/tools.css":{version:1}},
    SITE_TOOL_CHUNKS = {}, DESIGN = {home:{header:"",opening:"",styles:"",footer:"",gate:""}};`;
  const suffix = "?beta=" + String(flag);
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "./html.generated.js") {
        return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(assets) };
      }
      const result = next(specifier, context);
      if (specifier === "../website.js" && context.parentURL.endsWith(suffix)) result.url += suffix;
      return result;
    },
  });
  try {
    if (flag !== undefined) globalThis.__FLUX_BETA__ = flag;
    const { websiteApps } = await import("../src/website.js" + suffix);
    assert.deepEqual(Object.keys(websiteApps), siteTools.map(t => t.id));
    const { homepage } = await import("../src/worker/site.js" + suffix);
    const { renderToolsPage } = await import("../src/worker/tools-page.js" + suffix);
    if (flag) {
      for (const page of [homepage, renderToolsPage])
        assert.doesNotMatch(page("https://example.com", false), /generate-image|Image Generator/);
    }
    return [homepage("https://example.com"), renderToolsPage("https://example.com")];
  } finally {
    delete globalThis.__FLUX_BETA__;
    hook.deregister();
  }
}

test("only a beta build links to Image Generator, independently of published catalogs", async () => {
  const normal = await pages(undefined);
  assert.deepEqual(await pages(false), normal);
  for (const html of normal) assert.doesNotMatch(html, /generate-image|Image Generator/);
  const [home, tools] = await pages(true);
  assert.match(home, /<main[^>]*>[\s\S]*href="\/generate-image">Image Generator \(desktop beta\)<\/a>[\s\S]*<\/main>/);
  assert.match(tools, /href="\/generate-image" data-tool="generate-image" data-category="Images".*<h2>Image Generator<\/h2>.*Desktop beta/);
  assert.match(tools, new RegExp(`id="dirTotal">${siteTools.length + 1} tools`));
  assert.deepEqual([...tools.matchAll(/class="tool" href="([^"]+)"/g)].map(m => m[1]),
    [...siteTools.map(t => t.path), "/generate-image"]);
  for (const list of [websiteCatalog, siteTools, TOOLS_CATALOG]) assert.ok(!list.some(t => t.id === "generate-image"));
});

test("directory Enter opens the beta before and after intent loads, preserving existing jobs", async t => {
  const [, html] = await pages(true);
  let opened;
  const cards = [...html.matchAll(/<a class="tool" ([^>]+)>.*?<h2>(.*?)<\/h2><p>(.*?)<\/p>/g)].map(([, attrs, name, tagline]) => ({
    dataset: { tool: attrs.match(/data-tool="([^"]+)"/)[1], category: attrs.match(/data-category="([^"]+)"/)[1],
      dirBeta: attrs.match(/data-dir-beta="([^"]+)"/)?.[1] },
    querySelector: tag => ({ textContent: tag === "h2" ? name : tagline }),
    classList: { toggle() {}, remove() {} },
    click() { opened = this.dataset.tool; },
  }));
  const events = {};
  const tools = { querySelectorAll: () => cards, appendChild() {}, addEventListener() {} };
  const dirSearch = { value: "", addEventListener(type, fn) { events[type] = fn; } };
  globalThis.document = {
    getElementById: id => ({ tools, dirSearch })[id],
    createDocumentFragment: () => ({ appendChild() {} }),
    addEventListener() {},
  };
  t.after(() => { delete globalThis.document; });
  installDirectory();
  function enter(query, expected) {
    opened = undefined;
    dirSearch.value = query;
    events.input();
    events.keydown({ key: "Enter", preventDefault() {} });
    assert.equal(opened, expected);
  }
  enter("generate an image", "generate-image");
  await import("../src/tools/intent.js");
  await new Promise(resolve => setImmediate(resolve));
  enter("Image Generator", "generate-image");
  enter("text-to-image", "generate-image");
  enter("image upscaler", "upscale");
  enter("generate-image.png", undefined);
});
