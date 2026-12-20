import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker/index.js";
import { SEARCH_PAGES, plainText } from "../src/search-pages.js";
import { SEARCH_PATHS, searchPageTool, searchPagesFor } from "../src/search-paths.js";
import { renderGuide } from "../src/guides.js";
import { websiteApps } from "../src/website.js";

const origin = "https://tooldrawer.app";
const get = (path, init) => worker.fetch(new Request(origin + path, init), {});
const attr = (html, re) => html.match(re)?.[1];

test("each task page opens one of the six website tools under its own path", () => {
  assert.deepEqual(new Set(SEARCH_PAGES.map(page => page.tool)), new Set(Object.keys(websiteApps)));
  assert.equal(new Set(SEARCH_PAGES.map(p => p.path)).size, SEARCH_PAGES.length);
  for (const page of SEARCH_PAGES) {
    assert.ok(Object.hasOwn(websiteApps, page.tool), `${page.path} opens a website tool`);
    assert.equal(SEARCH_PATHS[page.path][0], page.tool);
    assert.equal(searchPageTool(page.path), page.tool);
    assert.equal(searchPageTool(page.path + "/"), page.tool);
    assert.ok(!Object.hasOwn(websiteApps, page.path.slice(1)), `${page.path} must not shadow a tool path`);
    assert.ok(page.title.length <= 70, `${page.path} title fits a result`);
    assert.ok(page.description.length <= 160, `${page.path} description fits a result`);
    assert.ok(page.faq.length >= 3 && page.sections.length >= 3);
  }
  assert.equal(searchPageTool("/voice"), undefined);
  assert.equal(searchPageTool("/constructor"), undefined);
});

test("task page copy links only to pages the site serves", async () => {
  const links = new Set();
  for (const page of SEARCH_PAGES) {
    page.related.forEach(path => links.add(path));
    const text = JSON.stringify([page.sections, page.faq]);
    for (const [, path] of text.matchAll(/\]\((\/[a-z0-9-]*)\)/g)) links.add(path);
  }
  for (const path of links) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get("content-type"), /^text\/html/, path);
  }
});

test("task pages render a self-canonical page with the working tool mounted", async () => {
  for (const page of SEARCH_PAGES) {
    const res = await get(page.path);
    assert.equal(res.status, 200, page.path);
    assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
    // The tool needs the same cross-origin isolation as its own page.
    assert.equal(res.headers.get("cross-origin-embedder-policy"), "require-corp");
    assert.equal(res.headers.get("cross-origin-opener-policy"), "same-origin");
    assert.match(res.headers.get("link"), new RegExp(`^<${page.path}>; rel="canonical"`));
    const html = await res.text();

    assert.equal(attr(html, /<title>([^<]*)<\/title>/), page.title.replaceAll("&", "&amp;"));
    assert.equal((html.match(/<title>/g) || []).length, 1);
    assert.equal(attr(html, /<meta name="description" content="([^"]*)"/).replaceAll("&#39;", "'"), page.description);
    assert.equal((html.match(/rel="canonical"/g) || []).length, 1);
    assert.equal(attr(html, /<link rel="canonical" href="([^"]*)"/), origin + page.path);
    assert.equal(attr(html, /<meta property="og:url" content="([^"]*)"/), origin + page.path);
    assert.ok(!html.includes('type="text/markdown"'), "no Markdown twin claimed for a task page");

    // Search headline first, then the app, the tool's guide and the task notes.
    assert.ok(html.includes(`<header class="sp-hero" id="search-hero" data-search-page="${page.tool}"><h1>${page.h1}</h1>`));
    const order = ['id="search-hero"', 'class="intro" id="intro"', 'id="tool-panels"', `<section id="tool-guide" data-tool="${page.tool}">`, `<article id="search-page" data-search-page="${page.tool}"`];
    const at = order.map(marker => html.indexOf(marker));
    assert.ok(at.every(i => i !== -1), page.path + " has every part");
    assert.deepEqual([...at].sort((a, b) => a - b), at, page.path + " parts in order");
    assert.ok(html.includes('<body class="standalone">'));
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, page.path + " has one h1");
    assert.ok(html.includes(`<h2>${websiteApps[page.tool]}</h2>`), page.path + " switcher heading is an h2");
    assert.ok(html.includes(`aria-label="Switch tool. ${websiteApps[page.tool]} is open."`));
    for (const { h } of page.sections) assert.ok(html.includes(`<h2>${h}</h2>`), h);
    // The guide keeps links to the tool's other task pages, never to itself.
    assert.ok(!html.includes(`<a href="${page.path}">`), page.path + " does not link to itself");
    for (const [path] of searchPagesFor(page.tool).filter(([path]) => path !== page.path)) assert.ok(html.includes(`<a href="${path}">`));

    const ld = JSON.parse(attr(html, /<script type="application\/ld\+json">([\s\S]*?)<\/script>/));
    const [faq, app] = ld["@graph"];
    assert.equal(faq["@type"], "FAQPage");
    assert.equal(faq.url, origin + page.path);
    assert.deepEqual(faq.mainEntity.map(q => q.name), page.faq.map(q => q.q));
    assert.deepEqual(faq.mainEntity.map(q => q.acceptedAnswer.text), page.faq.map(q => plainText(q.a)));
    assert.ok(faq.mainEntity.every(q => !/[[\]<]/.test(q.acceptedAnswer.text)), "answers are plain text");
    assert.equal(app["@type"], "WebApplication");
    assert.equal(faq.about["@id"], app["@id"]);
    for (const { q } of page.faq) assert.ok(html.includes(`<h3>${q}</h3>`), q);

    const head = await get(page.path, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
    const slash = await get(page.path + "/");
    assert.equal(slash.status, 308);
    assert.equal(slash.headers.get("location"), origin + page.path);
  }
});

test("task pages escape and follow the request origin", async () => {
  const other = "https://preview.example";
  const html = await (await worker.fetch(new Request(other + "/free-transcription"), {})).text();
  assert.equal(attr(html, /<link rel="canonical" href="([^"]*)"/), other + "/free-transcription");
  const voice = await (await worker.fetch(new Request(other + "/voice"), {})).text();
  assert.equal(attr(voice, /<link rel="canonical" href="([^"]*)"/), other + "/voice");
});

test("sitemap, llms.txt, tools.json and the tools page list the task pages", async () => {
  const sitemap = await (await get("/sitemap.xml")).text();
  const llms = await (await get("/llms.txt")).text();
  const directory = await (await get("/tools.json")).json();
  const tools = await (await get("/tools")).text();
  for (const page of SEARCH_PAGES) {
    assert.ok(sitemap.includes(`<loc>${origin}${page.path}</loc>`), page.path);
    assert.ok(llms.includes(`- [${page.h1}](${origin}${page.path}): ${page.description}`), page.path);
    const entry = directory.tools.find(tool => tool.id === page.tool);
    assert.ok(entry.taskPages.some(task => task.url === origin + page.path && task.title === page.h1), page.path);
    assert.ok(tools.includes(`<a href="${page.path}">${SEARCH_PATHS[page.path][1]}</a>`), page.path);
  }
  assert.equal(directory.tools.find(tool => tool.id === "redact")?.taskPages, undefined);
});

test("each tool guide links to its own task pages", () => {
  for (const page of SEARCH_PAGES) assert.ok(renderGuide(page.tool).includes(`<a href="${page.path}">`), page.path);
  assert.ok(!renderGuide("redact").includes('href="/free-'));
});

test("the small image page explains all three limits before the picker", async () => {
  const page = SEARCH_PAGES.find(p => p.path === "/upscale-small-image");
  assert.equal(page.tool, "upscale");
  const html = await (await get(page.path)).text();
  const hero = html.split('id="search-hero"')[1].split("</header>")[0];
  for (const limit of ["600,000 pixels", "1,024 pixels per side", "12 MB"]) assert.ok(hero.includes(limit), limit);
  assert.ok(html.includes("Save PNG"));
  assert.ok(html.includes("Export width"));
});
