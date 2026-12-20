import registry from "../../server.json" with { type: "json" };
import * as build from "./html.generated.js";
import { siteName, wordmarkSvg } from "../brand.js";
import { SITE_HTML_SECURITY_HEADERS } from "./security-headers.js";
import { TOOLS_CATALOG } from "./catalog.js";
import { hostedMcpOmits } from "../edition.js";
import { websiteApps } from "../website.js";
import { siteTools as tools, toolIllustration } from "./site-tools.js";
import { landingHead, setupTabs, setupNoScript, DESCRIPTION } from "./landing.js";

const json = data => JSON.stringify(data).replaceAll("<", "\\u003c");
const cards = Object.keys(websiteApps).map(id =>
  `<a href="/${id}" data-tool-card data-tool="${id}" class="item">${websiteApps[id]}</a>`
).join("");

// The homepage describes itself in its heading's and lede's own words; the tour keeps DESCRIPTION.
const headline = "Free AI tools that run on your device.";
const intro = "Your files stay on your device. No account or installation needed.";
export const HOME_DESCRIPTION = headline + " " + intro;
// Both sit in the meta tags and the JSON-LD unescaped (tests/home-story.test.mjs checks).
const homeHead = site => landingHead(site).replaceAll(DESCRIPTION, HOME_DESCRIPTION);

// Hide the page before its first paint when the opening will play, so the
// scene never covers content that has already flashed into view.
const OPENING_FLAG = 'try{var n=performance.getEntriesByType("navigation")[0];if(!matchMedia("(prefers-reduced-motion: reduce)").matches&&!location.hash&&sessionStorage.getItem("td:opening")!=="1"&&!(n&&n.type==="back_forward"))document.documentElement.dataset.opening="play"}catch(e){}';

function startPage(site) {
  const links = Object.entries(websiteApps).map(([id, label]) =>
    `<a href="/${id}" data-tool-card data-tool="${id}">${toolIllustration(id)}${label}</a>`).join("");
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
    <style>${build.DESIGN.start}</style></head><body>
    <header>
      <a href="/" aria-label="ToolDrawer home">${wordmarkSvg}</a>
      <nav aria-label="Project">
        <a class="github" href="${registry.repository.url}" aria-label="ToolDrawer on GitHub" title="ToolDrawer on GitHub"><img src="/art/apps/github-white.svg" width="23" height="23" alt=""></a>
        <a class="add-ai" href="#add-to-ai">Add to AI</a>
      </nav>
    </header>
    <main id="main"><h1>${headline}</h1><p class="lede-copy">${intro}</p>
      <nav class="tool-shortcuts" id="drawer" tabindex="-1" aria-label="Choose a tool">${links}</nav>
      <a class="all-tools" href="/tools">All tools</a>
      <section class="info" id="add-to-ai">
        <svg class="chat-art" viewBox="0 0 150 106" fill="none" aria-hidden="true">
          <path d="M23 8h69q14 0 14 14v30q0 14-14 14H38L19 80V66Q8 65 8 52V22Q8 8 23 8Z" fill="#212124" stroke="#96969e" stroke-width="2"/>
          <path d="M24 34v6m8-13v20m8-27v34m8-26v18m8-23v28m8-20v12m8-18v16m8-12v10m8-6v5" stroke="#f3c443" stroke-width="4" stroke-linecap="round"/>
          <path d="M69 45h57q14 0 14 14v16q0 13-12 14v12l-17-12H69q-14 0-14-14V59q0-14 14-14Z" fill="#f3c443" stroke="#211e15" stroke-width="3"/>
          <path d="M72 61h50M72 73h32" stroke="#302715" stroke-width="4" stroke-linecap="round"/>
          <path d="M126 6q1 13 13 14-12 1-13 14-1-13-13-14 12-1 13-14" fill="#ffda75"/>
        </svg>
        <h2>Add ToolDrawer to your AI</h2>
        <p>Ask your AI to transcribe a voice memo or clean up a recording.</p>
        <nav class="apps" aria-label="Add ToolDrawer">
          <a href="/install#chatgpt"><img src="/art/apps/openai.svg" width="26" height="26" alt="">ChatGPT</a>
          <a href="/install#claude"><img src="/art/apps/claude-color.svg" width="26" height="26" alt="">Claude</a>
          <a href="/install#agents"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16"/></svg>Agents &amp; terminal</a>
        </nav>
      </section>
      <section class="info">
        <h2 id="how">How it works</h2>
        <p>One voice memo, three ways to transcribe it.</p>
        <div class="access">
          <img src="/art/how/web.svg" width="188" height="128" loading="lazy" alt="The model downloads to your laptop, where your audio turns into text.">
          <div>
            <h3>In your browser</h3>
            <p>Open <a href="/transcribe">Speech to Text</a>, choose your recording and copy the transcript.</p>
            <p>Your browser downloads the AI model. Your recording stays on your device.</p>
          </div>
        </div>
        <div class="access">
          <img src="/art/how/chat.svg" width="188" height="128" loading="lazy" alt="Example chat asking for Speech to Text and getting a panel to choose a file.">
          <div>
            <h3>In chat</h3>
            <p>Connect <a href="/install#chatgpt">ChatGPT</a> or <a href="/install#claude">Claude</a> and ask for Speech to Text. Choose your file in the tool that opens in chat.</p>
          </div>
        </div>
        <div class="access">
          <img src="/art/how/agent.svg" width="112" height="76" loading="lazy" alt="">
          <div>
            <h3>With a coding agent</h3>
            <p><a href="/install#agents">Connect your agent</a> and ask it to save the transcript next to your recording.</p>
          </div>
        </div>
      </section>
      <section class="info founder" id="why">
        <h2>Why I built it</h2>
        <img class="portrait" src="/art/justin-gpu.webp" width="720" height="480" loading="lazy" decoding="async" alt="Justin holds a graphics card and says “Hi, I’m Justin”">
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
    </main>
    <footer>
      <nav aria-label="Help"><a href="/support">Help</a><a href="/support#privacy">Privacy</a><a href="/support#terms">Terms</a></nav>
    </footer><script type="module" src="/pages.js?v=${build.DESIGN.pagesJsVersion}"></script></body></html>`;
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
