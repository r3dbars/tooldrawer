// The homepage <head>: title, share tags and the JSON-LD tool list.
// The page body lives in site.js.
// Writing rule: plain words, short sentences, and no em dashes anywhere.

import { websiteApps } from "../website.js";
import registry from "../../server.json" with { type: "json" };
import { iconLinks, shareImage, shareImageAlt } from "../brand.js";
import { BRAND } from "./catalog.js";
import { websiteCatalog } from "./site-tools.js";
import { DESIGN, STATIC_ASSETS, SITE_TOOL_CHUNKS } from "./html.generated.js";

const ESC_TEST = /[&<>"']/;
const ESC_ALL = /[&<>"']/g;
const ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function esc(value) {
  const s = String(value ?? "");
  return ESC_TEST.test(s) ? s.replace(ESC_ALL, (c) => ESC_MAP[c]) : s;
}

const SAFE_JSON_TEST = /[<>&]/;
const SAFE_JSON_ALL = /[<>&]/g;
const SAFE_JSON_MAP = { "<": "\\u003c", ">": "\\u003e", "&": "\\u0026" };

function safeJson(value) {
  const json = JSON.stringify(value);
  return SAFE_JSON_TEST.test(json) ? json.replace(SAFE_JSON_ALL, (c) => SAFE_JSON_MAP[c]) : json;
}

const JSON_STR_TEST = /[\\"<>&\u0000-\u001f\ud800-\udfff]/;

function safeJsonFragment(value) {
  return JSON_STR_TEST.test(value) ? safeJson(value).slice(1, -1) : value;
}

const TITLE = "ToolDrawer | Free AI tools that run on your device";
export const DESCRIPTION =
  "Free AI tools that run on your device: text to speech, speech to text, background removal, audio cleanup, image upscaling, captions, video editing, speaker labels and music removal. No account needed.";

const SITE_TOKEN = "__TOOLDRAWER_SITE_ORIGIN__";
const JSON_LD_PARTS = safeJson({
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization", "@id": `${SITE_TOKEN}/#organization`, name: BRAND.name, url: `${SITE_TOKEN}/`,
      logo: `${SITE_TOKEN}/icon-512.png`,
      sameAs: [registry.repository.url, "https://www.npmjs.com/package/tooldrawer"],
    },
    {
      "@type": "WebSite", "@id": `${SITE_TOKEN}/#website`, name: BRAND.name, url: `${SITE_TOKEN}/`, description: DESCRIPTION,
      publisher: { "@id": `${SITE_TOKEN}/#organization` },
    },
    {
      "@type": "ItemList",
      name: "Available ToolDrawer tools",
      itemListElement: websiteCatalog.map((tool, index) => ({
        "@type": "ListItem", position: index + 1, url: SITE_TOKEN + tool.path, name: websiteApps[tool.id],
      })),
    },
  ],
}).split(SITE_TOKEN);

const ESC_TITLE = esc(TITLE);
const ESC_DESCRIPTION = esc(DESCRIPTION);
const ESC_OG_TITLE = esc(`${BRAND.name}: ${BRAND.slogan}`);
const ESC_BRAND_NAME = esc(BRAND.name);
const ESC_SHARE_ALT = esc(shareImageAlt);

const HEAD_P0 = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<link rel="preload" as="font" href="${DESIGN.displayFont}" type="font/woff2" crossorigin>
<title>${ESC_TITLE}</title>
<meta name="description" content="${ESC_DESCRIPTION}">
<link rel="canonical" href="`;

const HEAD_P1 = `/">
${iconLinks}
<meta name="theme-color" content="#050506">
<meta name="color-scheme" content="light dark">
<meta property="og:title" content="${ESC_OG_TITLE}">
<meta property="og:description" content="${ESC_DESCRIPTION}">
<meta property="og:url" content="`;

const HEAD_P2 = `/">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${ESC_BRAND_NAME}">
<meta property="og:image" content="`;

const HEAD_P3 = `${shareImage}">
<meta property="og:image:alt" content="${ESC_SHARE_ALT}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="`;

const HEAD_P4 = `${shareImage}">
<meta name="twitter:image:alt" content="${ESC_SHARE_ALT}">
<link rel="alternate" type="application/json" href="/tools.json" title="ToolDrawer tools and MCP schemas">
<link rel="alternate" type="text/plain" href="/llms.txt" title="ToolDrawer for agents">
<meta name="twitter:title" content="${ESC_OG_TITLE}">
<meta name="twitter:description" content="${ESC_DESCRIPTION}">
`;

// Warm just the destination someone is about to open. The browser can fetch the
// document on intent, and the same files the page declares can start beside it.
export function toolPrefetch() {
  const { shared = [], later = [], ...families } = SITE_TOOL_CHUNKS;
  const common = [
    ...["/tools.css", "/tools.js"].map(route => route + "?v=" + STATIC_ASSETS[route].version),
    ...shared, ...later,
  ];
  const paths = websiteCatalog.map(tool => tool.path);
  return `<script type="speculationrules">${safeJson({
    prefetch: [{ where: { href_matches: paths }, eagerness: "moderate" }],
  })}</script>
<script>(() => {
  const paths=${safeJson(paths)},common=${safeJson(common)},groups=${safeJson(families)},sent=new Set();
  function warm(e){
    const a=e.target.closest?.("a[href]"),c=navigator.connection;
    if(!a||a.origin!==location.origin||!paths.includes(a.pathname)||c?.saveData||/2g|3g/.test(c?.effectiveType))return;
    const group=groups[a.pathname.slice(1)]||groups.studio||[];
    for(const url of [...common,...group]){
      if(sent.has(url))continue;
      sent.add(url);
      fetch(url,{priority:"low"}).then(r=>r.blob()).catch(()=>sent.delete(url));
    }
  }
  let timer;
  document.addEventListener("pointerover",e=>{
    if(e.pointerType!=="mouse")return;
    clearTimeout(timer);
    timer=setTimeout(()=>warm(e),100);
  });
  document.addEventListener("pointerout",()=>clearTimeout(timer));
  // Opening the drawer focuses its first link, even before a choice.
  // Keyboard activation still starts the request before navigation.
  document.addEventListener("keydown",e=>{if(e.key==="Enter")warm(e)});
  // Touching a link is often just the start of a swipe. Wait for a tap.
  document.addEventListener("pointerdown",e=>{if(e.pointerType!=="touch")warm(e)},{passive:true});
  document.addEventListener("pointerup",e=>{if(e.pointerType==="touch")warm(e)},{passive:true});
})()</script>
`;
}

export function landingHead(site) {
  const escSite = esc(site);
  return HEAD_P0 + escSite + HEAD_P1 + escSite + HEAD_P2 + escSite + HEAD_P3 + escSite + HEAD_P4 +
    toolPrefetch() + '<script type="application/ld+json">' + JSON_LD_PARTS.join(safeJsonFragment(site));
}
