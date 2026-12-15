// Separate, local-only entry point. All tools and protocol endpoints use the normal Worker.
import worker from "../../src/worker/index.js";
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { websiteApps } from "../../src/website.js";
import comparisonPage from "./compare.html";
import host from "./host.client.js";
import layout from "./home.html";
import css from "./home.css";
import pictures from "./pictures.css";
import directory from "./directory.css";
import apps from "./apps.css";
import keys from "./transport.css";
import visuals from "./visuals.client.js";
import client from "./home.client.js";
import search from "./rank.client.js";
import initial from "./drawer.svg";
import markCss from "./mark.css";
import animateMark from "./mark.client.js";
import signature from "./signature.svg";
import waves from "./waves.json";
import icons from "./icons.json";

const wordmark = `<span class="atelier-name" aria-hidden="true">${initial}<span>oolDrawer</span></span>`;
const tools = TOOLS_CATALOG.filter((t) => t.status === "live").map(
  ({ id, name, path, category, tagline, tags }) => ({
    id,
    name: websiteApps[id] || name,
    path,
    category,
    tagline,
    tags,
  }),
);
const paths = new Set(tools.map((t) => t.path));
const json = (data) => JSON.stringify(data).replaceAll("<", "\\u003c");
// Retain the same home link on the directory and inside every standalone tool.
function inline(page, style) {
  return page
    .replace(
      /(<a [^>]*aria-label="ToolDrawer home"[^>]*>).*?<\/a>/s,
      (_, link) => link + wordmark + "</a>",
    )
    .replace(
      "</head>",
      () => `<style>${style}${pictures}
      nav a[aria-label="ToolDrawer home"] {
        width:auto; display:inline-flex; align-items:center; gap:8px; white-space:nowrap;
        color:inherit; text-decoration:none; font:540 16px/1.5 Inter,system-ui,sans-serif; letter-spacing:-.018em;
        background:none;
      }
      ${markCss}
      nav a[aria-label="ToolDrawer home"] .atelier-name > svg {width:.73em;height:.73em}
      @media(max-width:380px){nav .atelier-name{font-size:18px}}
    </style></head>`,
    );
}

function homepage(page) {
  const head = page
    .slice(0, page.indexOf("<style>"))
    .replace("#5421e2", "#ffffff")
    .replace('name="color-scheme" content="light"', 'name="color-scheme" content="light dark"');
  // Use the current, production connector URLs, commands and instructions.
  const setup = page
    .slice(page.indexOf('<div class="tabs" role="tablist"'), page.indexOf('<div class="drop-veil"'))
    .replace(/<\/div>\s*<\/div>\s*$/, "");
  const content = layout
    .replace("<!--motion-->", () => `<script>${animateMark}</script>`)
    .replace("<!--wordmark-->", () => wordmark)
    .replace("<!--signature-->", () => signature)
    .replace("<!--setup-->", () => setup)
    .replaceAll("{{count}}", tools.length);
  return `${head}<style>${markCss}${css}${pictures}</style></head>${content}
    <script type="module">
      const tools=${json(tools)}, waves=${json(waves)}, icons=${json(icons)};
      ${search}
      ${visuals}
      ${client}
    </script></body></html>`;
}

// Wrangler's local asset binding may ignore Range. Media elements then report
// a seekable interval of zero. Supply the missing byte range for sample MP3s.
async function sample(request, env) {
  const asset = await env.ASSETS.fetch(request);
  if (asset.status !== 200) return asset;
  const headers = new Headers(asset.headers);
  headers.set("accept-ranges", "bytes");
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range"));
  if (!range || !(range[1] || range[2])) return new Response(asset.body, { headers });
  const data = await asset.arrayBuffer(),
    size = data.byteLength;
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
  if (start > end)
    return new Response(null, { status: 416, headers: { "content-range": "bytes */" + size } });
  headers.set("content-range", `bytes ${start}-${end}/${size}`);
  headers.set("content-length", end - start + 1);
  return new Response(data.slice(start, end + 1), { status: 206, headers });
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

// A read-only phone link can exercise the local Worker with these five fixed
// examples. Request arguments never come from the query string or a user file.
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
async function compareApps(url, env, ctx) {
  const [id, name, prompt, args = {}] =
    examples.find(([key]) => key === url.searchParams.get("tool")) || examples[0];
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
      env,
      ctx,
    );
    const { result, error } = await response.json();
    if (error || !result) throw Error("Preview could not load " + method);
    return result;
  }
  const offer = await rpc("tools/call", { name, arguments: args });
  const { contents } = await rpc("resources/read", { uri: offer._meta.ui.resourceUri });
  const style = (apps + keys + pictures).replaceAll(".standalone", ".preview-panel");
  // Preserve embedded layout rules and the host bridge. Serve the panel's
  // first-party media and bundles from the same local preview as the website.
  const panel = contents[0].text
    .replace("<head>", () => "<head>" + comparisonBoot)
    .replace("<body>", '<body class="preview-panel">')
    .replace(
      "</head>",
      () => `<style>${style}
    @font-face{font-family:Inter;src:url(/fonts/inter.woff2);font-weight:100 900}
    .preview-panel .app{--sans:Inter,system-ui,sans-serif}
    .preview-panel .hd .brand svg{filter:var(--glyph)}
    .preview-panel .hd .sw-ico img{filter:var(--glyph)}
    ${examples.map(([key]) => `.preview-panel .sw-ico img[src$="/art/${key}.webp"]{content:url(/art/flat/${key}.svg)}`).join("")}
    .preview-panel .app .intro h1 {font-size:18px;font-weight:550}
    .preview-panel .hd .intro p {font-size:14px}
    </style></head>`,
    );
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

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method === "GET" && path === "/compare-apps") return compareApps(url, env, ctx);
    if (request.method === "GET" && Object.hasOwn(waves, path)) return sample(request, env);
    const response = await worker.fetch(request, env, ctx);
    if (
      request.method !== "GET" ||
      !response.ok ||
      !response.headers.get("content-type")?.startsWith("text/html") ||
      url.searchParams.has("classic") ||
      url.searchParams.get("tour") === "1" ||
      (path !== "/" && path !== "/tools" && !paths.has(path))
    )
      return response;
    let page = await response.text();
    if (paths.has(path) && url.searchParams.get("comparison") === "1")
      page = page.replace("<head>", () => "<head>" + comparisonBoot);
    const html = path === "/" ? homepage(page) : inline(page, path === "/tools" ? directory : apps + keys);
    const headers = new Headers(response.headers);
    for (const key of ["content-length", "etag", "content-encoding"]) headers.delete(key);
    headers.set("cache-control", "no-store");
    headers.set("x-robots-tag", "noindex");
    return new Response(html, { headers });
  },
};
