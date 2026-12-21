import { feedbackHref, githubLink } from "../ui/project-links.js";
import * as build from "./html.generated.js";
import { siteName, wordmarkSvg } from "../brand.js";
import { SITE_HTML_SECURITY_HEADERS } from "./security-headers.js";
import { TOOLS_CATALOG } from "./catalog.js";
import { hostedMcpOmits } from "../edition.js";
import { websiteApps } from "../website.js";
import { siteTools as tools } from "./site-tools.js";
import { landingHead, setupTabs, setupNoScript, DESCRIPTION } from "./landing.js";

const json = data => JSON.stringify(data).replaceAll("<", "\\u003c");
const cards = Object.keys(websiteApps).map(id =>
  `<a href="/${id}" data-tool-card data-tool="${id}" class="item">${websiteApps[id]}</a>`
).join("");

// The homepage keeps a crisp SERP description naming the five tools; the tour keeps DESCRIPTION.
export const HOME_DESCRIPTION =
  "Free AI tools that run on your device: text to speech, speech to text, background removal, audio cleanup and image upscaling. No account needed.";
// Both sit in the meta tags and the JSON-LD unescaped.
const homeHead = site => landingHead(site).replaceAll(DESCRIPTION, HOME_DESCRIPTION);

// Hide the page before its first paint when the opening will play, so the
// scene never covers content that has already flashed into view.
const OPENING_FLAG = 'try{var n=performance.getEntriesByType("navigation")[0];if(!matchMedia("(prefers-reduced-motion: reduce)").matches&&!location.hash&&sessionStorage.getItem("td:opening")!=="1"&&!(n&&n.type==="back_forward"))document.documentElement.dataset.opening="play"}catch(e){}';

const svg = (content,view='0 0 24 24')=>'<svg aria-hidden="true" focusable="false" viewBox="'+view+'" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'+content+'</svg>'
const arrow = svg('<path d="M5 19 19 5M6 5h13v13"/>')
const play = svg('<path d="M7 5.8q0-1.4 1.3-.7l11 6.2q1.3.7 0 1.4l-11 6.2q-1.3.7-1.3-.7Z" fill="currentColor" stroke="none"/>')
const pause = svg('<path stroke-width="3.6" d="M8.6 6.2v11.6m6.8-11.6v11.6"/>')
const icons = '<span class="triangle">'+play+'</span><span class="bars">'+pause+'</span>'

const track = '<svg viewBox="0 0 264 32" preserveAspectRatio="none" aria-hidden="true"><path stroke="currentColor" stroke-width="1.65" stroke-linecap="round"/></svg>'

const drawer = svg('<g class="upper"><path d="M3 10V4.7A1.7 1.7 0 0 1 4.7 3h14.6A1.7 1.7 0 0 1 21 4.7V10"/><path d="M10 6.5h4"/></g><g class="lower"><rect x="2" y="10.5" width="20" height="10.5" rx="2.6"/><path d="M9.6 14.6h4.8"/></g>')
const cross=svg('<path d="m6 6 12 12M6 18 18 6"/>')
const glyphs={
  voice:'<path d="M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4"/>',
  transcribe:'<path d="M3 4h15a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H9l-6 3V4Z"/><path d="M7 9h10M7 13h6"/>',
  cutout:'<path d="M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM12 1v22M3 16l5-5 4 4m3-8 4-4m-4 10 6-6m-6 12 6-6"/>',
  "clean-audio":'<path d="M3 11v4m4-8v12m4-9v6m5-14q1 5 5 5-4 1-5 5-1-4-5-5 4 0 5-5Zm0 14v4m5-8v4"/>',
  upscale:'<rect x="3" y="12" width="9" height="9" rx="2"/><path d="M11 3h10v10m0-10-6 6M3 8V5q0-2 2-2h2m9 18h3q2 0 2-2v-2"/>'
}
const toolLinks=tools.map(t=>'<a href="'+t.path+'" data-tool-card data-tool="'+t.id+'">'+svg(glyphs[t.id] || glyphs.voice)+'<span>'+t.name+'</span>'+arrow+'</a>').join('')
// The illustrated samples have a fixed order independent of the directory.
const samples = Object.keys(glyphs).map(id => tools.find(tool => tool.id === id))
const timers=samples.map(({id,name},i)=>'<button data-sample="'+id+'" data-index="'+i+'" aria-label="Preview '+name+'"><i><span></span></i></button>').join('')
const split=svg('<path d="m9 8-4 4 4 4m6-8 4 4-4 4"/>')
function compare(name,label){
  return '<div class="picture '+name+'"><div class="compare" style="--split:43%"><canvas></canvas><div class="before"><canvas></canvas></div><span class="seam">'+split+'</span><input type="range" min="0" max="100" value="43" aria-label="'+label+'"></div></div>'
}

function startPage(site) {
  // Bookmarks into the original chat walkthrough keep their chapter.
  return homeHead(site) + `</script>
    <script>
      function chapter() {
        const setup = /^#add-(chatgpt|claude|code)$/.exec(location.hash);
        if (setup) return location.replace("/install#" + (setup[1] === "code" ? "agents" : setup[1]));
        if (location.hash === "#add") return location.replace("#add-to-ai");
        if (${json(Object.keys(websiteApps).map(id => "#m-" + id))}.includes(location.hash)) {
          const url = new URL(location.href);
          url.searchParams.set("demo", "1");
          location.replace(url);
        }
      }
      chapter();
      addEventListener("hashchange", chapter);
    </script>
    <style>${build.DESIGN.start}</style></head><body id="top" class="site">
    <header class="wrap">
      <a href="/" aria-label="ToolDrawer home">${wordmarkSvg}</a>
      <nav aria-label="Project">${githubLink}<a class="add add-ai" href="#add-to-ai">Add to AI</a></nav>
    </header>
    <main id="main"><div class="first"><div class="wrap">
<div class="hero">
<div class="message">
<h1>Free AI tools<br> that run on<br> your device.</h1>
<p class="lede-copy">Your files stay on your device.<br> No account or installation needed.</p>
<a href="/tools" class="browse" aria-haspopup="dialog" aria-controls="chooser">${drawer}<span>Browse all tools</span></a>
</div>
<div id="stage" class="stage" role="region" aria-label="Tool samples" aria-roledescription="carousel">
<div class="showcase" aria-label="Sample result">
  <div class="picture current voice"><canvas aria-hidden="true"></canvas></div>
  <div class="picture transcript">
    <canvas aria-hidden="true"></canvas>
    <p class="words">We started this podcast in a closet. Now we have a studio.</p>
  </div>
  ${compare('cutout','Compare the illustration with and without the background')}
  <div class="picture sound">
    <canvas aria-hidden="true"></canvas>
    <span class="needle" aria-hidden="true"></span>
    <input type="range" min="0" max="1" step="0.005" value="0" aria-label="Seek in Clean Up Audio sample">
  </div>
  ${compare('detail','Compare the illustration at original and three times the resolution')}
</div>
<div class="dock">
<div class="audio-demo">
<button class="listen" aria-label="Play sample">${icons}</button>
<div class="details">
<div class="caption"><a class="open" href="/voice"><span>Text to Speech</span>${arrow}</a><time>0:06</time></div>
<div class="rail"><div class="wave">${track}<div class="elapsed">${track}</div></div><input type="range" aria-label="Seek in sample" min="0" max="6.475" step="0.01" value="0"></div>
</div>
</div>
<div class="variants" hidden role="group" aria-label="Compare recordings">
  <button data-sound="raw" aria-pressed="false">${svg('<path d="M2 10v5m3.3-9v12m3.4-9v6M12 3v18m3.3-14v9m3.4-7v7M22 10v4" stroke-width="1.9"/>')}Original</button>
  <button data-sound="cleaned" aria-pressed="true">${svg('<path d="M2 12v2m4-6v10m4-14v17m4-9v6m4-5v2" stroke-width="2"/><path d="M18.5 1.2c.3 3.8 1 4.5 4.5 4.9-3.5.5-4.2 1.2-4.5 4.9-.5-3.7-1.2-4.4-4.6-4.9 3.4-.4 4.1-1.1 4.6-4.9" fill="currentColor" stroke-width=".65"/>')}Cleaned</button>
</div>
<div class="image-demo" hidden><a class="open"><span></span>${arrow}</a><small></small></div>
</div>
<div class="subtitle" aria-live="off"></div>
<div class="autoplay">
<div class="sequence" role="group" aria-label="Choose a sample">${timers}</div>
<button class="rotate" aria-label="Pause automatic previews">${icons}</button>
</div>
</div>
</div>
</div></div>
<div class="below"><div class="wrap">
      <section class="info" id="add-to-ai">
        <h2>Add ToolDrawer to your AI</h2>
        <p>Ask your AI to transcribe a voice memo or clean up a recording.</p>
        <nav class="apps" aria-label="Add ToolDrawer">
          <a href="/install#chatgpt"><img src="/art/apps/openai.svg" width="26" height="26" alt="">ChatGPT</a>
          <a href="/install#claude"><img src="/art/apps/claude-color.svg" width="26" height="26" alt="">Claude</a>
          <a href="/install#agents"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16"/></svg>Agents &amp; terminal</a>
        </nav>
      </section>
      <section class="info access">
        <h2 id="how">One drawer, three ways in</h2>
        <div class="ways" data-active="web" role="group" aria-labelledby="how">
  <div class="window" id="example-window" role="tabpanel" aria-labelledby="way-web">
    <div class="scene" data-scene="web">
      <div class="chrome"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.65 7V5a3.35 3.35 0 0 1 6.7 0v2"/><rect x="3" y="7" width="10" height="7" rx="1.6"/></svg>tooldrawer.app</div>
      <div class="request drop">
        <svg class="app-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 11v3m4-7v10m4-13v16m4-8v6m4-5v2"/><path d="M18 1q.5 4.5 5 5-4.5.5-5 5-.5-4.5-5-5 4.5-.5 5-5Z" fill="currentColor" stroke-width=".6"/></svg>
        <span>Clean Up Audio</span>
        <span class="file">memo.wav</span>
        <svg class="cursor" viewBox="0 0 24 25" aria-hidden="true"><path d="m3.5 2.2 17 10-7.8 1.9-3.3 7.5Z"/></svg>
      </div>
    </div>
    <div class="scene" data-scene="chat" hidden>
      <div class="chrome">AI chat</div>
      <div class="request ask"><span>Clean up memo.wav</span></div>
    </div>
    <div class="scene" data-scene="agent" hidden>
      <div class="chrome">Terminal</div>
      <div class="request command"><code><b aria-hidden="true">❯</b>tooldrawer clean-audio<br>memo.wav -o clean.wav<i aria-hidden="true"></i></code></div>
    </div>
    <div class="output">
      <svg class="success" viewBox="0 0 22 22" aria-hidden="true"><circle cx="11" cy="11" r="9.25"/><path d="m7.2 11 2.55 2.7 5.3-5.4"/></svg>
      <span>clean.wav</span>
      <svg class="mini-wave" viewBox="0 0 126 32" preserveAspectRatio="none" aria-hidden="true"><path/></svg>
    </div>
    <span class="sr-only" role="status">Choose a recording in your browser to clean it.</span>
  </div>
  <svg class="routes" viewBox="0 0 360 54" fill="none" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <path id="from-web" pathLength="100" d="M60 54V46C60 15 156 44 156 4V0"/>
      <path id="from-chat" pathLength="100" d="M180 54V0"/>
      <path id="from-agent" pathLength="100" d="M300 54V46C300 15 204 44 204 4V0"/>
    </defs>
    <g data-path="web"><use href="#from-web"/><use href="#from-web" class="pulse"/></g>
    <g data-path="chat"><use href="#from-chat"/><use href="#from-chat" class="pulse"/></g>
    <g data-path="agent"><use href="#from-agent"/><use href="#from-agent" class="pulse"/></g>
  </svg>
  <div class="paths" role="tablist" aria-label="How to clean up a recording">
    <button id="way-web" role="tab" data-way="web" aria-controls="example-window" aria-selected="true">
      <svg viewBox="0 0 36 32" aria-hidden="true"><rect x="2.7" y="3.4" width="30.6" height="25.2" rx="5"/><path d="M3.5 10.8h29M8.6 7.2h.1m3.8 0h.1"/><path d="m14 15 9.6 5.3-4.4 1.1-1.9 4.2Z" fill="currentColor" stroke-width=".8"/></svg>
      Browser
    </button>
    <button id="way-chat" role="tab" data-way="chat" aria-controls="example-window" aria-selected="false" tabindex="-1">
      <svg viewBox="0 0 36 32" aria-hidden="true"><path d="M17.3 24.7 9.1 30v-5.6Q3 24 3 17V11q0-8 8-8h14q8 0 8 8v5.7q0 8-8 8Z"/><path d="M11.5 13.8h.1m6.4 0h.1m6.4 0h.1" stroke-width="3.15"/></svg>
      AI chat
    </button>
    <button id="way-agent" role="tab" data-way="agent" aria-controls="example-window" aria-selected="false" tabindex="-1">
      <svg viewBox="0 0 36 32" aria-hidden="true"><rect x="2.7" y="3.4" width="30.6" height="25.2" rx="5"/><path d="m10.1 10.9 5.5 5.1-5.5 5.1M19 21.2h7" stroke-width="2.25"/></svg>
      Coding agent
    </button>
  </div>
</div>

        <p>The tools run on your device.</p>
      </section>
      <section class="info founder" id="why">
        <h2>Why I built it</h2>
        <div class="byline">Hi, I’m Justin.</div>
        <p>I think some of the most exciting work in AI right now is happening with open-weight models.</p>
        <p>Every week, I see something on Hugging Face and think, <em>Oh, that’s really cool. I know exactly what I’d use that for.</em></p>
        <p>Then I start figuring out how to actually use it.</p>
        <p>Do I need to set up Python? Can I run it with Ollama? Has somebody built an app for this, or am I going to have to build one myself?</p>
        <p>Honestly, it’s a bit of a mess. And I think it’s keeping a lot of people from using some really incredible technology.</p>
        <p>So I started building the little apps I wish came with these models. I put them all in one place and called it ToolDrawer.</p>
        <p>I love figuring out how small I can make a model and still get a good result. Can I get it to run on my phone? Can I send you a link and have it work on yours?</p>
        <p>I also built an MCP server so you can use the same tools from your favorite AI agent.</p>
        <p>The next time you see something really cool on Hugging Face, I want you to be one click away from trying it.</p>
        <nav class="profiles" aria-label="Find Justin">
          <a href="https://x.com/betkerbuilds" rel="me">X @betkerbuilds</a>
          <a href="https://github.com/r3dbars" rel="me">GitHub @r3dbars</a>
        </nav>
      </section>
    </div></div></main>
<dialog id="chooser" aria-labelledby="title">
<div class="sheet">
<div class="sheethead"><h2 id="title">All tools</h2><button aria-label="Close" autofocus>${cross}</button></div>
<nav class="tool-shortcuts" id="drawer" aria-label="Choose a tool">${toolLinks}</nav>
</div>
</dialog>
<audio preload="metadata" id="voice" src="/examples/speech/v1/af_heart-radio.mp3"></audio>
<audio preload="metadata" id="transcribe" src="/examples/podcast.mp3"></audio>
<div class="end"><div class="wrap"><footer>
      <nav aria-label="Help"><a href="/support">Help</a><a href="/support#privacy">Privacy</a><a href="/support#terms">Terms</a><a href="${feedbackHref}">Feedback</a></nav>
    </footer></div></div><script type="module" src="/start.js?v=${build.DESIGN.startVersion}"></script></body></html>`;
}

export function homepage(site, year, atelier = false, demo = false) {
  if (!atelier && !demo) return startPage(site);
  if (!atelier) {
    const { chat } = build.DESIGN;
    const links = Object.entries(websiteApps).map(([id, label]) =>
      `<a href="/${id}" data-tool-card data-tool="${id}"><svg width="18" height="18" aria-hidden="true"><use href="#tool-${id}"/></svg>${label}</a>`).join("");
    const page = chat.replace("<!--cards-->", () => links)
      .replace("<!--setup-->", () => setupNoScript)
      .replaceAll("{{count}}", String(tools.length)).replace("{{year}}", String(year));
    return landingHead(site).replaceAll(DESCRIPTION, "Free AI tools for audio and images. Your files stay on your device. No account needed.") + "</script>" + page;
  }
  const { home, body, client } = build.DESIGN;
  const content = body.replace("<!--cards-->", () => cards)
    .replace("<!--setup-->", () => setupTabs)
    .replaceAll("{{count}}", String(tools.length)).replace("{{year}}", String(year));
  return landingHead(site) + `</script><script>${OPENING_FLAG}</script><style>${home}</style></head>${content}
    <script type="application/json" id="catalog">${json(tools)}</script>
    <script type="module">${client}</script></body></html>`;
}

export function stylePage(page, path) {
  if (!build.DESIGN) return page;
  const { directory, pages, pagesJsVersion, pagesClient } = build.DESIGN;
  const tools = path === "/tools";
  const scriptTag = pagesJsVersion
    ? `<script type="module" src="/pages.js?v=${pagesJsVersion}"></script>`
    : `<script type="module">${pagesClient}</script>`;
  return page
    .replace("</head>", () => `<style>${tools ? directory : pages}</style></head>`)
    .replace("</body>", () => `${scriptTag}</body>`);
}

export function withDemoSettings(html) {
  return html.replace("<head>", () => "<head>" + comparisonBoot);
}

// Keep this two-frame demo from warming two copies of the model on open.
// Opt into the app's existing save-data behavior in the isolated preview frames.
const comparisonBoot = `<script>
if(window.parent!==window){
  try{Object.defineProperty(navigator,"connection",{value:{saveData:true},configurable:true})}catch{}
  // The standalone bundle treats every iframe as a chat for sample URLs.
  const fetchLocal=window.fetch.bind(window);
  window.fetch=(input,init)=>fetchLocal(typeof input==="string" && input.startsWith("https://tooldrawer.app/examples/") ? new URL(input).pathname+new URL(input).search : input,init);
}
</script>`;

// The demo calls our own handler with fixed arguments and no production bindings.
const examples = [
  [
    "voice",
    "read_aloud",
    "Read my draft aloud in Heart’s voice.",
    {
      text: "A tiny radio sat on the windowsill. Every morning at seven, it played the sound of the sea.",
      voice: "af_heart",
    },
  ],
  ["transcribe", "transcribe_audio", "Help me transcribe a recording."],
  ["cutout", "cutout", "Remove the background from a photo."],
  ["clean-audio", "clean_audio", "Clean up the background noise in my recording."],
  ["upscale", "upscale", "Enlarge a small image for me."],
];
// Any other live tool opens the way an AI opens one by name: open_tool with only
// its id. No visitor text, files or other arguments are ever passed on.
const opener = id => [id, "open_tool", "", { tool_id: id }];
const liveIds = new Set(TOOLS_CATALOG.filter(t => t.status === "live").map(t => t.id));
const panelExample = id => examples.find(([key]) => key === id) || (liveIds.has(id) ? opener(id) : null);
const demoPanelCache = new Map();
// Room for every live tool at one origin; the oldest entry goes first beyond that.
const MAX_DEMO_CACHE = 64;
async function demoPanel(url, worker, example) {
  const [key, name, , args = {}] = example;
  const cacheKey = url.origin + "\0" + key;
  const cached = demoPanelCache.get(cacheKey);
  if (cached) return cached;
  async function rpc(method, params) {
    const response = await worker.fetch(
      new Request(new URL("/mcp", url), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "ChatGPT-local-QA",
          "X-ToolDrawer-Probe": "smoke",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
      {},
    );
    const { result, error } = await response.json();
    if (error || !result) throw Error("Preview could not load " + method);
    return result;
  }
  // The hosted endpoint omits these (src/edition.js), but the website keeps them,
  // so the homepage demo opens the website panel with the offer open_tool used to send.
  const offer = hostedMcpOmits.includes(key) ? browserOffer(url, key) : await rpc("tools/call", { name, arguments: args });
  const baseHtml = (build.DESIGN && typeof build.DESIGN === "object" && build.DESIGN.panelHtml) || JSON.parse(build.UI_HTML_JSON);
  const panelHtml = withDemoSettings(baseHtml);
  const entry = { panelHtml, offer, jsonBytes: new TextEncoder().encode(JSON.stringify({ panelHtml, offer })) };
  if (demoPanelCache.size >= MAX_DEMO_CACHE) demoPanelCache.delete(demoPanelCache.keys().next().value);
  demoPanelCache.set(cacheKey, entry);
  return entry;
}

function browserOffer(url, id) {
  const tool = TOOLS_CATALOG.find(t => t.id === id);
  const structuredContent = { tab: id, webUrl: url.origin + tool.path, note: "No file has been processed yet." };
  return { content: [{ type: "text", text: JSON.stringify(structuredContent) }], structuredContent };
}

// A same-origin demo, never a proxy for arbitrary MCP arguments or files.
export async function livePanel(request, url, worker) {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "private, max-age=300",
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "same-origin",
    "x-robots-tag": "noindex",
  };
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response(null, { status: 405, headers: { ...headers, "cache-control": "no-store", allow: "GET, HEAD" } });
  const origin = request.headers.get("origin");
  const source = request.headers.get("sec-fetch-site");
  if ((origin && origin !== url.origin) || (source && source !== "same-origin" && source !== "none"))
    return new Response(null, { status: 403, headers: { ...headers, "cache-control": "no-store" } });
  const query = [...url.searchParams];
  const example = query.length === 1 && query[0][0] === "tool" && panelExample(query[0][1]);
  if (!example) return new Response(null, { status: 400, headers: { ...headers, "cache-control": "no-store" } });
  const entry = await demoPanel(url, worker, example);
  return new Response(request.method === "HEAD" ? null : entry.jsonBytes, { headers });
}

export async function compareApps(url, worker) {
  const example = examples.find(([key]) => key === url.searchParams.get("tool")) || examples[0];
  const [id, , prompt] = example;
  const { panelHtml: rawPanel, offer } = await demoPanel(url, worker, example);
  const panel = rawPanel.replace("<head>", () => `<head><script>window.__TD_TAB__=${json(id)};</script>`);
  const {compare: comparisonPage, host, name:markCss} = build.DESIGN;
  const wordmark = siteName;
  const options = examples
    .map(
      ([key]) =>
        `<option value="${key}" ${key === id ? "selected" : ""}>${tools.find((t) => t.id === key).name}</option>`,
    )
    .join("");
  const page = comparisonPage
    .replace("<!--style-->", () => `<style>${markCss}</style>`)
    .replace("<!--wordmark-->", () => wordmark)
    .replace("<!--options-->", () => options)
    .replace("<!--request-->", () => prompt)
    .replaceAll("{{path}}", tools.find((t) => t.id === id).path)
    .replace(
      "<!--bridge-->",
      () => `<script type="module">const panelHtml=${json(panel)},offer=${json(offer)};${host}</script>`,
    );
  return new Response(page, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
      "cross-origin-embedder-policy": "require-corp",
      "cross-origin-opener-policy": "same-origin",
      ...SITE_HTML_SECURITY_HEADERS,
    },
  });
}
