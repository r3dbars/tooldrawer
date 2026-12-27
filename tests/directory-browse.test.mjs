import test from "node:test";
import assert from "node:assert/strict";
import { categoriesFor, expandTitleMatches, quickMatch, toolMatchesCategory } from "../src/tools/categories.js";
import { websiteArt } from "../src/website.js";
import { siteTools, toolIllustration } from "../src/worker/site-tools.js";
import { renderToolsPage } from "../src/worker/tools-page.js";

test("expandTitleMatches keeps ranked matches first and appends literal title matches", () => {
  const voice = siteTools.find((t) => t.id === "voice");
  const expanded = expandTitleMatches("speech", [voice], siteTools);
  assert.deepEqual(expanded.map((t) => t.id), ["voice", "transcribe"]);
  assert.deepEqual(expandTitleMatches("remove hiss", [siteTools.find((t) => t.id === "clean-audio")], siteTools).map((t) => t.id), ["clean-audio"]);
});

test("categoriesFor derives steady live categories and surfaces new categories automatically", () => {
  // The shipped three lead. A new tool can bring its own.
  const shipped = ["audio", "images", "video"];
  const added = [...new Set(siteTools.map((t) => t.category.toLowerCase()))].filter((id) => !shipped.includes(id));
  const current = categoriesFor(siteTools);
  assert.deepEqual(
    current.map((c) => c.id),
    ["all", "audio", "images", "video", ...added],
  );
  assert.equal(current[0].count, siteTools.length);

  const scaled = [
    ...siteTools,
    { id: "summarize-notes", category: "Text", name: "Summarize Notes" },
    { id: "extract-tables", category: "Documents", name: "Extract Tables" },
    { id: "midi-notes", category: "Music", name: "MIDI Notes" },
  ];
  const cats = categoriesFor(scaled);
  assert.deepEqual(
    cats.map((c) => c.id),
    ["all", ...shipped, ...new Set([...added, "text", "documents", "music"])],
  );
  assert.equal(cats.find((c) => c.id === "text").count, siteTools.filter((t) => t.category === "Text").length + 1);
  assert.equal(cats.find((c) => c.id === "music").label, "Music");
  assert.equal(toolMatchesCategory({ category: "Text", tags: [] }, "text"), true);
  assert.equal(toolMatchesCategory({ category: "Text", tags: [] }, "audio"), false);
});

test("quickMatch ranks title and job matches before remaining tools", () => {
  const res = quickMatch("background noise", siteTools);
  assert.equal(res.tools[0].id, "clean-audio");
  assert.equal(res.matched, 1);
  assert.equal(res.message, "");

  const miss = quickMatch("zqxj-nonexistent", siteTools);
  assert.equal(miss.matched, 0);
  assert.equal(miss.tools.length, siteTools.length);
  assert.equal(miss.message, "No clear match for this request.");
});

test("artwork helpers keep above-the-fold images eager and lazy-load off-screen rows", () => {
  assert.match(websiteArt("voice"), /loading="lazy" decoding="async"/);
  assert.doesNotMatch(websiteArt("voice", { lazy: false }), /loading="lazy"/);
  for (const { id } of siteTools) assert.ok(toolIllustration(id).includes(`src="/art/tools/${id}.svg?v=2"`));
  assert.doesNotMatch(toolIllustration("voice"), /loading="lazy"/);
  assert.match(toolIllustration("voice", { lazy: true }), /loading="lazy" decoding="async"/);
});

test("/tools SSR preserves direct links, hides JS-only controls in noscript, and lazy-loads below-the-fold art", () => {
  const html = renderToolsPage("https://tooldrawer.app");
  const cards = [...html.matchAll(/<a class="tool" href="(\/[^"]+)" data-tool="([^"]+)"/g)];
  assert.equal(cards.length, siteTools.length);
  assert.deepEqual(cards.map((m) => m[2]), siteTools.map((t) => t.id));
  assert.match(html, /<noscript><style>\.dir-controls\{display:none!important\}<\/style><\/noscript>/);
  assert.match(html, /id="dirSearch"/);
  assert.equal(html.includes('data-dir-cat="all"'), siteTools.length >= 25);
  const lazyCount = (html.match(/loading="lazy"/g) || []).length;
  assert.equal(lazyCount, Math.max(0, siteTools.length - 8));
});
