import { iconLinks, shareImage, shareImageAlt, wordmarkSvg } from "../brand.js";
import { projectLinks } from "../ui/project-links.js";
import { siteTools, toolIllustration } from "./site-tools.js";
import { toolPrefetch } from "./landing.js";

const escape = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const cards = siteTools.map(t => {
  return `<a class="tool" href="${escape(t.path)}" data-tool="${escape(t.id)}" data-category="${escape(t.category)}">${toolIllustration(t.id)}<div><h2>${escape(t.name)}</h2><p>${escape(t.tagline)}</p></div><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></a>`;
}).join("");

export function renderToolsPage(origin) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="preload" as="font" href="/fonts/inter.woff2" type="font/woff2" crossorigin fetchpriority="high">
<title>All tools | ToolDrawer</title>
<meta name="description" content="Browse free tools for audio, images and video. Pick a tool and open it in your browser.">
<link rel="canonical" href="${escape(origin)}/tools">
<meta property="og:image" content="${escape(origin)}${shareImage}">
<meta property="og:image:alt" content="${escape(shareImageAlt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${escape(origin)}${shareImage}">
${iconLinks}
${toolPrefetch()}<style>@font-face{font-family:Inter;src:url(/fonts/inter.woff2) format("woff2");font-weight:100 900;font-display:swap}*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0}a{text-decoration:none}nav,main,footer{margin:auto}nav,footer,.title{display:flex;align-items:center;justify-content:space-between;gap:16px}nav a{display:flex;align-items:center;min-height:44px}.td-wordmark{height:auto}h1,h2,p{margin:0}button{letter-spacing:inherit}.grid{display:grid}.tool{position:relative;display:flex;align-items:center}h2{text-wrap:balance}.tool p{text-wrap:pretty}</style>
</head>
<body id="top">
<header><nav aria-label="Primary"><a href="/" aria-label="ToolDrawer home">${wordmarkSvg}</a>${projectLinks}<a class="add-ai" href="/install">Add to AI</a></nav></header>
<main>
<div class="title"><h1>All tools</h1></div>
<div id="tools" class="grid">${cards}</div>
</main>
<footer><a href="/">← Home</a><a href="/support">Help</a><a href="#top">Back to top ↑</a></footer>
</body></html>`;
}
