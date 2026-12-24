// What a search engine reads from a running Worker: robots.txt, the sitemap, and each page's
// title, description, canonical address, heading and structured data.
//
//   node tests/search-smoke.mjs [origin]   default TOOLDRAWER_URL, else http://127.0.0.1:8787
import assert from "node:assert/strict";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { SEARCH_PATHS } from "../src/search-paths.js";
import { guardArgs } from "../scripts/args.mjs";

guardArgs(null, import.meta);
const base = new URL(process.argv[2] || process.env.TOOLDRAWER_URL || "http://127.0.0.1:8787");
const live = TOOLS_CATALOG.filter(tool => tool.status === "live");
assert.ok(live.length, "Expected live catalog tools");

function attributes(source) {
  const attrs = Object.create(null);
  for (const [, key, double, single, bare] of source.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    attrs[key.toLowerCase()] = double ?? single ?? bare ?? "";
  }
  return attrs;
}

function normalize(text) {
  return text.replace(/&(?:nbsp|#160|#x0*a0);/gi, " ").replace(/\s+/g, " ").trim();
}

// Check explicit hiding on the heading, its ancestors and its text in the server HTML.
// Computed styles and changes after hydration belong in browser QA.
function checkBody(body) {
  const stack = [];
  let headings = 0;
  let headingText = "";
  let guides = 0;
  for (const [token, closing, name, source] of body.matchAll(/<(\/?)([\w:-]+)\b((?:"[^"]*"|'[^']*'|[^'">])*)>|[^<]+/g)) {
    const parent = stack.at(-1);
    if (!name) {
      if (parent?.heading && !parent.hidden) headingText += token;
      continue;
    }
    const tag = name.toLowerCase();
    if (closing) {
      if (parent?.tag === tag) stack.pop();
      continue;
    }
    const attrs = attributes(source);
    if (attrs.id === "tool-guide") guides++;
    if (tag === "h1") headings++;
    if (/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(tag) || source.endsWith("/")) continue;
    const hidden = parent?.hidden || "hidden" in attrs || attrs["aria-hidden"] === "true" ||
      /(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*0(?:\s*!important)?\s*(?:;|$))/i.test(attrs.style);
    stack.push({ tag, hidden, heading: tag === "h1" || parent?.heading });
  }
  assert.equal(headings, 1, "Expected one h1");
  assert.ok(normalize(headingText), "Expected visible nonblank h1 text");
  assert.equal(guides, 1, "Expected one #tool-guide");
}

function checkStructuredData(blocks) {
  let found = false;
  function visit(node) {
    if (!node || typeof node !== "object") return;
    const types = [node["@type"]].flat();
    if (types.includes("WebApplication")) found = true;
    for (const type of types) assert.doesNotMatch(String(type), /^(?:AggregateRating|Rating|Review)$/i);
    for (const [key, value] of Object.entries(node)) {
      assert.doesNotMatch(key, /^(?:aggregateRating|ratingValue|ratingCount|reviewRating|reviewCount|review|reviews)$/i);
      visit(value);
    }
  }
  for (const block of blocks) visit(JSON.parse(block));
  assert.ok(found, "Expected WebApplication JSON-LD");
}

async function inspect(url, canonical) {
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  const blocks = [];
  const html = (await response.text()).replace(/<!--[\s\S]*?-->|<(script|style|template|noscript|textarea)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi,
    (_, tag, source, content) => {
      if (tag?.toLowerCase() === "script" && attributes(source).type?.toLowerCase() === "application/ld+json") blocks.push(content);
      return "";
    });
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? "";
  const meta = [...head.matchAll(/<meta\b([^>]*)>/gi)].map(match => attributes(match[1]));
  const links = [...head.matchAll(/<link\b([^>]*)>/gi)].map(match => attributes(match[1]));
  const titles = [...head.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/gi)];
  const descriptions = meta.filter(item => item.name === "description");
  assert.equal(titles.length, 1, "Expected one title");
  assert.equal(descriptions.length, 1, "Expected one meta description");
  const title = normalize(titles[0][1]);
  const description = normalize(descriptions[0].content ?? "");
  assert.ok(title && description, "Expected nonblank title and description");
  assert.deepEqual(links.filter(item => item.rel === "canonical").map(item => item.href), [canonical], "canonical");
  assert.deepEqual(meta.filter(item => item.property === "og:url").map(item => item.content), [canonical], "og:url");
  checkBody(html.match(/<body\b[\s\S]*?<\/body>/i)?.[0] ?? "");
  checkStructuredData(blocks);
  return { title, description };
}

async function discovery(path, type) {
  const response = await fetch(new URL(path, base), { redirect: "manual", signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200, path);
  assert.equal(response.headers.get("content-type")?.split(";")[0], type);
  return response.text();
}

const robots = await discovery("/robots.txt", "text/plain");
assert.ok(robots.includes("Sitemap: " + new URL("/sitemap.xml", base)));
for (const bot of ["Googlebot", "Bingbot", "OAI-SearchBot", "Claude-SearchBot", "Claude-User", "ChatGPT-User", "PerplexityBot", "Perplexity-User", "Applebot"]) {
  assert.ok(robots.includes("User-agent: " + bot + "\n"), bot);
}
const xml = await discovery("/sitemap.xml", "application/xml");
const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
const tasks = Object.keys(SEARCH_PATHS);
const toolPages = ["/voice", "/transcribe", "/cutout", "/clean-audio", "/upscale", "/edit-video", "/add-captions", "/reframe-video", "/find-moments", "/identify-speakers", "/remove-music"];
const pages = ["/", ...toolPages, ...tasks, "/install", "/support", "/local-model-benchmarks.html", "/local-models.html"];
assert.deepEqual(urls.sort(), pages.map(path => new URL(path, base).href).sort());
const benchmark = await discovery("/local-model-benchmarks.html", "text/html");
assert.ok(benchmark.includes("https://tooldrawer.app/local-model-benchmarks.html"));
// The December 21 benchmark article covers the five tools available that day.
for (const path of ["/voice", "/transcribe", "/cutout", "/clean-audio", "/upscale"])
  assert.ok(benchmark.includes('href="' + path + '"'));
const home = await discovery("/", "text/html");
const graph = JSON.parse(home.match(/<script type="application\/ld\+json">([\s\S]+?)<\/script>/)?.[1]);
const items = graph["@graph"].find(node => node["@type"] === "ItemList").itemListElement;
assert.deepEqual(items.map(item => item.url), toolPages.map(path => new URL(path, base).href));
assert.ok(home.includes('href="/tools.json"'));
console.log("Verified search crawler declarations, sitemap and homepage listing.");

const titles = new Set();
const descriptions = new Set();
for (const path of [...live.map(t => t.path), ...tasks]) {
  const canonical = new URL(path, base).href;
  let url = canonical;
  try {
    const original = await inspect(url, canonical);
    assert.ok(!titles.has(original.title), "Duplicate title");
    assert.ok(!descriptions.has(original.description), "Duplicate description");
    titles.add(original.title);
    descriptions.add(original.description);
    url += "?utm_source=smoke&utm_medium=test&gclid=123";
    assert.deepEqual(await inspect(url, canonical), original, "Tracking changed page metadata");
    console.log(`PASS ${path}`);
  } catch (error) {
    throw new Error(`${url}: ${error.message}`, { cause: error });
  }
}
console.log(`Search smoke passed for ${live.length} live tools and ${tasks.length} task pages with and without tracking parameters.`);
