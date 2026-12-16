import * as build from "./html.generated.js";
import { siteName } from "../brand.js";
import { websiteApps } from "../website.js";
import { siteTools as tools } from "./site-tools.js";
import { landingHead, setupTabs } from "./landing.js";

const json = data => JSON.stringify(data).replaceAll("<", "\\u003c");
const cards = Object.keys(websiteApps).filter(id => id !== "youtube").map(id =>
  `<a href="/${id}" data-tool-card data-tool="${id}" class="item">${websiteApps[id]}</a>`
).join("");

// Hide the page before its first paint when the opening will play, so the
// scene never covers content that has already flashed into view.
const OPENING_FLAG = 'try{var n=performance.getEntriesByType("navigation")[0];if(!matchMedia("(prefers-reduced-motion: reduce)").matches&&!location.hash&&sessionStorage.getItem("td:opening")!=="1"&&!(n&&n.type==="back_forward"))document.documentElement.dataset.opening="play"}catch(e){}';

export function homepage(site, year, atelier = false) {
  if (!atelier) {
    const { chat, search } = build.DESIGN;
    const links = Object.entries(websiteApps).map(([id, label]) =>
      `<a href="/${id}" data-tool-card data-tool="${id}"><svg width="18" height="18" aria-hidden="true"><use href="#tool-${id}"/></svg>${label}</a>`).join("");
    const page = chat.replace("<!--cards-->", () => links)
      .replace("<!--setup-->", () => setupTabs)
      .replaceAll("{{count}}", String(tools.length)).replace("{{year}}", String(year))
      .replace("<!--catalog-->", () => `<script type="application/json" id="catalog">${json(tools)}</script>
        <script type="module">${search}</script>`);
    return landingHead(site) + `</script><script>${OPENING_FLAG}</script>` + page;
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
  const { signature, directory, pages } = build.DESIGN;
  const tools = path === "/tools";
  return page
    .replace("</head>", () => `<style>${tools ? directory : pages}</style></head>`)
    .replace("</body>", () => `<script type="module">${build.DESIGN.pagesClient}</script></body>`)
    .replace("</footer>", () => tools ? "</footer>" + signature : signature + "</footer>");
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
async function demoPanel(url, worker, [, name, , args = {}]) {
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
  const offer = await rpc("tools/call", { name, arguments: args });
  return { panelHtml: withDemoSettings(build.UI_HTML), offer };
}

// A same-origin demo, never a proxy for arbitrary MCP arguments or files.
export async function livePanel(request, url, worker) {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "same-origin",
    "x-robots-tag": "noindex",
  };
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response(null, { status: 405, headers: { ...headers, allow: "GET, HEAD" } });
  const origin = request.headers.get("origin");
  const source = request.headers.get("sec-fetch-site");
  if ((origin && origin !== url.origin) || (source && source !== "same-origin" && source !== "none"))
    return new Response(null, { status: 403, headers });
  const query = [...url.searchParams];
  const example = query.length === 1 && query[0][0] === "tool" &&
    examples.find(([key]) => key === query[0][1]);
  if (!example) return new Response(null, { status: 400, headers });
  return new Response(request.method === "HEAD" ? null : JSON.stringify(await demoPanel(url, worker, example)), { headers });
}

export async function compareApps(url, worker) {
  const example = examples.find(([key]) => key === url.searchParams.get("tool")) || examples[0];
  const [id, , prompt] = example;
  const { panelHtml: panel, offer } = await demoPanel(url, worker, example);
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
    },
  });
}
