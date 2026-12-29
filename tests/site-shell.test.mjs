// Every page around the tools has the same header, footer and colors.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { iconLinks, shareImage } from "../src/brand.js";
import { siteFooter, siteHeader, toolsFooter } from "../src/site-shell.js";
import { websiteCatalog } from "../src/worker/site-tools.js";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("the static pages carry the shared header, footer and styles", () => {
  for (const file of ["install.html", "local-models.html", "local-model-benchmarks.html"]) {
    const page = read("public/" + file);
    assert.equal(page.split(siteHeader).length, 2, file + " header: copy siteHeader from src/site-shell.js");
    assert.equal(page.split(siteFooter).length, 2, file + " footer: copy siteFooter from src/site-shell.js");
    assert.ok(page.includes('<link rel="stylesheet" href="/page/page.css">'), file + " styles");
    assert.ok(page.includes('<meta name="theme-color" content="#050506">'), file + " browser bar");
    for (const [, href] of iconLinks.matchAll(/href="([^"]+)"/g)) assert.ok(page.includes(`href="${href}"`), file + " " + href);
    assert.ok(!page.includes("share.jpg") || page.includes(shareImage), file + " link preview");
  }
});

test("the bottom row leads to the tools, except on the tools page itself", () => {
  assert.match(siteFooter, /<a href="\/tools">All tools<\/a>/);
  assert.doesNotMatch(toolsFooter, /\/tools/);
  assert.match(toolsFooter, />Home<.*>Help</);
});

test("every website tool has a link preview picture", () => {
  for (const { id } of websiteCatalog) {
    const file = new URL(`../public/art/share/${id}.png`, import.meta.url);
    assert.ok(existsSync(file), `run node scripts/render-brand.mjs to draw ${id}`);
    const png = readFileSync(file);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630], id);
  }
});
