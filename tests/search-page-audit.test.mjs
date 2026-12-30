// After build:ui, run node --test tests/search-page-audit.test.mjs. Exercise
// public routes in process, including Markdown and the static asset layer.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { directoryIds } from "../src/edition.js";
import { guides, guideFacts } from "../src/guides.js";
import { SEARCH_PAGES, inToolAbove, plainText } from "../src/search-pages.js";
import { SEARCH_PATHS } from "../src/search-paths.js";
import { imageGenerator } from "../src/tools/image-generator-meta.js";
import { websiteApps } from "../src/website.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import worker from "../src/worker/index.js";
import { publicAssets } from "./build-output.mjs";

const origin = "https://tooldrawer.app";
const live = TOOLS_CATALOG.filter(tool => tool.status === "live");
const pages = [
  ...live.map(({ id, path }) => ({ path, id })),
  ...SEARCH_PAGES.map(task => ({ path: task.path, id: task.tool, task })),
];

// Classify every other HTML destination explicitly. The install asset is an
// alias of /install. The speech engine is a frame, not a search destination.
const indexed = ["/", "/support", "/install", "/local-models.html", "/local-model-benchmarks.html"];
const unlisted = ["/tools", "/docs", "/pro", "/privacy", "/terms", ...["home", ...directoryIds].map(id => "/claude/" + id)];
const aliases = { "/install.html": "/install", "/privacy": "/support", "/terms": "/support" };
const frame = "/voice-engine.html";
const staticPaths = readdirSync(new URL("../public/", import.meta.url), { recursive: true })
  .filter(file => /\.html?$/i.test(file)).map(file => "/" + file.replaceAll("\\", "/"));
const nonTools = [...indexed, ...unlisted, "/install.html", frame];
const paths = [...nonTools, ...pages.map(p => p.path)];

function parse(html) {
  return JSON.parse(execFileSync("bun", [fileURLToPath(new URL("./search-html.mjs", import.meta.url))], {
    input: JSON.stringify(html), maxBuffer: 8 * 1024 * 1024,
  }));
}

function checkExposure(path, text) {
  const leak = text.match(/generate[-_]image|image generator|\/flux\/|FLUX\.2|\.workers\.dev\b|https?:\/\/(?:localhost|127\.0\.0\.1)\b/i);
  assert.ok(!leak, path + " exposes " + leak?.[0]);
}

async function read(path, type) {
  const request = new Request(origin + path + "?td_probe=audit", { headers: { accept: type } });
  const asset = staticPaths.includes(path);
  const response = asset ? await publicAssets.fetch(request) : await worker.fetch(request, { ASSETS: publicAssets });
  assert.equal(response.status, 200, path);
  if (!asset) assert.equal(response.headers.get("content-type")?.split(";")[0], type, path);
  const text = await response.text();
  checkExposure(path, text);
  return { text, headers: response.headers };
}

const sorted = values => [...values].sort();
const compact = value => value.replace(/\s+/g, " ").trim();
const terms = text => text.toLowerCase().replace(/\b(?:the|and|for|with|your|from|this|into|free|tooldrawer|browser|device|online|without|upload|account)\b/g, "")
  .match(/[a-z0-9]{3,}|9:16/g)?.map(word => word.replace(/s$/, "")) ?? [];

// A duplicate query with a different brand suffix, punctuation or word order
// still competes for the same job. Also compare the substantive answers, not
// the app shell, links or shared model facts. Editorial review still matters.
function distinct(seen, path, field, text) {
  const key = field + ":" + sorted(terms(text)).join(" ");
  assert.ok(!seen.has(key), path + " repeats " + field + " from " + seen.get(key));
  seen.set(key, path);
}

// Independent of the guide data. Check the requested job in the title and
// the distinguishing result in the opening answer, before any steps or FAQ.
const outcomes = {
  voice: [/text.*(?:aloud|speech|voiceover)/i, /WAV/],
  transcribe: [/(?:audio|video).*(?:text|transcript)/i, /speech into text/i],
  cutout: [/remove.*background/i, /transparent PNG/i],
  upscale: [/enlarge.*image/i, /4×/],
  "clean-audio": [/background noise/i, /fan noise|hiss/i],
  "edit-video": [/filler words.*pauses/i, /shorten pauses/i],
  "add-captions": [/captions.*video/i, /permanent|part of the picture/i],
  "reframe-video": [/vertical.*9:16/i, /follow.*(?:speaker|person talking)/i],
  "find-moments": [/scene.*video/i, /timestamp|frame|clip/i],
  "identify-speakers": [/who spoke when/i, /when each person speaks|timestamp|speaker turns/i],
  "remove-music": [/remove background music/i, /voice.*WAV/i],
};

function checkCopy({ path, id, task }, doc, seen) {
  const guide = guides[id];
  const title = task?.title ?? guide.title + " | ToolDrawer";
  const description = task?.description ?? guide.description;
  const heading = task?.h1 ?? websiteApps[id];
  const answer = task?.lede ?? guide.summary;
  assert.deepEqual(doc.titles, [title], path);
  assert.deepEqual(doc.descriptions, [description], path);
  assert.deepEqual(doc.headings, [heading], path);
  assert.equal(doc.intro[0], compact(answer), path + " needs a visible direct answer");
  if (!task) {
    assert.equal(doc.sections[0], guide.heading, path + " outcome question");
    const [job, result] = outcomes[id];
    assert.match(doc.titles[0], job, path + " title needs the job");
    assert.match(doc.intro[0], result, path + " opening answer needs the result");
  }
  assert.ok(terms(answer).length >= 6, path + " has a thin answer");
  const steps = task ? task.sections.flatMap(section => section.steps ?? []) : guide.steps;
  const commands = task?.sections.flatMap(section => section.code ? [compact(section.code)] : []) ?? [];
  assert.deepEqual(doc.steps, steps.map(step => compact(plainText(inToolAbove(step)))), path + " steps");
  assert.deepEqual(doc.commands, commands, path + " commands");
  assert.ok(doc.steps.length >= 2 || commands.some(command => /\b(npx|grep|ffmpeg)\b/.test(command)), path + " needs instructions");
  if (task) {
    const visible = line => compact(plainText(line));
    const paragraphs = task.sections.flatMap(section => [...section.p ?? [], section.after].filter(Boolean));
    for (const p of paragraphs) assert.ok(doc.paragraphs.includes(visible(p)), path + " missing task paragraph");
    assert.deepEqual(doc.bullets, task.sections.flatMap(section => section.list ?? []).map(visible), path + " list");
  }
  // Check the snippet against the job itself. Boilerplate in a FAQ, navigation
  // or an incidental reference to another tool cannot substantiate the claim.
  const instructions = [...doc.steps, ...doc.sections].join(" ");
  const support = new Set(terms(answer + " " + instructions));
  const topic = new Set([...terms(heading), ...support]);
  const job = new Set(terms([heading, title, description, instructions].join(" ")));
  assert.ok(new Set(terms(title).filter(word => topic.has(word))).size >= 2, path + " off-topic title");
  assert.ok(new Set(terms(description).filter(word => support.has(word))).size >= 3, path + " off-topic description");
  assert.ok(new Set(terms(answer).filter(word => job.has(word))).size >= 3, path + " off-topic answer");
  for (const [field, copy] of Object.entries({ title, description, answer })) {
    distinct(seen, path, field, copy);
    assert.doesNotMatch(copy, /\b(\w+(?:\s+\w+){0,3})(?:[ ,|-]+\1){2,}\b/i, path + " repeated phrase");
  }
  distinct(seen, path, "instructions", [...doc.steps, ...commands].join(" "));
  assert.doesNotMatch(title + " " + description, /\b(?:unlimited|100% accurate|guaranteed|requires? (?:an? )?(?:account|subscription))\b/i, path);
  if (id === "remove-music" || id === "clean-audio") {
    assert.doesNotMatch([title, description, answer].join(" "), /\b(?:save|download|export) (?:a |the |an |your |cleaned |WAV or )*(?:video|MP4)\b/i,
      path + " browser exports audio only");
  }
}

function checkSchema({ path, id, task }, doc, md) {
  const nodes = doc.schema.map(block => JSON.parse(block)).flatMap(block => block["@graph"] ?? block);
  const ofType = type => nodes.filter(node => node["@type"] === type);
  const apps = ofType("WebApplication");
  assert.equal(apps.length, 1, path);
  const [app] = apps;
  const toolUrl = origin + "/" + id;
  assert.equal(app.url, toolUrl, path);
  assert.equal(app["@id"], toolUrl + "#app", path);
  assert.equal(app.name, websiteApps[id], path);
  assert.equal(app.description, guides[id].description, path);
  const browser = doc.labels.indexOf("Browser");
  assert.equal(app.browserRequirements, doc.facts[browser], path + " browser requirements");
  assert.equal(app.isAccessibleForFree, true, path);
  assert.equal(app.offers.price, 0, path);
  const facts = guideFacts(id);
  assert.deepEqual(app.featureList, facts.map(([label, value]) => label + ": " + value), path);
  for (const fact of app.featureList) assert.ok(md.includes(fact), path + " Markdown misses " + fact);
  for (const how of ofType("HowTo")) {
    assert.deepEqual(how.step.map(step => compact(step.text)), doc.steps, path + " HowTo steps");
  }
  const faqs = ofType("FAQPage");
  assert.deepEqual(doc.labels, facts.map(([label]) => label), path);
  // The page links the license file where Markdown and the schema spell out its address.
  assert.deepEqual(doc.facts, facts.map(([, value]) => compact(value).replace(/(Full notices) are at \S+/, "$1")), path);
  // A successful run can still leave some model files uncached.
  assert.doesNotMatch(doc.facts[doc.labels.indexOf("Download")], /then kept in the browser|only needs? to download once/i,
    path + " promises that the browser will retain every file");
  if (!task) {
    const { heading, question, answer } = guides[id];
    assert.ok(md.includes(heading), path + " Markdown outcome question");
    assert.deepEqual(doc.questions, [question], path);
    assert.equal(doc.intro[1], compact(answer), path + " visible FAQ answer");
    assert.ok(compact(md).includes(question + " " + doc.intro[1]), path + " Markdown FAQ");
    assert.equal(app.description, doc.descriptions[0], path + " application snippet");
    for (const faq of faqs) for (const q of faq.mainEntity) {
      assert.ok(doc.questions.includes(q.name) && doc.paragraphs.includes(compact(q.acceptedAnswer.text)), path);
    }
    return;
  }
  assert.equal(faqs.length, 1, path);
  const [faq] = faqs;
  assert.equal(faq.url, origin + path, path);
  assert.equal(faq.name, doc.headings[0], path);
  // The markup repeats the answer people see, not the search snippet.
  assert.equal(faq.description, doc.intro[0], path);
  assert.equal(faq.about["@id"], app["@id"], path);
  assert.deepEqual(faq.mainEntity, task.faq.map(({ q, a }) => ({
    "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: plainText(a) },
  })), path);
  assert.deepEqual(doc.questions, faq.mainEntity.map(q => q.name), path);
  // The answers end the article, apart from the line that opens Tool details.
  assert.match(doc.paragraphs.at(-1), /runs for free on your device/, path);
  assert.deepEqual(doc.paragraphs.slice(-doc.questions.length - 1, -1), faq.mainEntity.map(q => compact(q.acceptedAnswer.text)), path + " hidden or changed FAQ");
}

function checkOutcome({ path, id, task }, doc, md) {
  assert.deepEqual(doc.alternate, [origin + path + ".md"]);
  assert.ok(md.includes("](" + origin + path + ")"), path + " Markdown needs working link");
  assert.ok(compact(md).includes(doc.intro[0]), path + " Markdown needs same answer");
  // A task opens the tool in place. The SSR mount, boot data and client
  // router must agree. Browser interaction is covered by search-pages.spec.
  assert.ok(doc.modules.some(src => {
    const url = new URL(src, origin);
    return url.origin === origin && url.pathname === "/tools.js";
  }), path + " needs app entry");
  assert.deepEqual(doc.panel, [id], path + " panel");
  assert.equal(doc.seed.length, 1);
  const seed = JSON.parse(doc.seed[0]);
  assert.equal(seed.id, id);
  assert.equal(seed.path, "/" + id);
  assert.equal(seed.websiteApp, true);
  if (task) assert.equal(SEARCH_PATHS[path][0], id);
}

function checkIndex(path, doc, headers) {
  const blocked = [headers.get("x-robots-tag"), ...doc.robots].join(" ");
  if (unlisted.includes(path)) assert.match(blocked, /\b(?:noindex|none)\b/i, path);
  if (path === frame || path.startsWith("/claude/")) return;
  if (!unlisted.includes(path)) assert.doesNotMatch(blocked, /\b(?:noindex|none|nosnippet)\b/i, path);
  assert.deepEqual(doc.canonical, [origin + (aliases[path] ?? path)], path + " canonical");
}

test("public search inventory and rendered answers", async t => {
  assert.equal(paths.length, new Set(paths).size, "duplicate page path");
  assert.deepEqual(sorted(live.map(tool => tool.id)), sorted(Object.keys(websiteApps)));
  assert.deepEqual(sorted(SEARCH_PAGES.map(p => p.path)), sorted(Object.keys(SEARCH_PATHS)));
  for (const path of staticPaths) assert.ok(nonTools.includes(path), "classify static page " + path);
  const xml = (await read("/sitemap.xml", "application/xml")).text;
  const urls = Array.from(xml.matchAll(/<loc>([^<]+)<\/loc>/g), match => match[1]);
  assert.deepEqual(sorted(urls), sorted([...indexed, ...pages.map(p => p.path)].map(path => origin + path)));
  const robots = (await read("/robots.txt", "text/plain")).text;
  assert.ok(robots.includes("Sitemap: " + origin + "/sitemap.xml"));
  assert.match(robots, /^User-agent: \*$/mi);
  assert.doesNotMatch(robots, /^Disallow:[ \t]*\S/im, "review crawl exclusions");
  const { routes } = JSON.parse((await read("/health", "application/json")).text);
  for (const path of routes) {
    if (!/^(?:\/api\/|\/mcp\b|\/health$|\/\.well-known\/)|\.(?:xml|json|txt)$/.test(path)) {
      assert.ok(paths.includes(path), "classify Worker page " + path);
    }
  }
  const { tools } = JSON.parse((await read("/tools.json", "application/json")).text);
  const listed = tools.flatMap(tool => [tool.webUrl, ...(tool.taskPages ?? []).map(task => task.url)]);
  assert.deepEqual(sorted(listed), sorted(pages.map(p => origin + p.path)), "tools.json");
  const llms = (await read("/llms.txt", "text/plain")).text;
  await read("/llms-full.txt", "text/plain");
  await read("/.well-known/ai-catalog.json", "application/ai-catalog+json");
  await read("/mcp/server-card", "application/mcp-server-card+json");
  for (const tool of [imageGenerator, ...TOOLS_CATALOG.filter(tool => tool.status !== "live")]) {
    for (const path of [tool.path, tool.path + ".md"]) {
      const res = await worker.fetch(new Request(origin + path + "?td_probe=audit"), {});
      assert.equal(res.status, 404, path + " preview leak");
    }
  }

  const responses = await Promise.all(paths.map(path => read(path, "text/html")));
  const docs = parse(responses.map(r => r.text));
  const seen = new Map();
  const byPath = new Map(pages.map(p => [p.path, p]));
  for (const [i, path] of paths.entries()) {
    await t.test(path, async () => {
      const doc = docs[i], { headers } = responses[i];
      checkIndex(path, doc, headers);
      for (const href of doc.links) {
        const url = new URL(href, origin + path);
        if (url.origin !== origin || /\.\w+$/.test(url.pathname) && !/\.html?$/.test(url.pathname)) continue;
        assert.ok(paths.includes(url.pathname) || routes.includes(url.pathname), path + " links to unclassified " + href);
      }
      const page = byPath.get(path);
      if (!page) return;
      assert.ok(headers.get("link")?.startsWith("<" + origin + path + '>; rel="canonical"'), path);
      assert.ok(llms.includes("](" + origin + path + ")"), path + " missing from llms.txt");
      checkCopy(page, doc, seen);
      const md = (await read(path + ".md", "text/markdown")).text;
      checkOutcome(page, doc, md);
      checkSchema(page, doc, md);
    });
  }
  t.diagnostic(live.length + " tools, " + SEARCH_PAGES.length + " tasks, " + nonTools.length + " other HTML routes");
});

test("the audit rejects hidden copy, misleading snippets and broken handoffs", async () => {
  const page = pages.find(p => p.path === "/ai-voiceover");
  const { path, task } = page;
  const { text, headers } = await read(path, "text/html");
  const md = (await read(path + ".md", "text/markdown")).text;
  const [doc, hidden, blocked, missing, wrong] = parse([
    text,
    text.replace("</h1><p>", "</h1><p hidden>"),
    text.replace("</head>", '<meta name="googlebot" content="noindex"></head>'),
    text.replace("</h3><p>", '</h3><p style="display:none">'),
    text.replace('data-panel="voice"', 'data-panel="cutout"'),
  ]);
  assert.throws(() => checkCopy(page, hidden, new Map()), /visible direct answer/);
  assert.throws(() => checkIndex(path, blocked, headers), /noindex|ai-voiceover/);
  assert.throws(() => checkSchema(page, missing, md), /hidden or changed FAQ/);
  assert.throws(() => checkOutcome(page, wrong, md), /panel/);
  assert.throws(() => checkExposure(path, '<a href="/generate-image">Try</a>'), /exposes/);

  // A renderer faithfully repeating bad source copy is still a failure.
  const description = "Cut a portrait out of a photo and keep a transparent PNG.";
  assert.throws(() => checkCopy({ ...page, task: { ...task, description } },
    { ...doc, descriptions: [description] }, new Map()), /off-topic description/);
  const seen = new Map();
  checkCopy(page, doc, seen);
  assert.throws(() => distinct(seen, "/another", "title", task.title + " online!"), /repeats title/);
});
