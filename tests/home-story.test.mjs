import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker/index.js";
import { DESCRIPTION } from "../src/worker/landing.js";
import { HOME_DESCRIPTION } from "../src/worker/site.js";
import { siteTools } from "../src/worker/site-tools.js";
import { publicAssets } from "./build-output.mjs";

const get = (path, init) => worker.fetch(new Request("https://tooldrawer.app" + path, init), { ASSETS: publicAssets });

test("the homepage describes itself in its heading's and lede's words and keeps the hero short", async () => {
  const html = await (await get("/")).text();
  const h1 = /<h1>([\s\S]*?)<\/h1>/.exec(html)?.[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  const lede = /<p class="lede-copy">(.*?)<\/p>/.exec(html)?.[1].replace("<br>", "");
  assert.equal(lede, "Your files stay on your device. No account or installation needed.");
  assert.equal(h1, "Free AI tools that run on your device.");
  assert.ok(html.includes(`<title>ToolDrawer | ${h1.slice(0, -1)}</title>`));
  assert.equal(HOME_DESCRIPTION, "Free AI tools that run on your device: text to speech, speech to text, background removal, audio cleanup and image upscaling. No account needed.");
  for (const tag of ['<meta name="description" content="', '<meta property="og:description" content="', '<meta name="twitter:description" content="'])
    assert.ok(html.includes(tag + HOME_DESCRIPTION + '">'), tag);
  assert.ok(html.includes('"description":' + JSON.stringify(HOME_DESCRIPTION)), "JSON-LD description");
  assert.equal(html.includes(DESCRIPTION), false, "the tour's description is not on the homepage");
  const hero = html.split('<main id="main">')[1].split("</main>")[0];
  assert.doesNotMatch(html, /chat-story|in-chat\/page.js|<iframe|td-opening/);
  assert.doesNotMatch(html, /Use in chat|Install CLI/);
  assert.ok(html.includes('href="/install#chatgpt"'));
  assert.ok(html.includes('href="/install#claude"'));
  assert.ok(html.includes('href="/install#agents"'));
  assert.ok(!html.includes('href="/install#terminal"'));
  assert.doesNotMatch(html, /href="[^"]*demo=1/);
  const footer = html.split("<footer>")[1].split("</footer>")[0];
  assert.deepEqual([...footer.matchAll(/href="([^"]+)">([^<]+)/g)].map(m => m.slice(1)), [
    ["/support", "Help"], ["/support#privacy", "Privacy"], ["/support#terms", "Terms"],
    ["mailto:hello@tooldrawer.app?subject=ToolDrawer%20feedback", "Feedback"],
  ]);
  assert.deepEqual([...html.matchAll(/data-tool-card data-tool="([^"]+)"/g)].map(m => m[1]),
    ["voice", "transcribe", "cutout", "clean-audio", "upscale"]);
  assert.equal(hero.includes("No ToolDrawer account needed"), false);
  // The tour keeps its own description.
  assert.ok((await (await get("/?tour=1")).text()).includes(DESCRIPTION));
});

test("every moment has a chapter address and the drawer loads as versioned assets", async () => {
  const html = await (await get("/?demo=1")).text();
  for (const id of ["m-voice", "m-transcribe", "m-clean-audio", "m-cutout", "m-upscale", "drawer"])
    assert.match(html, new RegExp(`<span class="chap" id="${id}" data-k="\\d"`), id);
  const mount = /<div class="drawer-mount" data-src="([^"]+)" data-css="([^"]+)">/.exec(html);
  assert.ok(mount, "drawer mount");
  const [, js, css] = mount;
  assert.match(js, /^\/in-chat\/drawer\.js\?v=[0-9a-f]{12}$/);
  assert.match(css, /^\/in-chat\/drawer\.css\?v=[0-9a-f]{12}$/);
  for (const [path, type] of [[js, "javascript"], [css, "text/css"]]) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type"), new RegExp(type));
    assert.match(response.headers.get("cache-control"), /immutable/);
  }
  // The site ranking is bundled in, so the drawer needs no other module.
  const code = await (await get(js)).text();
  assert.doesNotMatch(code, /["']\.\/rank\.js["']/);
  assert.match(code, /export\s*\{/);
});

test("typed requests open the tool they name, and small talk opens nothing", async () => {
  const html = await (await get("/?demo=1")).text();
  const js = /<div class="drawer-mount" data-src="([^"]+)"/.exec(html)[1];
  const code = await (await get(js)).text();
  const { matchTool, ASKS } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
  // Every ask the composer offers finds its own tool, typed out in full.
  assert.deepEqual(ASKS.map(a => a.tool), siteTools.map(t => t.id));
  for (const { text, tool } of ASKS) assert.equal(matchTool(siteTools, text)?.id, tool, text);
  for (const [text, tool] of [
    ["Can you remove the background?", "cutout"],
    ["Can you take the background noise out?", "clean-audio"],
    ["Can you make this sharper?", "upscale"],
    ["Can you read my script aloud?", "voice"],
    ["transcirbe this", "transcribe"],
    ["remove the backgrund", "cutout"],
  ]) assert.equal(matchTool(siteTools, text)?.id, tool, text);
  // Greetings, tests and questions about the drawer itself name no tool.
  for (const text of ["hi there", "hello", "hey", "test", "testing", "help", "thanks!", "what can you do?", "what can it do",
    "what else is in the drawer?", "show me all tools", "what tools do you have", "can you help me", "", "   "])
    assert.equal(matchTool(siteTools, text), null, JSON.stringify(text));
});

test("the Background Remover moment shows its result when its panel cannot load", async () => {
  const html = await (await get("/?demo=1")).text();
  const cutout = html.slice(html.indexOf('data-tool="cutout" aria-label'), html.indexOf('data-tool="upscale" aria-label'));
  const fallback = /<div class="fallback fb-pic">([\s\S]*?)<\/div>/.exec(cutout)?.[1] || "";
  const src = /<img src="([^"]+)"/.exec(fallback)?.[1];
  assert.equal(src, "/examples/daisy-cutout.webp");
  assert.match(fallback, /href="\/cutout"/);
  // A small, real file in public/ (served by the assets binding).
  const { statSync, readFileSync } = await import("node:fs");
  const file = new URL("../public" + src, import.meta.url);
  assert.ok(statSync(file).size < 40_000);
  assert.equal(readFileSync(file).subarray(8, 12).toString(), "WEBP");
});
