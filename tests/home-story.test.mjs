import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker/index.js";
import { featured } from "../src/home/parts/bits.mjs";
import opening from "../src/home/chapters/open/markup.mjs";
import { DESCRIPTION } from "../src/worker/landing.js";
import { publicAssets } from "./build-output.mjs";

const get = (path, init) => worker.fetch(new Request("https://tooldrawer.app" + path, init), { ASSETS: publicAssets });

test("the opening heading keeps its two device words apart in the raw page", () => {
  const h1 = /<h1>(.*?)<\/h1>/.exec(opening)[1];
  assert.equal(h1.replace(/<[^>]+>/g, ""), "AI tools for the computer phone you already own.");
});

test("the homepage describes itself in its heading's and lede's words and keeps the hero short", async () => {
  const html = await (await get("/")).text();
  const h1 = /<h1>(.*?)<\/h1>/.exec(html)?.[1];
  for (const [hidden, noun] of [["phone", "computer"], ["computer", "phone"]]) {
    const words = h1.replace(new RegExp('<span class="on-' + hidden + '">.*?</span>'), "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
    assert.equal(words, "AI tools for the " + noun + " you already own.");
  }
  const lede = /<p class="lede-copy">(.*?)<\/p>/.exec(html)?.[1];
  assert.match(lede, /Turn a script into a voiceover.*no account.*files stay on your device/);
  assert.ok(html.includes("<title>ToolDrawer | Free AI tools that run on your device</title>"));
  assert.doesNotMatch(html, /data:(?:audio|font)|asset:|file:\/\//);
  const opening = html.split('id="tools"')[1].split("</section>")[0];
  assert.deepEqual([...opening.matchAll(/href="\/([^"]+)"/g)].map(m => m[1]),
    [...featured.map(tool => tool.path), "tools"]);
  assert.match(opening, /href="\/tools">All \d+ tools/);
  assert.equal(DESCRIPTION, "Free AI tools that run on your device: text to speech, speech to text, background removal, audio cleanup, image upscaling, captions, video editing, speaker labels and music removal. No account needed.");
  for (const tag of ['<meta name="description" content="', '<meta property="og:description" content="', '<meta name="twitter:description" content="'])
    assert.ok(html.includes(tag + DESCRIPTION + '">'), tag);
  assert.ok(html.includes('"description":' + JSON.stringify(DESCRIPTION)), "JSON-LD description");
  const hero = html.split('<main id="main">')[1].split("</main>")[0];
  assert.doesNotMatch(html, /chat-story|in-chat\/page.js|<iframe|td-opening/);
  assert.doesNotMatch(html, /Use in chat|Install CLI/);
  assert.ok(html.includes('href="/install#chatgpt"'));
  assert.ok(html.includes('href="/install#claude"'));
  assert.ok(html.includes('href="/install#agents"'));
  assert.ok(!html.includes('href="/install#terminal"'));
  assert.doesNotMatch(html, /href="[^"]*demo=1/);
  const footer = html.split('<footer class="ft">')[1].split("</footer>")[0];
  assert.deepEqual([...footer.matchAll(/href="([^"]+)">([^<]+)/g)].map(m => m.slice(1)), [
    ["/tools", "All tools"], ["/install", "Install"], ["/support", "Help"], ["/support#privacy", "Privacy"], ["/support#terms", "Terms"],
    ["mailto:hello@tooldrawer.app?subject=ToolDrawer%20feedback", "Feedback"],
  ]);
  assert.deepEqual([...html.matchAll(/data-tool-card data-tool="([^"]+)"/g)].map(m => m[1]),
    ["voice", "transcribe", "cutout", "clean-audio", "upscale", "edit-video", "add-captions", "reframe-video", "find-moments", "identify-speakers", "remove-music"]);
  assert.equal(hero.includes("No ToolDrawer account needed"), false);
});

test("addresses of the retired homepages show today's homepage or a useful page", async () => {
  const home = await (await get("/")).text();
  for (const query of ["?tour=1", "?classic=1", "?atelier=1", "?demo=1"])
    assert.equal(await (await get("/" + query)).text(), home, query);
  // Old chapter bookmarks open the tool they named.
  assert.ok(home.includes('["#m-voice","#m-transcribe","#m-cutout","#m-clean-audio","#m-upscale","#m-edit-video","#m-add-captions","#m-reframe-video","#m-find-moments","#m-identify-speakers","#m-remove-music"].includes(location.hash)) location.replace("/" + location.hash.slice(3))'));
  const compare = await get("/compare-apps?tool=cutout", { redirect: "manual" });
  assert.equal(compare.status, 308);
  assert.equal(compare.headers.get("location"), "https://tooldrawer.app/install");
});
