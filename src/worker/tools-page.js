import { iconLinks, shareImage, shareImageAlt, wordmarkSvg } from "../brand.js";
import { projectLinks } from "../project-links.js";
import { categoriesFor } from "../tools/categories.js";
import { desktopBeta } from "../website.js";
import { siteTools as publishedTools, toolIllustration } from "./site-tools.js";
import { toolPrefetch } from "./landing.js";

const escape = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
function directory(siteTools) {
  const categories = categoriesFor(siteTools);
  const categoryChips = categories.map((c, i) =>
    `<button type="button" class="dir-cat" data-dir-cat="${escape(c.id)}" aria-pressed="${i === 0 ? "true" : "false"}" tabindex="${i === 0 ? "0" : "-1"}">${escape(c.label)}<span class="dir-n">${c.count}</span></button>`
  ).join("");
  const cards = siteTools.map((t, i) => {
    const aliases = t === desktopBeta ? ` data-dir-beta="${escape(t.aliases)}"` : "";
    return `<a class="tool" href="${escape(t.path)}" data-tool="${escape(t.id)}" data-category="${escape(t.category)}"${aliases}>${toolIllustration(t.id, { lazy: i >= 8 })}<div><h2>${escape(t.name)}</h2><p>${escape(t.tagline)}</p></div><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></a>`;
  }).join("");
  return { siteTools, cards, categoryChips };
}
const ordinary = directory(publishedTools);
const preview = desktopBeta ? directory([...publishedTools, desktopBeta]) : ordinary;

export function renderToolsPage(origin, beta = true) {
  const { siteTools, cards, categoryChips } = beta ? preview : ordinary;
  const TOOLS_TITLE = "All tools | ToolDrawer";
  const TOOLS_DESCRIPTION = `Browse ${siteTools.length} free tools for audio, images and video. Pick a tool and open it in your browser.`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="preload" as="font" href="/fonts/inter.woff2" type="font/woff2" crossorigin fetchpriority="high">
<title>${escape(TOOLS_TITLE)}</title>
<meta name="description" content="${escape(TOOLS_DESCRIPTION)}">
<link rel="canonical" href="${escape(origin)}/tools">
<meta property="og:title" content="${escape(TOOLS_TITLE)}">
<meta property="og:description" content="${escape(TOOLS_DESCRIPTION)}">
<meta property="og:url" content="${escape(origin)}/tools">
<meta property="og:type" content="website">
<meta property="og:site_name" content="ToolDrawer">
<meta property="og:image" content="${escape(origin)}${shareImage}">
<meta property="og:image:alt" content="${escape(shareImageAlt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escape(TOOLS_TITLE)}">
<meta name="twitter:description" content="${escape(TOOLS_DESCRIPTION)}">
<meta name="twitter:image" content="${escape(origin)}${shareImage}">
${iconLinks}
${toolPrefetch()}<style>@font-face{font-family:Inter;src:url(/fonts/inter.woff2) format("woff2");font-weight:100 900;font-display:swap}*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0}a{text-decoration:none}nav,main,footer{margin:auto}nav,footer,.title{display:flex;align-items:center;justify-content:space-between;gap:16px}nav a{display:flex;align-items:center;min-height:44px}.td-wordmark{height:auto}h1,h2,p{margin:0}button{letter-spacing:inherit}.grid{display:grid}.tool{position:relative;display:flex;align-items:center}h2{text-wrap:balance}.tool p{text-wrap:pretty}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}</style>
<noscript><style>.dir-controls{display:none!important}</style></noscript>
</head>
<body id="top">
<header><nav aria-label="Primary"><a href="/" aria-label="ToolDrawer home">${wordmarkSvg}</a>${projectLinks}<a class="add-ai" href="/install">Add to AI</a></nav></header>
<main>
<div class="title"><h1>All tools</h1><span class="dir-total" id="dirTotal">${siteTools.length} tools</span></div>
<div class="dir-controls" id="dirControls">
<div class="dir-search" id="dirSearchBox">
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>
<input id="dirSearch" type="search" placeholder="Search ${siteTools.length} tools by job or name" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" aria-label="Search tools" aria-controls="tools">
<button type="button" class="dir-clear" id="dirClear" aria-label="Clear search" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button>
<kbd class="dir-kbd" aria-hidden="true">/</kbd>
</div>
${siteTools.length >= 25 ? `<div class="dir-cats" id="dirCats" role="group" aria-label="Filter by category">${categoryChips}</div>` : ""}
</div>
<div class="dir-note" id="dirNote" hidden></div>
<p class="sr-only" id="dirStatus" role="status"></p>
<div id="tools" class="grid">${cards}</div>
<div class="dir-more" id="dirMore" hidden><button type="button" class="dir-more-btn" data-dir-show-all></button></div>
</main>
<footer><a href="/">← Home</a><a href="/support">Help</a><a href="#top">Back to top ↑</a></footer>
</body></html>`;
}
