import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker/index.js";
import { SEARCH_PAGES, plainText } from "../src/search-pages.js";
import { SEARCH_PATHS, searchPageTool, searchPagesFor } from "../src/search-paths.js";
import { guides, renderGuide } from "../src/guides.js";
import { MAX_REMOVE_MUSIC_MINUTES, MAX_REMOVE_MUSIC_PHONE_MINUTES, MAX_VIDEO_MINUTES } from "../src/tools/limits.js";
import { websiteApps } from "../src/website.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { retiredTool } from "../src/tools/tool-names.js";

const legacyApps = { ...websiteApps };
const origin = "https://tooldrawer.app";
const ASSETS = {
  fetch(request) {
    assert.equal(new URL(request.url).pathname, "/install.html");
    return new Response(readFileSync(new URL("../public/install.html", import.meta.url)));
  },
};
const get = (path, init) => worker.fetch(new Request(origin + path, init), { ASSETS });
const attr = (html, re) => html.match(re)?.[1];

const liveIds = new Set(TOOLS_CATALOG.filter(tool => tool.status === "live").map(tool => tool.id));
const HIGH_INTENT = {
  "add-captions": "/add-captions-to-video",
  "edit-video": "/remove-pauses-from-video",
  "reframe-video": "/vertical-video-9-16",
  "find-moments": "/find-video-highlights",
  "identify-speakers": "/identify-speakers-in-audio",
  "remove-music": "/remove-music-from-video",
};

test("legacy task links still open their original tools", () => {
  assert.deepEqual(new Set(SEARCH_PAGES.map(page => page.tool)), new Set(Object.keys(legacyApps)));
  assert.equal(new Set(SEARCH_PAGES.map(p => p.path)).size, SEARCH_PAGES.length);
  assert.equal(new Set(SEARCH_PAGES.map(p => p.title)).size, SEARCH_PAGES.length);
  assert.equal(new Set(SEARCH_PAGES.map(p => p.description)).size, SEARCH_PAGES.length);
  assert.equal(new Set(SEARCH_PAGES.map(p => p.h1)).size, SEARCH_PAGES.length);
  for (const page of SEARCH_PAGES) {
    assert.ok(Object.hasOwn(legacyApps, page.tool), `${page.path} opens a website tool`);
    assert.ok(liveIds.has(page.tool), `${page.path} opens a live tool`);
    assert.equal(retiredTool(page.tool), null, `${page.path} must not open a retired tool`);
    assert.equal(retiredTool(page.path.slice(1)), null, `${page.path} must not reuse a retired id`);
    assert.equal(SEARCH_PATHS[page.path][0], page.tool);
    assert.equal(searchPageTool(page.path), page.tool);
    assert.equal(searchPageTool(page.path + "/"), page.tool);
    assert.ok(!Object.hasOwn(websiteApps, page.path.slice(1)), `${page.path} must not shadow a tool path`);
    assert.ok(page.title.length <= 70, `${page.path} title fits a result`);
    assert.ok(page.description.length <= 160, `${page.path} description fits a result`);
    // Two questions of their own. Every guide used to repeat the same account and setup questions.
    assert.ok(page.faq.length >= 2 && page.sections.length >= 2, page.path);
  }
  for (const id of Object.keys(websiteApps)) {
    assert.ok(searchPagesFor(id).length >= 2, `${id} needs more than one task page`);
  }
  for (const [id, path] of Object.entries(HIGH_INTENT)) {
    assert.equal(SEARCH_PATHS[path][0], id, path);
    assert.ok(SEARCH_PAGES.some(page => page.path === path && page.tool === id), path);
  }
  assert.equal(searchPageTool("/voice"), undefined);
  assert.equal(searchPageTool("/constructor"), undefined);
  assert.equal(searchPageTool("/redact"), undefined);
});

test("page data is plain text", () => {
  for (const data of [SEARCH_PAGES, guides]) {
    const escaped = JSON.stringify(data).match(/.{0,40}&(?:amp|lt|gt|quot|#\d+);.{0,20}/)?.[0];
    assert.equal(escaped, undefined, "write plain text, the renderer escapes it");
  }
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
    assert.match(res.headers.get("link"), new RegExp(`^<${origin}${page.path}>; rel="canonical"`));
    const html = await res.text();
    assert.doesNotMatch(html, /\]\(\//, page.path + " shows an unrendered link");

    assert.equal(attr(html, /<title>([^<]*)<\/title>/), page.title.replaceAll("&", "&amp;"));
    assert.equal((html.match(/<title>/g) || []).length, 1);
    assert.equal(attr(html, /<meta name="description" content="([^"]*)"/).replaceAll("&#39;", "'"), page.description);
    assert.equal((html.match(/rel="canonical"/g) || []).length, 1);
    assert.equal(attr(html, /<link rel="canonical" href="([^"]*)"/), origin + page.path);
    assert.equal(attr(html, /<meta property="og:url" content="([^"]*)"/), origin + page.path);
    assert.equal(attr(html, /<meta property="og:title" content="([^"]*)"/), page.title.replaceAll("&", "&amp;"));
    assert.equal(attr(html, /<meta property="og:description" content="([^"]*)"/).replaceAll("&#39;", "'"), page.description);
    assert.equal(attr(html, /<meta property="og:type" content="([^"]*)"/), "website");
    assert.equal(attr(html, /<meta name="twitter:title" content="([^"]*)"/), page.title.replaceAll("&", "&amp;"));
    assert.equal(attr(html, /<meta name="twitter:description" content="([^"]*)"/).replaceAll("&#39;", "'"), page.description);
    assert.ok(html.includes(`<link rel="alternate" type="text/markdown" href="${origin}${page.path}.md"`));
    assert.ok(res.headers.get("link").includes(`<${page.path}.md>; rel="alternate"; type="text/markdown"`));
    assert.equal(res.headers.get("vary"), "Accept");

    // Search headline first, then the app, the tool's guide and the task notes.
    assert.ok(html.includes(`<header class="sp-hero" id="search-hero" data-search-page="${page.tool}"><h1>${page.h1}</h1>`));
    const order = ['id="search-hero"', 'class="intro" id="intro"', 'id="tool-panels"', `<section id="tool-guide" data-tool="${page.tool}" hidden></section>`, `<article id="search-page" data-search-page="${page.tool}"`];
    const at = order.map(marker => html.indexOf(marker));
    assert.ok(at.every(i => i !== -1), page.path + " has every part");
    assert.deepEqual([...at].sort((a, b) => a - b), at, page.path + " parts in order");
    assert.ok(html.includes('<body class="standalone">'));
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, page.path + " has one h1");
    const label = legacyApps[page.tool].replaceAll("&", "&amp;");
    assert.match(html, new RegExp(`<h2 aria-label="${label}"><button [^>]*id="toolSwitch"`), page.path + " switcher heading is an h2");
    assert.ok(html.includes(`aria-label="Switch tool. ${label} is open."`));
    for (const { h } of page.sections) assert.ok(html.includes(`<h2>${h}</h2>`), h);
    // Legacy links continue to work, but are omitted from search.
    assert.ok(!html.includes(`<a href="${page.path}">`), page.path + " does not link to itself");
    assert.equal(res.headers.get("x-robots-tag"), null);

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

test("a guide whose tool cannot give the answer puts the steps that can above it", async () => {
  const html = await (await get("/local-subtitles")).text();
  const at = ['id="search-hero"', 'id="search-first"', "<h2>Make the file</h2>", "--format", 'id="tool-panels"', 'id="search-page"', "<h2>What an SRT file looks like</h2>"].map(part => html.indexOf(part, html.indexOf("<body")));
  assert.ok(at.every(i => i > 0));
  assert.deepEqual([...at].sort((a, b) => a - b), at);
  assert.equal(html.split("<h2>Make the file</h2>").length, 2);
  for (const { path, answerFirst } of SEARCH_PAGES) {
    if (!answerFirst) assert.ok(!(await (await get(path)).text()).includes("search-first"), path);
  }
});

test("task pages escape and follow the request origin", async () => {
  const other = "https://preview.example";
  const html = await (await worker.fetch(new Request(other + "/free-transcription"), {})).text();
  assert.equal(attr(html, /<link rel="canonical" href="([^"]*)"/), other + "/free-transcription");
  const voice = await (await worker.fetch(new Request(other + "/voice"), {})).text();
  assert.equal(attr(voice, /<link rel="canonical" href="([^"]*)"/), other + "/voice");
});

test("the machine-readable indexes list every guide, and the noindex tools page does not", async () => {
  const sitemap = await (await get("/sitemap.xml")).text();
  const llms = await (await get("/llms.txt")).text();
  const directory = await (await get("/tools.json")).json();
  const tools = await (await get("/tools")).text();
  for (const page of SEARCH_PAGES) {
    assert.ok(sitemap.includes(`<loc>${origin}${page.path}</loc>`), page.path);
    assert.ok(llms.includes(`- [${page.h1}](${origin}${page.path}): ${page.description}`), page.path);
    const entry = directory.tools.find(tool => tool.id === page.tool);
    assert.ok(entry.taskPages.some(task => task.url === origin + page.path && task.title === page.h1 && task.guideUrl === origin + page.path + ".md"), page.path);
    assert.ok(!tools.includes(`<a href="${page.path}">${SEARCH_PATHS[page.path][1]}</a>`), page.path);
  }
  assert.equal(directory.tools.find(tool => tool.id === "redact"), undefined);
  for (const id of Object.keys(websiteApps)) {
    const tool = TOOLS_CATALOG.find(entry => entry.id === id);
    assert.ok(tool && tool.status === "live", id);
    const entry = directory.tools.find(item => item.id === id);
    assert.ok(entry, `/tools.json missing ${id}`);
    assert.equal(entry.mcpToolName, tool.mcpToolName);
  }
});

test("the noindex tools directory lists every live website tool and complete share tags", async () => {
  const res = await get("/tools");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-robots-tag"), "noindex");
  const html = await res.text();
  assert.equal(attr(html, /<title>([^<]*)<\/title>/), "All tools | ToolDrawer");
  assert.equal(attr(html, /<link rel="canonical" href="([^"]*)"/), origin + "/tools");
  assert.equal(attr(html, /<meta property="og:url" content="([^"]*)"/), origin + "/tools");
  assert.equal(attr(html, /<meta property="og:title" content="([^"]*)"/), "All tools | ToolDrawer");
  assert.equal(attr(html, /<meta property="og:type" content="([^"]*)"/), "website");
  assert.equal(attr(html, /<meta name="twitter:title" content="([^"]*)"/), "All tools | ToolDrawer");
  assert.equal(attr(html, /<meta property="og:description" content="([^"]*)"/), "Browse 11 free tools for audio, images and video. Pick a tool and open it in your browser.");
  assert.equal(attr(html, /<meta name="twitter:description" content="([^"]*)"/), "Browse 11 free tools for audio, images and video. Pick a tool and open it in your browser.");
  assert.match(html, /Browse 11 free tools for audio, images and video/);
  for (const [id, name] of Object.entries(websiteApps)) {
    assert.ok(html.includes(`data-tool="${id}"`), id);
    assert.ok(html.includes(`href="/${id}"`), id);
    assert.ok(html.includes(`<h2>${name.replaceAll("&", "&amp;")}</h2>`), name);
  }
  for (const id of ["redact", "ocr", "youtube", "caption", "audiobook"]) {
    assert.ok(!html.includes(`data-tool="${id}"`), id);
  }
});

test("llms-install.md names every live hosted call and no retired tool ids", () => {
  const install = readFileSync(new URL("../llms-install.md", import.meta.url), "utf8");
  assert.match(install, /eleven live tools/);
  for (const id of Object.keys(websiteApps)) {
    const tool = TOOLS_CATALOG.find(entry => entry.id === id);
    assert.ok(install.includes("`" + tool.mcpToolName + "`"), tool.mcpToolName);
    assert.ok(install.includes("https://tooldrawer.app/" + id), id);
  }
  assert.ok(install.includes("`find_tool`") && install.includes("`open_tool`"));
  assert.doesNotMatch(install, /`redact`|`ocr`|`youtube_transcript`|\/redact|\/ocr\b/);
});

// Static HTML is served by the asset layer before requests reach the Worker.
const indexedPage = path => ["/local-model-benchmarks.html", "/local-models.html"].includes(path)
  ? new Response(readFileSync(new URL("../public" + path, import.meta.url)), { headers: { "content-type": "text/html" } })
  : get(path);

const links = html => [...html.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g)].map(m => new URL(m[1].replaceAll("&amp;", "&"), origin))
  .filter(url => url.origin === origin).map(url => url.pathname);

test("guides give the limits that apply before choosing a recording or passing it to another tool", () => {
  const music = SEARCH_PAGES.find(page => page.path === "/remove-background-music");
  assert.match(music.lede, new RegExp(`${MAX_REMOVE_MUSIC_PHONE_MINUTES} minutes on phones and tablets or ${MAX_REMOVE_MUSIC_MINUTES} minutes on desktop`));
  const video = SEARCH_PAGES.find(page => page.path === "/video-dialogue");
  const captionStep = video.sections.find(s => s.after?.includes("](/add-captions)")).after;
  assert.ok(captionStep.includes(`${MAX_VIDEO_MINUTES} minutes`));
  assert.match(captionStep, /English/);
  assert.match(captionStep, /desktop Chrome/);
});

test("keeping the full width explains how to carry the layout past the selected section", () => {
  const task = SEARCH_PAGES.find(page => page.path === "/vertical-video-9-16");
  const steps = task.sections.flatMap(section => section.steps ?? []).join(" ");
  assert.match(task.lede, /Whole picture.*Apply to all/);
  assert.match(steps, /Whole picture.*section.*Apply to all.*Save video/);
  const guide = guides["reframe-video"];
  assert.match(guide.steps.join(" "), /narrow window.*Framing/);
  assert.match(guide.answer, /Whole picture.*Apply to all/);
});

// Each tool page lists its own guides, collapsed. Before that, 32 of 40 sitemap pages had no link from the site.
test("every sitemap page can be reached by following links from the homepage", async () => {
  const xml = await (await get("/sitemap.xml")).text();
  const wanted = [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map(m => new URL(m[1]).pathname);
  const seen = new Set(["/"]);
  for (const path of seen) {
    if (/\.\w+$/.test(path) && !path.endsWith(".html")) continue;
    const res = await indexedPage(path);
    if (res.status !== 200 || !/^text\/html/.test(res.headers.get("content-type")) || res.headers.get("x-robots-tag") === "noindex") continue;
    for (const link of links(await res.text())) seen.add(link);
  }
  assert.deepEqual(wanted.filter(path => !seen.has(path)), []);
  for (const page of SEARCH_PAGES) assert.ok(renderGuide(page.tool).includes(`<a href="${page.path}"`), page.path);
});

// 5-word sequences that appear on no other guide. The templated guides had 36% to 43%.
test("each guide is mostly its own text", () => {
  const text = page => [page.lede, ...page.sections.flatMap(({ h, p = [], steps = [], list = [], code = "", after = "" }) => [h, ...p, ...steps, ...list, code, after]),
    ...page.faq.flatMap(({ q, a }) => [q, a])].map(plainText).join(" ").toLowerCase().match(/[a-z0-9']+/g);
  const grams = new Map(SEARCH_PAGES.map(page => {
    const words = text(page);
    return [page.path, new Set(words.slice(4).map((_, i) => words.slice(i, i + 5).join(" ")))];
  }));
  const uses = new Map();
  for (const set of grams.values()) for (const gram of set) uses.set(gram, (uses.get(gram) || 0) + 1);
  for (const [path, set] of grams) {
    const own = [...set].filter(gram => uses.get(gram) === 1).length / set.size;
    assert.ok(own >= .8, `${path}: only ${Math.round(own * 100)}% of its text is its own`);
  }
});

// People paste these into an interactive shell, where "!" inside double quotes is history expansion.
test("the shell commands in the guides work when pasted", () => {
  const codeOf = path => SEARCH_PAGES.find(page => page.path === path).sections.flatMap(({ code }) => code || []);
  for (const page of SEARCH_PAGES) for (const code of codeOf(page.path))
    assert.doesNotMatch(code.replace(/'[^']*'/g, ""), /!/, page.path);
  const dir = mkdtempSync(join(tmpdir(), "td-guides-"));
  const run = script => execFileSync("bash", ["-c", script], { cwd: dir, encoding: "utf8" });
  try {
    writeFileSync(join(dir, "meeting.txt"), "The room is booked. I will send the file by Friday. Good. Then I'll update the budget.\n" +
      "A taxi will be ready. Hi William! We’ll book a room. I willfully declined. The well is full.\n");
    const promises = codeOf("/meeting-action-items").find(code => code.startsWith("grep"));
    const matches = " I will send the file by Friday.\n Then I'll update the budget.\n We’ll book a room.\n";
    assert.equal(run(promises), matches);
    assert.equal(run("export LC_ALL=C\n" + promises), matches);
    // The sample list has no newline after its last card, as many editors save it.
    const [cards, loop] = codeOf("/audio-flashcards");
    writeFileSync(join(dir, "cards.csv"), cards);
    assert.equal(run(`npx() { printf '%s|%s\\n' "$4" "$6"; }\n${loop}`),
      "Which planet has rings?|rings-question.wav\nSaturn.|rings-answer.wav\n");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("every indexed page has JSON-LD that parses and names one publisher", async () => {
  const xml = await (await get("/sitemap.xml")).text();
  for (const [, url] of xml.matchAll(/<loc>(.*?)<\/loc>/g)) {
    const path = new URL(url).pathname;
    if (["/install", "/support", "/local-model-benchmarks.html"].includes(path)) continue;
    const html = await (await indexedPage(path)).text();
    const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => JSON.parse(m[1]));
    assert.equal(blocks.length, 1, path);
    const nodes = blocks[0]["@graph"] || blocks;
    const owner = nodes.find(node => node.publisher)?.publisher;
    assert.equal(owner?.["@id"], origin + "/#organization", path);
    const app = nodes.find(node => node["@type"] === "WebApplication");
    if (app) assert.ok(app.featureList.some(fact => fact.startsWith("Limits: ")) && app.isAccessibleForFree, path);
    const org = nodes.find(node => node["@type"] === "Organization");
    assert.equal(Boolean(org), path === "/", path + " is the only page with the full organization");
    if (org) assert.deepEqual(org.sameAs, ["https://github.com/r3dbars/tooldrawer", "https://www.npmjs.com/package/tooldrawer"]);
  }
});

test("a browser gets a small 404 page and other clients keep the short reply", async () => {
  const html = await get("/redact", { headers: { accept: "text/html,application/xhtml+xml" } });
  assert.equal(html.status, 404);
  assert.match(html.headers.get("content-type"), /^text\/html/);
  assert.equal(html.headers.get("vary"), "Accept");
  assert.ok(html.headers.get("content-security-policy"));
  const body = await html.text();
  assert.ok(body.includes("ToolDrawer no longer has Redact."));
  assert.ok(body.includes('<meta name="robots" content="noindex">') && !body.includes('rel="canonical"'));
  assert.deepEqual(Object.keys(websiteApps).filter(id => !body.includes(`<a href="/${id}">`)), []);
  assert.match(await (await get("/youtube-transcript", { headers: { accept: "text/html" } })).text(), /no longer has YouTube Transcript/);
  const unknown = await (await get("/<b>nope", { headers: { accept: "text/html" } })).text();
  assert.ok(!unknown.includes("nope") && unknown.includes("The address may be mistyped, or the page may have moved."));
  // The whole row opens the tool, not only its name.
  assert.match(unknown, /<li><a href="\/voice"><img src="\/art\/tools\/voice\.svg\?v=2"[^>]*><span><strong>Text to Speech<\/strong> [^<]+<\/span><\/a><\/li>/);
  for (const accept of [undefined, "*/*", "application/json"]) {
    const plain = await get("/redact", accept ? { headers: { accept } } : undefined);
    assert.equal(plain.status, 404);
    assert.match(await plain.text(), /^Not Found\. See https:\/\/tooldrawer\.app\/llms\.txt [^\n]*$/);
  }
  const head = await get("/redact", { method: "HEAD", headers: { accept: "text/html" } });
  assert.equal(head.status, 404);
  assert.equal(await head.text(), "");
});

test("the benchmark page opens without its file extension", async () => {
  const res = await get("/local-model-benchmarks");
  assert.equal(res.status, 308);
  assert.equal(res.headers.get("location"), origin + "/local-model-benchmarks.html");
});

test("the small image page explains all three limits before the picker", async () => {
  const page = SEARCH_PAGES.find(p => p.path === "/upscale-small-image");
  assert.equal(page.tool, "upscale");
  const html = await (await get(page.path)).text();
  const hero = html.split('id="search-hero"')[1].split("</header>")[0];
  for (const limit of ["600,000 pixels", "1,024 pixels per side", "12 MB"]) assert.ok(hero.includes(limit), limit);
  assert.ok(html.includes("saves as a JPG"));
  assert.ok(html.includes("Export width"));
});

test("audio and image guides describe the checks and exports available in the browser", async () => {
  for (const [path, details] of [
    ["/remove-background-noise", ["separate noise sample", "Shorten pauses", "original timing", "48 kHz recording. Stereo stays stereo.", "saves one channel"]],
    ["/free-transcription", ["Short clips may have no timestamps", "Save TXT", "play the original"]],
    ["/upscale", ["Export width", "2×", "4×", "saves as a JPG"]],
  ]) {
    for (const suffix of ["", ".md"]) {
      const content = await (await get(path + suffix)).text();
      for (const detail of details) assert.ok(content.includes(detail), path + suffix + " explains " + detail);
    }
  }
});

test("each tool's main search page has a worked example in the initial HTML with a direct sample link", async () => {
  for (const [path, tool, check] of [
    ["/remove-background-noise", "clean-audio", "Save clean WAV"],
    ["/remove-background", "cutout", "Save transparent PNG"],
    ["/free-transcription", "transcribe", "TXT file"],
    ["/free-text-to-speech", "voice", "red radio"],
    ["/upscale-small-image", "upscale", "960 × 640 pixels"],
    ["/remove-filler-words", "edit-video", "Save video"],
  ]) {
    const article = (await (await get(path)).text()).split('<article id="search-page"')[1].split("</article>")[0];
    const example = article.match(/<ol>([\s\S]*?)<\/ol>/)?.[1];
    assert.match(example ?? "", /<a href="#tool-panels">in the tool above<\/a>/i, path);
    assert.ok(!example.includes(`href="/${tool}`), path + " sends people to a second copy of the tool");
    assert.ok((await (await get(path + ".md")).text()).includes(`](${origin}/${tool}#example)`), path + " Markdown keeps the full link");
    assert.ok(example.includes(check), path);
    assert.equal((await get("/" + tool)).status, 200);
  }
});

test("every task guide negotiates the same Markdown it serves on .md", async () => {
  const index = await (await get("/llms.txt")).text();
  for (const page of SEARCH_PAGES) {
    const path = page.path;
    assert.ok(index.includes(`[Markdown](${origin}${path}.md)`), path);
    const direct = await get(path + ".md", { headers: { accept: "text/html" } });
    const negotiated = await get(path, { headers: { accept: "text/html;q=.2, text/markdown" } });
    for (const response of [direct, negotiated]) {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "text/markdown; charset=utf-8");
      assert.equal(response.headers.get("link"), `<${origin}${path}>; rel="canonical"`);
      assert.equal(response.headers.get("access-control-allow-origin"), "*");
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    }
    assert.equal(direct.headers.get("x-robots-tag"), "noindex");
    assert.equal(direct.headers.get("cache-control"), "public, max-age=300");
    assert.equal(negotiated.headers.get("vary"), "Accept");
    assert.equal(negotiated.headers.get("cache-control"), "no-store");
    assert.equal(negotiated.headers.has("x-robots-tag"), false);
    const md = await direct.text();
    assert.equal(await negotiated.text(), md);
    assert.ok(md.startsWith("# " + page.h1 + "\n\n" + page.lede), path);
    assert.doesNotMatch(md, /<!doctype|<html|<script|\]\(\//i);
    assert.ok(md.includes(`](${origin}${path})`));
    assert.ok(md.includes(`](${origin}/${page.tool}.md)`));
    const absolute = text => text.replaceAll("](/", "](" + origin + "/");
    for (const section of page.sections) {
      assert.ok(md.includes("## " + section.h));
      for (const [i, step] of (section.steps || []).entries()) {
        assert.ok(md.includes(`${i + 1}. ${absolute(step)}`), path);
      }
      for (const text of [...(section.p ?? []), ...(section.list ?? []), section.after].filter(Boolean))
        assert.ok(md.includes(absolute(text)), path + " " + section.h);
      if (section.code) assert.ok(md.includes("\n" + section.code + "\n"), path + " code");
    }
    for (const { q, a } of page.faq) assert.ok(md.includes("### " + q + "\n\n" + absolute(a)), path + " " + q);
    for (const related of page.related) assert.ok(md.includes(`](${origin}${related})`));
    for (const url of [path, path + ".md"]) {
      const head = await get(url, { method: "HEAD", headers: { accept: "text/markdown" } });
      assert.equal(head.headers.get("content-type"), direct.headers.get("content-type"));
      assert.equal(await head.text(), "");
    }
    const tie = await get(path, { headers: { accept: "text/html, text/markdown" } });
    assert.match(tie.headers.get("content-type"), /^text\/html/);
  }
  assert.equal((await get("/free-transcription.md.md")).status, 404);
});

test("task Markdown uses the request origin for samples, links and constraints", async () => {
  const site = "https://preview.example";
  for (const [path, limit] of [
    ["/remove-background-noise", "2 hours"],
    ["/free-transcription", "500 MB"],
    ["/upscale-small-image", "600,000 pixels"],
    ["/remove-background", "4,096 pixels"],
    ["/free-text-to-speech", "English"],
    ["/ai-voiceover", "English"],
  ]) {
    const response = await worker.fetch(new Request(site + path + ".md?source=test"), {});
    const md = await response.text();
    assert.ok(md.includes(limit), path);
    assert.ok(!md.includes(origin));
    assert.equal(response.headers.get("link"), `<${site}${path}>; rel="canonical"`);
    for (const [, url] of md.matchAll(/\]\(([^)]+)\)/g)) assert.ok(url.startsWith(site + "/"), url);
    if (path === "/free-text-to-speech") assert.ok(md.includes("](https://preview.example/privacy)"));
    if (path === "/remove-background-noise") {
      assert.ok(md.includes("](https://preview.example/clean-audio#example)"));
    }
  }
});

test("task HTML revalidates independently of Markdown and uses the tool page policy", async () => {
  const html = await get("/free-transcription");
  const tag = html.headers.get("etag");
  assert.ok(tag);
  assert.equal(html.headers.get("cache-control"), "no-cache");
  assert.ok(html.headers.get("content-security-policy"));
  assert.ok(html.headers.get("strict-transport-security"));
  assert.equal((await get("/free-transcription", {headers: {"if-none-match": tag}})).status, 304);
  assert.equal((await get("/free-transcription", {headers: {"if-none-match": tag, accept: "text/markdown"}})).status, 200);
});

test("HTTP page loads consolidate directly to HTTPS and preserve query strings", async () => {
  for (const host of ["www.tooldrawer.app", "tooldrawer.app"]) {
    for (const method of ["HEAD", "GET"]) {
      const res = await worker.fetch(new Request("http://" + host + "/voice?a=1", {method}), {});
      assert.equal(res.status, 308);
      assert.equal(res.headers.get("location"), origin + "/voice?a=1");
    }
  }
  for (const path of ["/", "/voice", "/free-transcription"]) {
    for (const site of [origin, "http://localhost:8787"]) {
      const res = await worker.fetch(new Request(site+path), {});
      assert.ok(res.headers.get("link").startsWith("<"+site+path+'>; rel="canonical"'));
    }
  }
});

test("the documentation omits duplicate task links", async () => {
  const html = await (await get("/docs")).text();
  for (const path of Object.keys(SEARCH_PATHS)) assert.ok(!html.includes(`href="${path}"`), path);
});

test("the launch pages, tasks and benchmark appear in the sitemap, with other routes available by direct link", async () => {
  const shipped = ["/", "/voice", "/transcribe", "/cutout", "/clean-audio", "/upscale", "/edit-video", "/add-captions", "/reframe-video", "/find-moments", "/identify-speakers", "/remove-music"];
  const added = Object.keys(websiteApps).map(id => "/" + id).filter(path => !shipped.includes(path));
  const xml = await (await get("/sitemap.xml")).text();
  const listed = [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map(m => m[1].slice(origin.length));
  assert.deepEqual(listed.filter(path => !added.includes(path)), [...shipped, ...SEARCH_PAGES.map(p => p.path), "/install", "/support", "/local-model-benchmarks.html", "/local-models.html"]);
  for (const path of added) assert.equal(listed.filter(p => p === path).length, 1, path);
  const { tools } = await (await get("/tools.json")).json();
  const paths = tools.map(t => new URL(t.webUrl).pathname);
  for (const path of [...paths, ...SEARCH_PAGES.map(p => p.path), "/tools", "/docs", "/pro", "/privacy", "/terms", "/claude/home"]) {
    const res = await get(path, { method: "HEAD" });
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get("x-robots-tag"), listed.includes(path) ? null : "noindex", path);
  }
});

test("worked examples expose the same existing media in HTML and Markdown", async () => {
  const examples = SEARCH_PAGES.filter(page => JSON.stringify(page.sections).includes("](/examples/"));
  assert.deepEqual(new Set(examples.map(page => page.tool)), new Set(Object.keys(websiteApps)));
  for (const page of examples) {
    const html = await (await get(page.path)).text();
    const md = await (await get(page.path + ".md")).text();
    const files = [...html.matchAll(/href="(\/examples\/[^"]+)"/g)].map(match => match[1]);
    assert.ok(files.length, page.path);
    for (const file of files) {
      assert.ok(readFileSync(new URL("../public" + file, import.meta.url)).length);
      assert.ok(md.includes("](" + origin + file + ")"));
    }
  }
});

// Inspect the served body separately. Finding a limit inside the JSON-LD script
// alone says nothing about whether a person can read it.
const readable = html => html.replace(/<[^>]+>/g, "").replaceAll("&#39;", "'")
  .replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

test("tool and task facts agree in the article, Markdown and application schema", async () => {
  for (const path of [...Object.keys(websiteApps).map(id => "/" + id), ...Object.keys(SEARCH_PATHS)]) {
    const html = await (await get(path)).text();
    const md = await (await get(path + ".md")).text();
    const ld = JSON.parse(attr(html, /<script type="application\/ld\+json">([\s\S]*?)<\/script>/));
    const app = ld["@graph"]?.[1] ?? ld;
    // The page links the license file where Markdown and the schema spell out its address.
    const body = html.slice(html.indexOf("<body")).replace(/<a href="(\/licenses\/[^"]+)"[^>]*>Full notices<\/a>/g, "Full notices are at $1");
    const facts = [...body.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/gs)].map(([, label, value]) => [readable(label), readable(value)]);
    assert.ok(facts.some(([label]) => label === "Limits"), path);
    assert.deepEqual(app.featureList, facts.map(([label, value]) => label + ": " + value), path);
    for (const fact of app.featureList) assert.ok(md.includes("- " + fact), path + " " + fact);
    assert.equal(app.browserRequirements, Object.fromEntries(facts).Browser, path);
    assert.notEqual(app.operatingSystem, "Any modern web browser", path);
  }
});

test("task answers, tool link and script help are present before the app starts", async () => {
  for (const { path, tool } of SEARCH_PAGES) {
    const html = await (await get(path)).text();
    const [faq, app] = JSON.parse(attr(html, /<script type="application\/ld\+json">([\s\S]*?)<\/script>/))["@graph"];
    const article = attr(html, /<article id="search-page"[^>]*>([\s\S]*?)<\/article>/);
    const intro = attr(html, /id="search-hero"[^>]*><h1>.*?<\/h1><p>(.*?)<\/p>/);
    assert.equal(faq.description, readable(intro), path);
    assert.deepEqual([...article.matchAll(/<h3>(.*?)<\/h3><p>(.*?)<\/p>/gs)].map(([, q, a]) => [readable(q), readable(a)]),
      faq.mainEntity.map(q => [q.name, q.acceptedAnswer.text]), path);
    assert.equal(app.url, origin + "/" + tool);
    assert.ok(article.includes('href="/' + tool + '"'), path);
    assert.match(html, /<noscript><p class="js-notice">.*href="\/support"/, path);
    const md = await (await get(path + ".md")).text();
    const destinations = new Set();
    for (const [, href, label] of article.matchAll(/<a href="([^"]+)"[^>]*>(.*?)<\/a>/g)) {
      assert.ok(!destinations.has(href), path + " repeats " + href);
      destinations.add(href);
      // Markdown has no tool above, so it links the tool itself.
      if (href === "#tool-panels") {
        assert.ok(md.includes(`](${origin}/${tool}#example)`), path);
        continue;
      }
      // A license file is an address in the tool facts, not a Markdown link.
      const link = href.startsWith("/licenses/") ? `${label} are at ${href}` : `[${readable(label)}](${origin}${href})`;
      assert.ok(md.includes(link), path + " links " + href);
    }
  }
});

test("Workers preview robots, sitemap, HTML and alternate guides agree on the public URL", async () => {
  const preview = path => worker.fetch(new Request("https://preview.workers.dev" + path + "?td_probe=audit"), { ASSETS });
  const robots = await (await preview("/robots.txt")).text();
  assert.ok(robots.includes("Allow: /\n\nSitemap: " + origin + "/sitemap.xml"));
  const sitemap = await (await preview("/sitemap.xml")).text();
  assert.equal(sitemap, await (await get("/sitemap.xml")).text());
  const urls = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map(m => m[1]);
  assert.equal(new Set(urls).size, urls.length);
  for (const url of urls) {
    const path = new URL(url).pathname;
    assert.equal(url, origin + path);
    if (path.endsWith(".html")) continue; // Static assets bypass the Worker.
    const res = await preview(path);
    assert.equal(res.headers.get("x-robots-tag"), null, path);
    const html = await res.text();
    assert.equal(attr(html, /<link rel="canonical" href="(.*?)"/), url, path);
    if (!SEARCH_PATHS[path] && !websiteApps[path.slice(1)]) continue;
    assert.ok(res.headers.get("link").startsWith('<' + url + '>; rel="canonical"'), path);
    assert.equal(attr(html, /<link rel="alternate" type="text\/markdown" href="(.*?)"/), url + ".md", path);
    const md = await preview(path + ".md");
    assert.equal(md.headers.get("link"), '<' + url + '>; rel="canonical"', path);
    assert.equal(md.headers.get("x-robots-tag"), "noindex", path);
  }
});

test("the loopback preview advertises no nonexistent guide or public entry", async () => {
  const path = "/generate-image";
  const local = "http://127.0.0.1:8787" + path;
  const preview = await worker.fetch(new Request(local + "?td_probe=audit", { headers: { "x-tooldrawer-flux": "local" } }), { FLUX_DEV: "1" });
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get("x-robots-tag"), "noindex");
  const links = preview.headers.get("link");
  assert.ok(links.startsWith('<' + local + '>; rel="canonical"'));
  // The shared links name the public catalog, which leaves this page out (checked below).
  assert.doesNotMatch(links, /generate-image\.md|text\/markdown/);
  assert.doesNotMatch(await preview.text(), /generate-image\.md/);
  assert.equal((await get(path)).status, 404);
  assert.equal((await get(path + ".md")).status, 404);
  for (const index of ["/sitemap.xml", "/llms.txt", "/tools.json"]) {
    assert.ok(!(await (await get(index)).text()).includes(path), index);
  }
  assert.equal((await get("/voice-engine.html")).headers.get("x-robots-tag"), "noindex");
});

test("task copy promises only the files and searches each browser tool has", () => {
  const source = path => readFileSync(new URL("../src/tools/" + path, import.meta.url), "utf8");
  const copy = tool => JSON.stringify([guides[tool], ...SEARCH_PAGES.filter(page => page.tool === tool)]);
  // Remove Background Music saves WAV files only on the website.
  assert.doesNotMatch(source("remove-music.js"), /video\/(?:mp4|webm)/);
  assert.doesNotMatch(copy("remove-music"), /export WAV or video/i);
  // Speech to Text saves TXT, so no page may say its SRT, VTT or JSON can be attached.
  assert.doesNotMatch(source("transcribe.js"), /\.srt|\.vtt/);
  assert.doesNotMatch(copy("identify-speakers"), /(?:JSON|SRT|VTT)[^.]* from \[?Speech to Text|Transcribe the recording first in Speech to Text/);
  // Best moments also weighs loudness, and nothing here searches spoken words.
  assert.match(source("find-moments/core.js"), /High energy/);
  assert.doesNotMatch(copy("find-moments"), /hunt a phrase, type it|ranks what the picture does|search the same footage later without/);
});

test("the main task pages for the large tools state the length limit and the download", () => {
  for (const path of ["/find-video-moments", "/horizontal-to-vertical-video", "/word-by-word-captions", "/remove-background-music", "/who-is-speaking"]) {
    const page = JSON.stringify(SEARCH_PAGES.find(entry => entry.path === path));
    assert.match(page, /up to \d+ (?:minutes|MB)/, path + " limit");
    assert.match(page, /about \d+ MB/, path + " download");
  }
});
