import { imageGenerator } from "../tools/image-generator-meta.js";
import { guideLinkText, pageData, renderGuide, renderGuideFacts } from "../guides.js";
import { SEARCH_PAGE_BY_PATH, plainText, linkedHtml, inToolAbove } from "../search-pages.js";
import { HOSTED_MCP_URL, AGENT_COMMANDS, LOCAL_PREFETCH, INSTALL_PATH, SETUP, listed } from "../connectors.js";
import { FIRST_DOWNLOAD } from "../setup-prompt.js";
import registry from "../../server.json" with { type: "json" };
import { iconLinks, shareImage, shareImageAlt } from "../brand.js";
import { siteFooter, siteHeader } from "../site-shell.js";
import { siteTools, toolIllustration, websiteCatalog } from "./site-tools.js";
import { websiteApps, websiteArt, websiteFacts, websiteIntros } from "../website.js";
import { retiredTool } from "../tools/tool-names.js";
import { TOOLS_CATALOG } from "./catalog.js";
import * as build from "./html.generated.js";

const ESC_TEST = /[\u2014&<>"']/;
const ESC_ALL = /[\u2014&<>"']/g;
const ESC_MAP = {
  "\u2014": " - ",
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value) {
  const s = String(value ?? "");
  return ESC_TEST.test(s) ? s.replace(ESC_ALL, (c) => ESC_MAP[c]) : s;
}

const ORIGIN_SPECIAL_RE = /[\u2014&<>"'\\\u0000-\u001f\ud800-\udfff]/;
const JSON_ESC_TEST = /[\\"<\u0000-\u001f\ud800-\udfff]/;
function jsonEscapeFragment(str) {
  return JSON_ESC_TEST.test(str) ? JSON.stringify(str).slice(1, -1).replaceAll("<", "\\u003c") : str;
}

const ESC_SHARE_ALT = escapeHtml(shareImageAlt);

// Precompute catalog partitions and path lookup once at module load.
const CATALOG = Array.isArray(TOOLS_CATALOG) ? TOOLS_CATALOG.filter(Boolean) : [];
const LIVE_TOOLS = [];
const LIVE_BY_PATH = new Map([[imageGenerator.path, imageGenerator]]);
for (let i = 0; i < CATALOG.length; i++) {
  const tool = CATALOG[i];
  if (tool.status === "live") {
    LIVE_TOOLS.push(tool);
    if (!LIVE_BY_PATH.has(tool.path)) LIVE_BY_PATH.set(tool.path, tool);
  }
}

const ORIGIN_TOKEN = "__TOOLDRAWER_ORIGIN__";
const HEAD_RE = /<title>.*?<\/title>\s*<meta name="description"[^>]*>/;
const ICON_RE = /<link rel="icon"[^>]*>/;

// Without scripts the page keeps its name and guide. The tool itself cannot run.
const NO_JS_STYLE = "<noscript><style>#tool-panels,.tool-info,#sound,.sw-end,#topbar .add-btn,#standaloneBar{display:none!important}#toolSwitch{pointer-events:none}</style></noscript>";
const NO_JS_NOTICE = '<noscript><p class="js-notice">Enable JavaScript to run the tool on your device. <a href="/support">Get help</a></p></noscript>';
const toolRouteMetaCache = Object.create(null);

const STARTING_TOOLS_COUNT = Object.keys(websiteApps).filter(id => LIVE_TOOLS.some(t => t.id === id)).length;

function getToolRouteMeta(tool) {
  let meta = toolRouteMetaCache[tool.id];
  if (meta) return meta;
  const { title, description, schema } = pageData(tool.id, ORIGIN_TOKEN);
  const escTitle = escapeHtml(title);
  const escDesc = escapeHtml(description);
  const escName = escapeHtml(websiteApps[tool.id] || tool.name);
  const escPath = escapeHtml("/" + tool.id);
  const beta = tool === imageGenerator;
  const escImgPath = beta ? "/art/tools/generate-image.svg" : escapeHtml("/art/share/" + tool.id + ".png");
  const schemaParts = (JSON.stringify(schema).replaceAll("<", "\\u003c") + "</script>").split(ORIGIN_TOKEN);
  const kind = tool.id === "voice" ? "voice" : tool.id === "transcribe" ? "transcribe" : "studio";
  // The tool cannot start without its own chunks, so they load beside tools.css
  // at the priority of any module. Low priority held them back a round trip.
  const { shared, later } = build.SITE_TOOL_CHUNKS;
  const needChunk = build.SITE_NEED_CHUNKS?.[tool.id];
  const seed = {
    id: tool.id,
    mcpToolName: tool.mcpToolName,
    label: websiteApps[tool.id] || tool.name,
    title: tool.name,
    path: tool.path,
    category: String(tool.category || "").toLowerCase(),
    model: websiteFacts[tool.id]?.model ?? tool.model,
    size: websiteFacts[tool.id]?.size ?? tool.size,
    blurb: (websiteFacts[tool.id]?.tagline ?? tool.tagline ?? "").replace(/\.$/, ""),
    shortDesc: tool.description || tool.tagline || "",
    ...(tool.aliases?.length ? { aliases: tool.aliases } : {}),
    ...(tool.accept ? { accept: tool.accept } : {}),
    ...(tool.pick ? { pick: tool.pick } : {}),
    ...(tool.formats ? { formats: tool.formats } : {}),
    ...(tool.multiple ? { multiple: true } : {}),
    ...(Object.hasOwn(websiteApps, tool.id) ? { websiteApp: true } : {}),
    ...(Object.hasOwn(websiteIntros, tool.id) ? { websiteIntro: websiteIntros[tool.id] } : {}),
    total: STARTING_TOOLS_COUNT,
    ...(needChunk ? { needChunk } : {}),
  };
  const preloads = [...shared, ...build.SITE_TOOL_CHUNKS[kind]].map(h => `<link rel="modulepreload" href="${h}">`).join("") +
    later.map(h => `<link rel="modulepreload" href="${h}" fetchpriority="low">`).join("") +
    `<script id="td-tool-data" type="application/json">${JSON.stringify(seed).replaceAll("<", "\\u003c")}</script>`;
  meta = {
    id: tool.id,
    h0: `<title>${escTitle}</title>\n<meta name="description" content="${escDesc}">\n<link rel="canonical" href="`,
    h1: `${escPath}">\n<meta property="og:title" content="${escTitle}">\n<meta property="og:description" content="${escDesc}">\n<meta property="og:url" content="`,
    h2: `${escPath}">\n<meta property="og:type" content="website">\n<meta property="og:site_name" content="ToolDrawer">\n<meta property="og:image" content="`,
    h3: beta ? `${escImgPath}">\n<meta name="robots" content="noindex">\n` : `${escImgPath}">\n<meta property="og:image:alt" content="ToolDrawer ${escName} icon">\n<meta name="twitter:card" content="summary_large_image">\n<link rel="alternate" type="text/markdown" href="`,
    h4: beta ? `<script type="application/ld+json">` : `${escPath}.md" title="Markdown guide">\n<link rel="alternate" type="application/json" href="/tools.json" title="ToolDrawer tool catalog">\n<script type="application/ld+json">`,
    schemaParts,
    h5: `\n${NO_JS_STYLE}`,
    preloads,
    // The same heading and empty panel the app builds, so starting it moves nothing.
    h1Open: `<h1 aria-label="${escName}">`,
    switchAria: `aria-label="Switch tool. ${escName} is open."`,
    switchIcon: websiteArt(tool.id, { lazy: false }),
    switchName: `id="toolSwitchName">${escName}<`,
    pTag: `<p>${escapeHtml(websiteIntros[tool.id] ?? tool.tagline)}</p>`,
    panel: `<main data-panel="${tool.id}"></main>`,
    guideBlock: `<section id="tool-guide" data-tool="${tool.id}">
      ${renderGuide(tool.id)}</section>`,
  };
  toolRouteMetaCache[tool.id] = meta;
  return meta;
}

function toolHead(meta, site) {
  const special = ORIGIN_SPECIAL_RE.test(site);
  const escOrigin = special ? escapeHtml(site) : site;
  const jsonOrigin = special ? jsonEscapeFragment(site) : site;
  return (
    meta.h0 +
    escOrigin +
    meta.h1 +
    escOrigin +
    meta.h2 +
    escOrigin +
    meta.h3 +
    (meta.id === imageGenerator.id ? "" : escOrigin) +
    meta.h4 +
    meta.schemaParts.join(jsonOrigin) +
    meta.h5
  );
}

// index.js keeps the encoded page for each site and path.
// The embedded MCP document never passes through this renderer.
export function injectAppRouteMeta(html, pathname, origin) {
  const meta = getToolRouteMeta(LIVE_BY_PATH.get(pathname));
  return renderApp(html, meta, toolHead(meta, String(origin)), meta.guideBlock);
}

function renderApp(html, meta, head, guide) {
  return html
    .replace(HEAD_RE, () => head)
    .replace(ICON_RE, iconLinks)
    .replace("<!--TOOL_PRELOADS-->", () => meta.preloads)
    .replace("<body>", '<body class="standalone">')
    .replace('id="topbar" aria-label="ToolDrawer" hidden', 'id="topbar" aria-label="ToolDrawer"')
    .replace("<h1>", () => meta.h1Open)
    .replace('aria-label="Switch tool. Text to Speech is open."', () => meta.switchAria)
    .replace('id="toolSwitchIcon" aria-hidden="true">', (slot) => slot + meta.switchIcon)
    .replace('id="toolSwitchName">Text to Speech<', () => meta.switchName)
    .replace("<p></p>", () => meta.pTag)
    .replace('<div id="tool-panels">', (slot) => slot + meta.panel)
    .replace("<!--TOOL_GUIDE-->", () => NO_JS_NOTICE + guide);
}

// ---------- Task pages ----------
// A task page is the tool's own page under a search-shaped headline, with
// honest notes and real questions below the tool. The app reads the tool from
// the path (src/search-paths.js), so the tool works exactly as on its own page.
const SEARCH_CSS = `<style>
.sp-hero{max-width:var(--page-width,832px);margin:0 auto;padding:clamp(4px,1.5vw,12px) 0 clamp(12px,2.4vw,22px);font-family:var(--sans);color:var(--text)}
.sp-hero h1{margin:0;font-size:clamp(26px,5vw,40px);line-height:1.1;font-weight:560;letter-spacing:-.035em;text-wrap:balance}
.sp-hero p{margin:10px 0 0;max-width:62ch;color:var(--soft);font-size:16px;line-height:1.45;letter-spacing:-.01em;text-wrap:pretty}
#search-page{max-width:var(--page-width,832px);margin:8px auto 0;padding:20px 0 28px;color:var(--soft);font:400 16px/1.6 var(--sans)}
#search-page h2{margin:26px 0 6px;color:var(--text);font-size:18px;line-height:1.3;font-weight:560;letter-spacing:-.02em;text-wrap:balance}
#search-page>section:first-child>h2{margin-top:0}
#search-page h3{margin:16px 0 2px;color:var(--text);font-size:16px;line-height:1.4;font-weight:560}
#search-page p{margin:0 0 8px;max-width:68ch}
#search-page dl{margin:12px 0;max-width:68ch;overflow-wrap:anywhere;font-size:14px}
#search-page dl div{display:grid;grid-template-columns:5.4em minmax(0,1fr);gap:10px;padding:7px 0}
#search-page dl div+div{border-top:1px solid #1d1e24}
#search-page dt{color:var(--mute);font-weight:500}
#search-page dd{margin:0;color:var(--text)}
#search-page :is(ol,ul){margin:6px 0 8px;padding-left:1.4em;max-width:68ch}
#search-page li{margin-block:4px;padding-left:2px}
#search-page pre{margin:6px 0 10px;padding:12px 14px;white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid var(--line);border-radius:10px;color:var(--text);font:400 13px/1.5 var(--mono)}
#search-page pre code{font:inherit}
.word{display:inline-block;max-width:100%;overflow-wrap:anywhere}
#search-page a{color:var(--text);text-decoration-color:var(--line-strong);text-underline-offset:3px}
#search-page nav{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
#search-page nav a{display:inline-flex;align-items:center;min-height:44px;padding:10px 14px;border-radius:12px;background:var(--card-2);line-height:1.35;text-decoration:none;font-weight:500}
@media(hover:hover){#search-page a:hover{text-decoration-color:var(--td-accent,currentColor)}#search-page nav a:hover{background:var(--line-strong)}}
@media print{.sp-hero,#search-page{max-width:none}}
</style>`;

const ANSWER_FIRST_CSS = SEARCH_CSS.replaceAll("#search-page", ":is(#search-page,#search-first)");

const TOOL_BY_ID = new Map(LIVE_TOOLS.map((tool) => [tool.id, tool]));
// A command wraps between its parts, never at the hyphens inside an option.
const codeWords = (code) => escapeHtml(code).replace(/\S+/g, '<span class="word">$&</span>');
const searchText = (text) => linkedHtml(text, escapeHtml);
const stepText = (text) => searchText(inToolAbove(text));

function searchSection({ h, p = [], steps, list, code, after }) {
  const items = steps || list;
  const tag = steps ? "ol" : "ul";
  return `<section><h2>${escapeHtml(h)}</h2>${p.map((text) => `<p>${searchText(text)}</p>`).join("")}${
    items ? `<${tag}>${items.map((text) => `<li>${stepText(text)}</li>`).join("")}</${tag}>` : ""
  }${code ? `<pre tabindex="0"><code>${codeWords(code)}</code></pre>` : ""}${after ? `<p>${searchText(after)}</p>` : ""}</section>`;
}

const searchBodyCache = new Map();
function searchBody(page) {
  let parts = searchBodyCache.get(page.path);
  if (parts) return parts;
  const tool = TOOL_BY_ID.get(page.tool);
  const name = escapeHtml(websiteApps[page.tool] || tool.name);
  const faq = page.faq.map(({ q, a }) => `<h3>${escapeHtml(q)}</h3><p>${searchText(a)}</p>`).join("");
  const related = page.related.map((path) => `<a href="${escapeHtml(path)}">${escapeHtml(guideLinkText(path))}</a>`).join("");
  const sections = page.sections.map(searchSection);
  // The answer goes above the tool when the tool alone cannot give it.
  const first = page.answerFirst ? `<div id="search-first" data-search-page="${page.tool}">${sections.shift()}</div>\n` : "";
  parts = {
    hero: `<header class="sp-hero" id="search-hero" data-search-page="${page.tool}"><h1>${escapeHtml(page.h1)}</h1><p>${escapeHtml(page.lede)}</p></header>\n${first}`,
    article: `\n<article id="search-page" data-search-page="${page.tool}" aria-label="About ${name}">${sections.join("")}
      <section><h2>Questions</h2>${faq}</section>
      <section><h2>Tool details</h2>
        <p><a href="${escapeHtml(tool.path)}" target="_blank" rel="noopener">${name}</a> runs for free on your device. No account needed.</p>
        ${renderGuideFacts(page.tool)}</section>
      <section><h2>More free tools</h2><nav aria-label="Related guides and tools">${related}<a href="/tools">All tools</a></nav></section></article>`,
  };
  searchBodyCache.set(page.path, parts);
  return parts;
}

function searchHead(page, tool, origin) {
  const url = origin + page.path;
  const app = pageData(tool.id, origin).schema;
  const { "@context": context, ...appNode } = app;
  const ld = {
    "@context": context,
    "@graph": [
      {
        "@type": "FAQPage",
        "@id": url + "#page",
        url,
        name: page.h1,
        description: page.lede,
        isPartOf: { "@id": origin + "/#website" },
        about: { "@id": app["@id"] },
        mainEntity: page.faq.map(({ q, a }) => ({
          "@type": "Question",
          name: q,
          acceptedAnswer: { "@type": "Answer", text: plainText(a) },
        })),
      },
      appNode,
    ],
  };
  const title = escapeHtml(page.title);
  const desc = escapeHtml(page.description);
  const escUrl = escapeHtml(url);
  return `<title>${title}</title>
<meta name="description" content="${desc}">
<link rel="canonical" href="${escUrl}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${desc}">
<meta property="og:url" content="${escUrl}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="ToolDrawer">
<meta property="og:image" content="${escapeHtml(origin + "/art/share/" + tool.id + ".png")}">
<meta property="og:image:alt" content="ToolDrawer ${escapeHtml(websiteApps[tool.id] || tool.name)} icon">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${desc}">
<link rel="alternate" type="text/markdown" href="${escUrl}.md" title="Markdown guide">
<link rel="alternate" type="application/json" href="/tools.json" title="ToolDrawer tool catalog">
<script type="application/ld+json">${JSON.stringify(ld).replaceAll("<", "\\u003c")}</script>
${NO_JS_STYLE}${page.answerFirst ? ANSWER_FIRST_CSS : SEARCH_CSS}`;
}

/** The HTML for a task page, or null when the path is not one. */
export function renderSearchPage(html, pathname, origin) {
  const page = SEARCH_PAGE_BY_PATH.get(pathname);
  const tool = page && TOOL_BY_ID.get(page.tool);
  if (!tool) return null;
  const site = String(origin);
  const { hero, article } = searchBody(page);
  // Keep the mount for tool switches without duplicating the guide on the task page.
  const mount = `<section id="tool-guide" data-tool="${tool.id}" hidden></section>`;
  // One h1 per page: the search headline. The tool switcher heading steps down to h2.
  return renderApp(html, getToolRouteMeta(tool), searchHead(page, tool, site), mount + article)
    .replace(/<h1(.*?)<\/h1>/s, "<h2$1</h2>")
    .replace('<div class="app" id="app">', (app) => hero + app);
}

const SHELL_HEAD = `${iconLinks}
<style>:root{--mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace}*,*::before,*::after{box-sizing:border-box}html{-webkit-text-size-adjust:100%}body{margin:0;overflow-wrap:anywhere}.skip{position:absolute;top:-10rem;left:var(--gutter);z-index:20;padding:8px 14px;text-decoration:none}.skip:focus{top:10px}.content{margin:auto}.eyebrow{display:flex;align-items:center}.eyebrow::before{content:"";flex:none;border-radius:99px}h1,h2,h3{text-wrap:balance}.lead{margin:0;max-width:62ch}p{text-wrap:pretty}.codebox{display:flex;align-items:center;justify-content:space-between}.codebox code{user-select:all;-webkit-user-select:all}.codebox .copy{margin-left:auto}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,295px),1fr))}.card{min-width:0}.card-head{display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:6px 10px}.tag{display:inline-block}.cta-row{display:flex;flex-wrap:wrap}.btn,.copy{display:inline-flex;align-items:center;justify-content:center;cursor:pointer;text-decoration:none}.copy[hidden]{display:none}.callout p{margin:0}@media (max-width:420px){.codebox{flex-direction:column;align-items:stretch}}</style></head><body><a class="skip" href="#main">Skip to content</a>${siteHeader}`;

// A link such as /docs#listings names a topic heading. Browsers open a closed
// topic only for a target inside it, so open the one the link names.
const OPEN_LINKED_TOPIC = `
    <script>
      (() => {
        function showTopic() {
          const target = document.getElementById(location.hash.slice(1));
          const topic = target?.closest("details.topic");
          if (topic) {
            topic.open = true;
            target.scrollIntoView();
          }
        }
        window.addEventListener("hashchange", showTopic);
        // Paper cannot unfold a topic, so print them all, then close them again.
        let unfolded = [];
        window.addEventListener("beforeprint", () => {
          unfolded.push(...document.querySelectorAll("details:not([open])"));
          for (const fold of unfolded) fold.open = true;
        });
        window.addEventListener("afterprint", () => {
          for (const fold of unfolded) fold.open = false;
          unfolded = [];
        });
        showTopic();
      })();
    </script>`;

const SHELL_AFTER_BODY = `
</main>
${siteFooter}
</body>
</html>`;

// index.js keeps the encoded page for each site and path.
function makeOriginPageRenderer({ title, description, pathname, bodyParts }) {
  const escTitle = escapeHtml(title);
  const escDescription = escapeHtml(description);
  const escPath = escapeHtml(pathname);

  const s0 = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#050506">
<title>${escTitle}</title>
<meta name="description" content="${escDescription}">
<link rel="canonical" href="`;

  const s1 = `${escPath}">
<meta property="og:title" content="${escTitle}">
<meta property="og:description" content="${escDescription}">
<meta property="og:url" content="`;

  const s2 = `${escPath}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="ToolDrawer">
<meta property="og:image" content="`;

  const midPrefix = `${shareImage}">
<meta property="og:image:alt" content="${ESC_SHARE_ALT}">
<meta name="twitter:card" content="summary_large_image">
<link rel="preload" as="font" href="${build.DESIGN.font}" type="font/woff2" crossorigin>
<meta name="twitter:title" content="${escTitle}">
<meta name="twitter:description" content="${escDescription}">
${SHELL_HEAD}
<main class="content" id="main" tabindex="-1">
  `;

  // Each break in the body is a caller-specific origin, escaped below.
  const body = [...bodyParts];
  body[0] = midPrefix + body[0];
  body[body.length - 1] += SHELL_AFTER_BODY;

  return function renderPage(origin) {
    const escOrigin = escapeHtml(origin);
    const escCanonOrigin = origin == null ? String(origin) : escOrigin;
    return s0 + escCanonOrigin + s1 + escCanonOrigin + s2 + escOrigin + body.join(escOrigin);
  };
}

/** The 404 page for a browser. It names a retired tool, and never repeats the requested path. */
export function renderNotFoundPage(pathname) {
  const retired = retiredTool(pathname.replace(/\.md$/, ""));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#050506">
<meta name="robots" content="noindex">
<title>Page not found | ToolDrawer</title>
${SHELL_HEAD}
<main class="content" id="main" tabindex="-1">
  <h1>Page not found</h1>
  <p class="lead">${escapeHtml(retired ? retired.message : "The address may be mistyped, or the page may have moved.")} These free tools run in your browser.</p>
  <ul class="tool-rows">${siteTools.map(tool =>
    `<li><a href="${escapeHtml(tool.path)}">${toolIllustration(tool.id)}<span><strong>${escapeHtml(tool.name)}</strong> ${escapeHtml(tool.tagline)}</span></a></li>`).join("")}</ul>${SHELL_AFTER_BODY}`
    .replace("</head>", () => `<style>${build.DESIGN?.pages ?? ""}
.content .tool-rows{list-style:none;margin:24px 0 0;padding:0}.tool-rows li+li{margin:4px 0 0}.tool-rows a{display:flex;align-items:center;gap:14px;margin-inline:-12px;padding:10px 12px;border-radius:12px;font-size:14px;line-height:1.45;color:var(--dim);text-decoration:none}.tool-rows img{flex:none;width:52px;height:52px;object-fit:contain;background:#17171c;border-radius:17%;box-shadow:inset 0 1px #34343a,0 2px #303039}.tool-rows strong{display:block;font-size:16px}.tool-rows a:hover{background:var(--panel)}</style></head>`);
}

function renderCatalogCard(tool) {
  const href = typeof tool.path === "string" && tool.path.startsWith("/") ? tool.path : `/${tool.id}`;
  const meta = [tool.model, tool.size].filter(Boolean).map(text => `<span>${escapeHtml(text)}</span>`).join("");
  return `<div class="card">
        <span class="tag">${escapeHtml(tool.mcpToolName || tool.id)}</span>
        <h3><a href="${escapeHtml(href)}">${escapeHtml(websiteApps[tool.id] || tool.name)}</a></h3>
        <p>${escapeHtml(tool.tagline || tool.description || "")}</p>
        ${tool.examplePrompt ? `<p class="prompt">"${escapeHtml(tool.examplePrompt)}"</p>` : ""}
        ${meta ? `<p class="meta">${meta}</p>` : ""}
      </div>`;
}

function copyBlock(value, kind) {
  return `<div class="codebox">
      <code>${escapeHtml(value)}</code>
      <button type="button" class="copy ${escapeHtml(kind)}" aria-live="polite" hidden>Copy ${escapeHtml(kind)}</button>
    </div>
    <p class="copy-status" role="status"></p>`;
}

// The same steps as the homepage setup. They switch to the directory listing
// once its URL is set in src/connectors.js.
function setupSteps(host) {
  const { href, action, steps, phone, limits } = SETUP[host];
  return `<p><a class="btn secondary" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(action)}</a></p>
    <ol>${steps.map(step => `<li>${escapeHtml(step)}</li>`).join("")}</ol>
    <p>${escapeHtml(phone)}</p>
    <p>${escapeHtml(limits)}</p>`;
}

const DOCS_CARDS_HTML = websiteCatalog.map(renderCatalogCard).join("\n      ");
const DOCS_AGENT_HTML = `<p>Run this once first and wait for it to finish. It downloads ${FIRST_DOWNLOAD}, longer than many clients wait on a first start.</p>${copyBlock(LOCAL_PREFETCH, "command")}` +
  AGENT_COMMANDS.map(({ name, cmd }) => `<h3>${escapeHtml(name)}</h3>${copyBlock(cmd, "command")}`).join("");
// awesome-remote-mcp-servers requires a link from the site to the Glama listing.
export const GLAMA_LISTING_URL = `https://glama.ai/mcp/connectors/${registry.name}`;

export const renderDocsPage = makeOriginPageRenderer({
  title: "Claude & ChatGPT MCP Server Documentation | ToolDrawer",
  description:
    "Connect ToolDrawer to Claude, ChatGPT or a coding agent, try example prompts for each MCP tool, and learn how local file processing and chat sharing work.",
  pathname: "/docs",
  bodyParts: [
    `
    <h1>How ToolDrawer works</h1>
    <p class="lead">The tools run on your device. Add them to Claude, ChatGPT or a coding agent, or <a href="/tools">use them on the website</a>. No ToolDrawer account or API key.</p>
    <div class="cta-row">
      <a class="btn key" href="/install#chatgpt">Add to your AI</a>
      <a class="btn secondary" href="/install#terminal">Use the terminal</a>
    </div>

    <h2>Set it up</h2>
    <details class="topic"><summary id="connect">Connect Claude or ChatGPT</summary>
    <p>If your app asks for a server URL, copy this one. Choose no authentication.</p>
    ${copyBlock(HOSTED_MCP_URL, "URL")}
    <h3>Claude</h3>
    ${setupSteps("claude")}
    <p>Claude supports <a href="https://support.claude.com/en/articles/13454812-use-interactive-connectors-in-claude">interactive tools on iOS and Android</a>. <a href="https://claude.com/docs/connectors/custom/add-unlisted">Claude setup guide</a></p>
    <p>Ask Claude to open ToolDrawer home to browse the tools.</p>
    <h3>ChatGPT</h3>
    ${setupSteps("chatgpt")}
    <p><a href="${listed("chatgpt") ? "https://help.openai.com/en/articles/20001256-plugins-in-chatgpt" : "https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt"}">ChatGPT setup and availability</a></p>
    <p>If your chat can’t show a tool, open its link in your browser or choose a tool below.</p>

    <div class="callout">
      <p><strong>Working with private files?</strong> Ask to open the tool first. Choose the file inside the tool. Your chat provider sees what you put in chat. ToolDrawer’s server gets the details your assistant sends to the tool, including any text. The assistant gets local results only when you choose <strong>Send to chat</strong> in a supported tool. <a href="/support#privacy">How sharing works</a></p>
    </div>
    </details>
    <details class="topic"><summary id="coding-agents">Use a coding agent</summary>
    <p>Claude Code, Codex, Gemini CLI and other agents run ToolDrawer’s local MCP server from npm. It can generate speech, transcribe audio, remove backgrounds, clean up audio and enlarge images on files on your computer without uploading them. With Google Chrome installed, it can also cut ums and long pauses from a video, make it vertical or add captions (0.10.0 or later). Version 0.9.0 or later can run the same steps over a whole folder. Models download once to <code>~/.cache/tooldrawer</code>. You need Node.js 20.12 or newer.</p>
    ${DOCS_AGENT_HTML}
    <p><a href="${INSTALL_PATH}">Install guide</a> for VS Code, Cursor, Windsurf and OpenClaw, a first test and the list of local tools.</p>
    </details>
    <details class="topic"><summary id="hosted-clients">Connect another app</summary>
    <p>To open interactive panels in an editor or app, add <code>${escapeHtml(HOSTED_MCP_URL)}</code> with Streamable HTTP and no authentication. Tool calls go to ToolDrawer’s server. Files are still chosen and processed in the panel. If your client can’t show an interactive app, ask for the tool’s <code>webUrl</code>.</p>
    </details>
    <h2>Look something up</h2>
    <details class="topic"><summary id="tools">MCP tools and example prompts</summary>
    <p>Agents can read the <a href="/tools.json">JSON tool catalog</a>, <a href="/llms.txt">guide index</a> or <a href="/llms-full.txt">all tool guides</a>. Each live entry includes the MCP call name and a browser link. Calls open an interactive tool. The user chooses files on their device and decides whether to share results.</p>
    <p>Ask for a tool by name. The first two calls help your agent find and open one. Image Upscaler enlarges up to 4×.</p>
    <div class="grid">
      <div class="card">
        <span class="tag">find_tool</span>
        <p>Search the catalog without opening a tool.</p>
        <p class="prompt">"Does ToolDrawer have a tool to transcribe a voice memo?"</p>
      </div>
      <div class="card">
        <span class="tag">open_tool</span>
        <p>Open a ready tool by its <code>tool_id</code>, such as <code>voice</code>.</p>
        <p class="prompt">"Open Text to Speech in ToolDrawer so I can paste my draft."</p>
      </div>
      ${DOCS_CARDS_HTML}
    </div>
    </details>
    <details class="topic"><summary>Why the first run takes longer</summary>
    <p>Opening a tool can start its model download. On slow connections or with Data Saver, it waits until you use the tool. Models of 1 GB or more require your permission. It can reuse that copy next time. Private windows and some chat apps may need to download it again. Clear cached files in your browser’s site data settings.</p>
    </details>
    <details class="topic"><summary id="listings">Registry and listings</summary>
    <p>ToolDrawer is <code>${escapeHtml(registry.name)}</code> in the official MCP Registry. See the <a href="/mcp/server-card">server card</a>, the <a href="${escapeHtml(GLAMA_LISTING_URL)}">Glama listing</a> and the <a href="${escapeHtml(registry.repository.url)}">source on GitHub</a>.</p>
    </details>
    <script>
      for (const button of document.querySelectorAll(".copy")) {
        const code = button.previousElementSibling;
        const status = button.parentElement.nextElementSibling;
        const label = button.textContent;
        // Wrap between the parts of a command, never at the hyphens inside an option.
        code.replaceChildren(...code.textContent.split(" ").flatMap((part, i) => {
          const word = document.createElement("span");
          word.className = "word";
          word.textContent = part;
          return i ? [" ", word] : [word];
        }));
        let timer;
        button.hidden = false;
        button.addEventListener("click", async () => {
          clearTimeout(timer);
          status.textContent = "";
          button.textContent = label;
          try {
            await navigator.clipboard.writeText(code.textContent);
            button.dispatchEvent(new CustomEvent("docs-copy",{bubbles:true,detail:true}));
            button.textContent = "Copied";
            timer = setTimeout(() => { button.textContent = label; }, 2400);
          } catch {
            button.dispatchEvent(new CustomEvent("docs-copy",{bubbles:true,detail:false}));
            status.textContent = "Use the Copy menu, ⌘C or Ctrl+C to copy the selected text.";
            window.getSelection()?.selectAllChildren(code);
          }
        });
      }
    </script>${OPEN_LINKED_TOPIC}
  `,
  ],
});

export const renderProPage = makeOriginPageRenderer({
  title: "Pro is paused | ToolDrawer",
  description: "ToolDrawer runs free on your device. Pro is paused right now while I focus on the free on-device tools.",
  pathname: "/pro",
  bodyParts: [
    `<style>
      .pro-picks{display:flex;flex-wrap:wrap;gap:10px;margin:16px 0 18px}
      .content .pro-pick{display:inline-flex;align-items:center;gap:9px;min-height:44px;padding:10px 15px;border:1px solid var(--line);border-radius:12px;background:var(--panel);color:var(--fg);font:560 14px/1.3 var(--sans);letter-spacing:-.014em;text-decoration:none;cursor:pointer;transition:background .15s,border-color .15s,color .15s}
      .content .pro-pick[aria-pressed="true"]{border-color:var(--blue);background:var(--blue);color:#fff}
      .pro-mark{flex:none;width:14px;height:14px;border-radius:4px;border:1.5px solid var(--dim);display:inline-block;transition:border-color .15s,background .15s}
      .pro-pick[aria-pressed="true"] .pro-mark{border-color:#fff;background:#fff;box-shadow:inset 0 0 0 3px var(--blue)}
      .pro-actions{display:flex;flex-direction:column;align-items:flex-start;gap:10px}
      .pro-note{margin:0;font-size:13px;line-height:1.5;color:var(--dim);min-height:1.5em;max-width:60ch}
      @media (hover:hover){.content .pro-pick:hover{background:var(--hover);border-color:var(--mid);text-decoration:none}.content .pro-pick[aria-pressed="true"]:hover{border-color:#5266ff;background:#5266ff}}
    </style>
    <h1>ToolDrawer Pro is paused</h1>
    <p class="lead">I’m working on the free tools first. Pro would be a paid option for AI models too large to run on your device.</p>
    <div class="cta-row">
      <a class="btn key" href="/#drawer">Explore the free tools</a>
    </div>

    <h2 id="free-commitment">What stays free?</h2>
    <p>If a model runs well on your phone or laptop, I want you to run it there for free. You already paid for the hardware.</p>

    <h2 id="how-pro-works">Where would my file go?</h2>
    <p>With Pro, you’d run a larger model on a GPU I rent. The tool would tell you what it needs to send before you choose to upload anything. ToolDrawer would delete the input and result when the job ends. <a href="/support#privacy">How the free tools handle files</a></p>

    <h2 id="why-open">Why open weights?</h2>
    <p>When someone publishes a model’s weights, I can try running it on a phone. I can make the download smaller and check what that costs in quality. For a speech model, that means listening to the same lines before and after.</p>
    <p>If I can get the same job done well on your device, I’ll move it to the free tools.</p>

    <section class="pro-demand" id="what-next" aria-labelledby="what-next-heading">
      <h2 id="what-next-heading">What would you want here?</h2>
      <p>Before I rent GPUs for larger models, I want to know which jobs you miss. Pick any, or write in with your own idea.</p>
      <div class="pro-picks" role="group" aria-label="Heavy model ideas">
        <a class="pro-pick" data-pro-pick="Voice cloning" href="mailto:hello@tooldrawer.app?subject=ToolDrawer%20Pro%20idea%3A%20Voice%20cloning&amp;body=I%27d%20use%20ToolDrawer%20for%20Voice%20cloning."><span class="pro-mark" aria-hidden="true"></span>Voice cloning</a>
        <a class="pro-pick" data-pro-pick="Long-form music" href="mailto:hello@tooldrawer.app?subject=ToolDrawer%20Pro%20idea%3A%20Long-form%20music&amp;body=I%27d%20use%20ToolDrawer%20for%20Long-form%20music."><span class="pro-mark" aria-hidden="true"></span>Long-form music</a>
        <a class="pro-pick" data-pro-pick="Short video clips" href="mailto:hello@tooldrawer.app?subject=ToolDrawer%20Pro%20idea%3A%20Short%20video%20clips&amp;body=I%27d%20use%20ToolDrawer%20for%20Short%20video%20clips."><span class="pro-mark" aria-hidden="true"></span>Short video clips</a>
        <a class="pro-pick" data-pro-pick="4K image upscaling" href="mailto:hello@tooldrawer.app?subject=ToolDrawer%20Pro%20idea%3A%204K%20image%20upscaling&amp;body=I%27d%20use%20ToolDrawer%20for%204K%20image%20upscaling."><span class="pro-mark" aria-hidden="true"></span>4K image upscaling</a>
        <a class="pro-pick" data-pro-pick="3D from photo" href="mailto:hello@tooldrawer.app?subject=ToolDrawer%20Pro%20idea%3A%203D%20from%20photo&amp;body=I%27d%20use%20ToolDrawer%20for%203D%20from%20photo."><span class="pro-mark" aria-hidden="true"></span>3D from photo</a>
      </div>
      <div class="pro-actions">
        <a class="btn secondary" id="proEmail" href="mailto:hello@tooldrawer.app?subject=ToolDrawer%20Pro%20idea">Email an idea</a>
        <p class="pro-note" id="proStatus" role="status">Nothing is tracked or saved here. Picking above only fills a draft to hello@tooldrawer.app when you click Email.</p>
      </div>
    </section>

    <script>
      (() => {
        const email = document.getElementById("proEmail");
        const status = document.getElementById("proStatus");
        const links = [...document.querySelectorAll(".pro-pick[data-pro-pick]")];
        if (!email || !status || !links.length) return;
        const picks = [];
        const sync = () => {
          const chosen = picks.filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.dataset.proPick);
          if (!chosen.length) {
            email.href = "mailto:hello@tooldrawer.app?subject=ToolDrawer%20Pro%20idea";
            email.textContent = "Email an idea";
            status.textContent = "Nothing is tracked or saved here. Picking above only fills a draft to hello@tooldrawer.app when you click Email.";
            return;
          }
          const list = chosen.join(", ");
          const subject = "ToolDrawer Pro " + (chosen.length === 1 ? "idea: " : "ideas: ") + list;
          const body = "I'd use ToolDrawer for:\\n- " + chosen.join("\\n- ") + "\\n\\nWhat I'd make with it:\\n";
          email.href = "mailto:hello@tooldrawer.app?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(body);
          email.textContent = chosen.length === 1 ? "Email my pick (1)" : "Email my picks (" + chosen.length + ")";
          status.textContent = "Selected: " + list + ". Opens a draft to hello@tooldrawer.app only when you click above.";
        };
        for (const link of links) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = link.className;
          button.dataset.proPick = link.dataset.proPick;
          button.setAttribute("aria-pressed", "false");
          button.append(...link.childNodes);
          button.addEventListener("click", () => {
            button.setAttribute("aria-pressed", button.getAttribute("aria-pressed") === "true" ? "false" : "true");
            sync();
          });
          link.replaceWith(button);
          picks.push(button);
        }
        sync();
      })();
    </script>`,
  ],
});

// A tool can run one model in chat and another on the website, so the terms name both.
const TERMS_MODEL_LIST = [...new Set([...LIVE_TOOLS, ...siteTools].map((tool) => tool.model))]
  .map((model) => `<code>${escapeHtml(model)}</code>`)
  .join(", ");

export const renderSupportPage = makeOriginPageRenderer({
  title: "Help, Privacy and Terms | ToolDrawer",
  description: "Fix a stalled download, a tool that won’t open in chat or a result you can’t save. See what stays on your device and how to email ToolDrawer for help.",
  pathname: "/support",
  bodyParts: [
    `<h1 id="help">Help</h1>
    <p>Email <a href="mailto:hello@tooldrawer.app">hello@tooldrawer.app</a> for help or to report a privacy or security issue. Tell us which tool and device you used and what went wrong. Leave out private files and account details.</p>
    <details class="topic"><summary id="start">Get started in chat</summary>
    <p><a href="/install">Connect ToolDrawer</a> without a ToolDrawer account. Ask “Open ToolDrawer” and try a sample. Choose your private files in the panel. Your assistant can see files attached to the conversation.</p>
    </details>
    <details class="topic"><summary id="connector">ToolDrawer won’t open in chat</summary>
    <ol>
      <li>Check the URL is exactly <code>${escapeHtml(HOSTED_MCP_URL)}</code> with no authentication.</li>
      <li>Turn ToolDrawer on for the chat. In Claude, select + → Connectors. In ChatGPT, type @ and select ToolDrawer.</li>
      <li>Start a new chat after adding or updating the connector, then ask “Which ToolDrawer tools are ready?”</li>
      <li>In a work or school workspace, an admin may need to allow custom connectors.</li>
      <li>If the chat can’t show the panel, open the link it returns in your browser.</li>
    </ol>
    </details>
    <details class="topic"><summary id="download-help">A model download stalls or fails</summary>
    <p>Keep the tool open while it downloads the model. If it stops, try again on a steady connection. Later runs use the copy saved in your browser, but private windows and some chat apps download it again.</p>
    <p>If it fails again, check free storage. On a work or school network, ask for the <a href="#downloads">model and library hosts</a> to be allowed. If the chat blocks local processing, <a href="/">open the same tool in your browser</a> and choose the file again. Your file does not move between the two.</p>
    </details>
    <details class="topic"><summary id="iphone">On iPhone or iPad</summary>
    <p>Add ToolDrawer on claude.ai or chatgpt.com first. In the Claude app, look under + → Connectors.</p>
    <p>Phones have less memory than computers. If a tool reloads or stops partway, close other tabs and apps and try again, or use a computer for long recordings and large files.</p>
    <p>For Remove Fillers &amp; Pauses, Add Captions and Reframe Video, use Chrome on a computer. We have not tested them on phones yet.</p>
    </details>
    <details class="topic"><summary id="coding-agents">Coding agents and the terminal</summary>
    <p>Run <code>npx -y tooldrawer doctor</code> to check Node.js, the model cache and the model host. ToolDrawer needs Node.js 20.12 or newer. Restart your agent after adding the server. <a href="${INSTALL_PATH}">Install guide</a></p>
    </details>
    <details class="topic"><summary id="save">I cannot save or share a result</summary>
    <p>If your chat app blocks a download, try Copy. If you see Send to chat, check the result first. Your assistant can read what you send even if no new message appears.</p>
    </details>
    <details class="topic"><summary id="device">Check your device</summary>
    <p>Open Device &amp; privacy in the panel. Check the diagnostic summary before you share it. You can also <a href="#usage">turn off basic diagnostics</a>.</p>
    </details>

    <h2 id="privacy">Privacy Policy</h2>
    <p class="lead">Effective December 22, 2026. Files you choose inside a tool stay on your device. Your chat provider receives what you put in chat. ToolDrawer’s server receives what your assistant sends in a tool call.</p>

    <div class="callout">
      <p><strong>For sensitive material,</strong> open a tool directly in your browser and paste text or choose a file there. Anything you attach or type in chat already goes to your chat provider.</p>
    </div>

    <details class="topic"><summary>Accounts, tracking and diagnostic settings</summary>
    <p>ToolDrawer requires no account, email address or API key. Cloudflare can collect page performance data such as page paths and load times. ToolDrawer does not use advertising pixels or session recorders.</p>

    <h3 id="usage">Basic diagnostics (on by default)</h3>
    <p>To find out why a tool fails or loads slowly, the website and chat cards that receive a reporting ticket send basic diagnostics unless your browser signals Global Privacy Control or Do Not Track. They go through Cloudflare to PostHog, and error categories go to Sentry.</p>
    <details><summary>What basic diagnostics include</summary>
    <p>Basic diagnostics say which page or tool opened; when a run starts and how it ends (ready, failed, timed out, blocked, cancelled, empty or a finished workflow step) with stage timings; how the input arrived, such as a file, typed text, a sample or the microphone, but never the input itself; the time to the first useful result and the length of the audio a run reads or makes; model loading steps with load times, model sizes, whether files came from the browser cache or the network, whether loading switched to a backup download source or another backend, with a fixed reason code for the switch, and whether the smaller model file was used; which version of the app’s model file, its weight format and the model library version were used, with a random ID for each model load; the processing backend and whether a GPU is available; memory and page responsiveness while a tool runs; whether a run was still running when the page was hidden or closed, or when the next page load in the same tab found it unfinished, with the step it had reached, the model and backend, whether the page was reloaded and a rough band for how long ago it started; error types with a fixed error code, status and stage, and which part of the app’s own code caught the error; save and export outcomes with the file’s broad type, such as audio or image, and its size in whole megabytes; playback state, position, speed, pauses and gaps; page visibility and connection changes; card start-up and connection steps; and device categories: platform, device type, browser and major version, OS major version, host app, rough memory and processor bands, GPU, worker and isolation support, touch and a screen width band; device capability bands: WebAssembly SIMD, threads support and shared memory, whether a GPU adapter is available (or a software GPU), two GPU features, whether storage is persistent, whether it can record sound, and why a model ran on the processor instead of the GPU. App build and a debug flag are included. Each report also names its event and step, the tool, whether it came from the website or a card, which chat app family opened the card, whether the full or focused set of tools served it, random IDs for the visit, the page view and the report, its order and the time since the page opened, how many earlier reports were lost, and that it is a basic report.</p>
    <p>On the website, the first page of a visit also says how you arrived, as one broad category: typed or bookmarked, from another ToolDrawer page, a search engine, a chat assistant, GitHub, npm, an MCP directory, a social site or somewhere else. If you followed one of our own listing links, it also sends that listing’s short name, such as <code>glama</code>, which we put in the link as <code>?via=</code>. Your browser works out the category itself. The address you came from, its site name and the rest of the link are never sent, and the <code>via</code> part is removed from the address bar so it does not travel when you share the page.</p>
    </details>
    <p>Basic diagnostics never include your text, audio, file contents, filenames, links, search words, error messages, which buttons or controls you use, voice choices, feedback or the chat app’s own request IDs. No cookies are set. On the website a random visit ID in tab storage groups events for up to 30 minutes. While a tool runs on the website, a small note in tab storage holds the tool, a random run ID, its step, model and backend, so the next load in that tab can tell a run that stopped unexpectedly from one you closed; it is removed when the run ends. A card uses random IDs that last only as long as the card. When a card’s run starts and ends, its report also carries a random ID that ToolDrawer’s server created for the request that opened the card, so we can tell which request led to which run. That ID is made by our server, holds no text, account or personal details, is kept only in the card’s memory and is never sent when basic diagnostics are off. A card’s run start also says, as one fixed reason, whether it carries that ID or why not, such as no request, an edited request or another tool.</p>
    <label><input id="basic-choice" type="checkbox"> Send basic diagnostics from this browser</label>
    <p id="basic-state" role="status"></p>
    <p>Turning this off stops reports on this page right away. When your browser allows it, ToolDrawer clears the visit ID and saves a plain off setting for this browser. When you turn reporting back on, ToolDrawer updates a counter in this browser. Other tabs use it to discard reports queued before you turned reporting off. The counter is never sent. In a chat card, open Card diagnostics at the top of the card to turn reporting off for that card. A new card starts separately.</p>
    <h3 id="detailed">Detailed usage (opt-in)</h3>
    <p>When you turn this on, ToolDrawer also sends which buttons and controls you use, file selections, drops, paste and edit activity, feedback, return-day buckets, model and voice settings, experiment variant, local quality counts (never inputs), delivery gaps, a storage quota band (under 1 GB, 1 GB, 10 GB or 100 GB and up) and coarse GPU memory-limit bands. Controls are named by fixed labels, never by their text. Edits are sent as character counts only. Error reports include the step, error type and code. Error messages stay on your device. An opt-in version stored in this browser prevents reports from an earlier consent period from resuming. Reports exclude inputs, file contents, names, drafts, chat arguments and full URLs. No advertising or session recording.</p>
    <label><input id="usage-choice" type="checkbox"> Share detailed usage and error reports from this browser</label>
    <p id="usage-state" role="status"></p>
    <p>When storage is available, this browser saves your choice and the last active UTC day for return-day buckets. Turn this off to stop detailed reports and clear that local day. Detailed card reports require a separate opt-in under Device &amp; privacy in the card and include the same details for that card. Some hosts prevent reporting.</p>
    <p id="diagnostics-log">The Diagnostics log under Device &amp; privacy in a card lists recent events and errors from this page. It stays on your device and is never sent. Copy report leaves out error messages and puts the report on your clipboard. You decide whether to share it with support. On the website, add <code>?td_debug=1</code> to a page address to show the same log and mark this browser’s reports as debug reports. It does not turn reports on. <code>?td_debug=0</code> turns it off.</p>
    <script>
      (() => {
        const key = "td-metrics-v1", off = "td-basic-v1";
        const basic = document.getElementById("basic-choice"), box = document.getElementById("usage-choice");
        function unavailable() {
          window.tdReportsBlocked = true;
          basic.checked = box.checked = false;
          basic.disabled = box.disabled = true;
          document.getElementById("basic-state").textContent = "";
          document.getElementById("usage-state").textContent =
            "Reports are off on this page. Your browser couldn’t confirm the change. Other tabs and future visits may still send reports.";
        }
        function show() {
          if (window.tdReportsBlocked) return;
          try {
            const signal = navigator.globalPrivacyControl === true || navigator.doNotTrack === "1" || globalThis.doNotTrack === "1";
            const allowed = localStorage.getItem(off) !== "off";
            box.checked = allowed && localStorage.getItem(key) === "on";
            basic.checked = box.checked || (allowed && !signal);
            basic.disabled = signal && !box.checked;
            document.getElementById("basic-state").textContent = basic.disabled ?
              "Your browser signals Global Privacy Control or Do Not Track, so basic diagnostics are off." : "";
          } catch { unavailable(); }
        }
        show();
        window.addEventListener("storage", show);
        window.addEventListener("focus", show);
        window.addEventListener("pageshow", show);
        document.addEventListener?.("visibilitychange", show);
        // Verify the choice before metrics.js reads it, including stores that silently ignore writes.
        basic.onchange = box.onchange = event => {
          const choice = event.target, checked = choice.checked;
          try {
            // A partial opt-out may have left an older detailed preference behind.
            if (!checked || choice === basic) {
              const optingOut = choice === basic && !checked;
              // Set the flag first for other tabs. A full store may still allow deletions.
              let retryOff = false, failed = false;
              if (optingOut) {
                try { localStorage.setItem(off, "off"); }
                catch (error) {
                  if (error?.name === "QuotaExceededError") retryOff = true;
                  else failed = true;
                }
              }
              // A store can allow writes but ignore removals. Disable the old
              // detailed choice first so it cannot reappear on reload.
              if (choice === box && !checked) {
                try { localStorage.setItem(key, ""); } catch {}
              }
              // One blocked removal must not prevent the others or the quota retry.
              const fields = [key, key+"-epoch", "td-report-day"];
              for (const field of fields) {
                try { localStorage.removeItem(field); } catch { failed = true; }
              }
              try { sessionStorage.removeItem(key); } catch { failed = true; }
              if (retryOff) localStorage.setItem(off, "off");
              if (failed || fields.some(k => localStorage.getItem(k) !== null) ||
                  sessionStorage.getItem(key) !== null ||
                  (optingOut && localStorage.getItem(off) !== "off")) return unavailable();
              if (choice === basic) localStorage.removeItem("td-debug");
            } else {
              localStorage.removeItem("td-report-day");
              if (localStorage.getItem("td-report-day") !== null) return unavailable();
              const epoch = crypto.randomUUID();
              localStorage.setItem(key+"-epoch", epoch);
              localStorage.setItem(key,"on");
              if (localStorage.getItem(key+"-epoch") !== epoch || localStorage.getItem(key) !== "on") return unavailable();
            }
            if (checked) {
              // A suspended tab can resume before it receives the off event.
              if (localStorage.getItem(off) === "off") {
                const counter = off + "-generation";
                const next = Number(localStorage.getItem(counter)) + 1;
                if (!Number.isSafeInteger(next) || next < 1) return unavailable();
                localStorage.setItem(counter, String(next));
                if (localStorage.getItem(counter) !== String(next)) return unavailable();
              }
              localStorage.removeItem(off);
              if (localStorage.getItem(off) !== null) return unavailable();
            }
            show();
          } catch { unavailable(); }
        };
      })();
    </script>
    </details>
    <details class="topic"><summary>Local processing</summary>
    <p>ToolDrawer runs its models in your browser or the interactive view inside your chat app. Files you select there and audio you record there stay on your device during processing.</p>
    </details>
    <details class="topic"><summary>Remote MCP requests</summary>
    <p>When your assistant calls a tool, it sends the tool name and arguments to <code>`,
    `/mcp</code>. These can include search words for <code>find_tool</code>, a tool ID for <code>open_tool</code>, or a draft for <code>read_aloud</code>. ToolDrawer sends the tool details back to your chat provider. A prefilled link can contain text, so review it before sharing.</p>

    <p>Cloudflare counts protocol requests by time, endpoint, client family when recognizable, tool, request category, result type and latency. A call can be automatic. PostHog MCP Analytics receives these categories, the client family (a recognized name, or only the fact that an unrecognized name was sent, never the name itself), the HTTP library family and protocol version, advertised tools, recognized argument names and types, length ranges for text, lists and objects, bounded intent categories, missing-capability reasons and random identifiers for calls and short-lived connections.</p>
    <p>Basic diagnostics are on by default. When they are on, a card can use a random call ID from ToolDrawer to link the request that opened it to the first run you start. Turning card diagnostics off or editing a Read Aloud draft drops that link. If you turn on detailed reporting before starting Read Aloud, the card can use the ID it held in memory for up to 30 minutes. These measurements exclude conversation IDs, raw user agents, raw search queries, argument values and result content.</p>
    </details>
    <details class="topic"><summary id="downloads">Model and library downloads</summary>
    <p>Cloudflare R2 serves public models from <code>models.tooldrawer.app</code>. Your browser can also fetch model files from Hugging Face (<code>huggingface.co</code>, <code>*.hf.co</code>, <code>*.xethub.hf.co</code>) and JavaScript runtime modules from jsDelivr (<code>cdn.jsdelivr.net</code> or <code>fastly.jsdelivr.net</code>). Remove Fillers &amp; Pauses, Add Captions and Reframe Video get their code from <code>tooldrawer.app</code> and their models from Hugging Face. Remove Fillers &amp; Pauses also gets two small files that prepare the sound from the Python Package Index (<code>files.pythonhosted.org</code>). Those third-party hosts receive standard HTTP request metadata (such as your IP address and browser user agent) when delivering static files, subject to their own privacy policies. None of your personal text, audio or video is sent to them.</p>

    <p>See <a href="/local-model-benchmarks.html">how the models did in our tests</a> or <a href="/local-models.html">search other local models</a>.</p>
    <p><a href="https://models.tooldrawer.app/licenses/sources.txt">Model sources and licenses</a> include <a href="https://huggingface.co/KittenML/kitten-tts-nano-0.8-int8">KittenTTS Nano 0.8</a>, <a href="https://huggingface.co/KittenML/kitten-tts-nano-0.2">KittenTTS Nano 0.2</a>, <a href="https://huggingface.co/gradium/phonon-31m-en">Phonon 31M</a> and <a href="https://huggingface.co/gradium/phonon-voices">Phonon Voices</a> (<a href="/licenses/phonon.txt">Apache 2.0</a>), <a href="https://huggingface.co/onnx-community/ormbg-ONNX">OR-MBG</a>, <a href="https://github.com/xiph/rnnoise">RNNoise</a>, <a href="/licenses/kokoro.txt">Kokoro (Apache 2.0)</a> and <a href="/licenses/moonshine.txt">Moonshine Tiny (MIT)</a>. See also <a href="/licenses/compact.txt">audio, photo, translation and document model credits</a>.</p>

    <p>Remove Fillers &amp; Pauses uses Cohere Transcribe 2 Nano to read the words, Clarity to find hesitations and smaller models to check pauses, laughter and overlapping voices. See its <a href="/licenses/edit-video.txt">model and library notices</a> and the <a href="/licenses/clarity.txt">Clarity license (MIT)</a>. Your browser converts the Clarity weights to another file format on your device.</p>

    <p>Reframe Video uses LR-ASD to work out who is speaking, LeanScene to find cuts, YuNet to find faces, D-FINE Nano to find people and objects and Silero VAD to find speech. Face positions stay on your device and are not used to identify anyone. See its <a href="/licenses/reframe-video.txt">model and library notices</a>. Your browser converts the LR-ASD weights to another file format on your device.</p>
    </details>
    <details class="topic"><summary>Browser cache storage</summary>
    <p>Your browser can save model files, voice presets and the public sample clip locally. Once a tool’s model is saved, the website also saves its own tool pages and code, so the tool can open without a connection. Your files, text and results are not part of that copy. Your browser may remove them to free up space. This data stays on your device and can be deleted at any time using the Clear Cache button inside ToolDrawer or your browser's site data settings.</p>

    <p>The tool library stores favorite and recent tool IDs on this device where allowed. You can remove stars and clear recent tools under Device &amp; privacy. Clearing site data also removes these preferences. Copy diagnostics includes capability flags and the last recorded issue category, never your file contents.</p>
    </details>
    <details class="topic"><summary>Local-only microphone usage</summary>
    <p>Microphone access is only requested if you explicitly press Record inside Speech to Text. Recorded audio is decoded and transcribed in local browser memory and is discarded when you clear the take or close the tab. Audio is never streamed to a remote server.</p>
    </details>
    <details class="topic"><summary>Sharing results with chat</summary>
    <p>When a chat card asks before saving, choosing <strong>Save</strong> passes the exported file to your host for download. If you select <strong>Stop waiting</strong>, the host may still finish saving the file. To keep it entirely outside the host, use the website. Choose <strong>Send to chat</strong> to share a result with your assistant. This adds the result text and related details, such as the selected narrator, to the assistant’s context. You may see no new message in the conversation. When a run ends, the card also tells the assistant, where the chat app supports it, which tool ran, whether it worked, failed or was cancelled, roughly how long it took, the kind of result and whether you saved it. Never your text, files, file names or results. Turning off Card diagnostics, or sending Global Privacy Control or Do Not Track, stops this too. Your provider’s privacy policy applies to what you share.</p>
    </details>
    <details class="topic"><summary>Infrastructure</summary>
    <p>The static web shell and stateless MCP endpoint (<code>`,
    `/mcp</code>) are served through Cloudflare Workers. Standard transient network logs may be handled by Cloudflare for routing and abuse protection. ToolDrawer does not persist tool inputs or outputs in any database. When a page, report or MCP request fails on the server, ToolDrawer records the kind of route, error type, a fixed error code and the status, sends that category to Sentry, and counts rejected reports and failed report deliveries by reason. It also times how long the server waits on its file store, its report destinations and its rate limiter, by kind of route and result class. Cloudflare keeps the server’s own log lines, which name only where a report failed to go and its status. These records never include the address, query, request content or error message.</p>
    </details>
    <details class="topic"><summary id="cli">Command line and local MCP server</summary>
    <p>The <code>tooldrawer</code> npm package runs tools on your computer for coding agents and the terminal. It reads and writes only the files you or your agent name and never uploads them. It downloads model files from <code>models.tooldrawer.app</code>, checks each against a pinned SHA-256 and caches them in <code>~/.cache/tooldrawer</code>. The Image Upscaler model comes from Hugging Face (<code>huggingface.co</code>, <code>*.hf.co</code>), and so do the others in newer versions when our host cannot be reached. Versions with Remove Fillers &amp; Pauses or Reframe Video download their models from Hugging Face, and Remove Fillers &amp; Pauses's two audio preprocessors from PyPI (<code>files.pythonhosted.org</code>). The command runs Chrome in a temporary profile and serves code and models on this computer only. <code>tooldrawer doctor</code> checks the model host and this site’s status page. Newer versions also ask <code>registry.npmjs.org</code> for the latest version number. None of these requests carry your files or text. Version 0.6.0 and earlier also have a YouTube Transcript command, which contacts YouTube only when given a link or video ID.</p>
    <p>Usage reports are off by default. If you set <code>TOOLDRAWER_DIAGNOSTICS=1</code>, the package sends one summary per tool attempt through ToolDrawer’s server to PostHog: the command, whether it ran from the terminal or MCP, a recognized MCP client family, the operating system, package version, whether it worked, a fixed error or download fallback code, which pinned model file, weight variant and library version ran (fixed labels such as <code>q8</code> or <code>ort-node-1-31-1</code>), elapsed time, cache hits, network attempts, downloaded bytes and download time, the processor architecture, the Node.js and operating system major versions, the step a failed run stopped in, a random ID made fresh each time the package starts so its reports can be grouped, and a coarse band for how recently you last reported a run. For that band it keeps only the day of the last report in a <code>report-day</code> file in the cache folder. Reports exclude arguments, file names, file contents, output, raw client names and persistent identifiers. <code>--offline</code> and <code>DO_NOT_TRACK=1</code> stop reports.</p>
    </details>
    <details class="topic"><summary id="processors">Service providers</summary>
    <p>ToolDrawer uses these processors to run the service. Each receives only the data described above.</p>
    <ul>
      <li><strong>Cloudflare</strong> hosts the website and MCP server on Workers, serves model files from R2 and counts MCP requests.</li>
      <li><strong>PostHog</strong> stores diagnostics, usage reports and MCP Analytics categories forwarded by ToolDrawer’s server.</li>
      <li><strong>Sentry</strong> stores error categories from the website, chat cards and ToolDrawer’s server.</li>
    </ul>
    <p>The hosts listed under <a href="#downloads">Model and library downloads</a> deliver public files and are not sent your content. Your chat provider handles your conversation under its own policy.</p>
    </details>
    <details class="topic"><summary id="contact">Contact</summary>
    <p>Questions or privacy requests? Email <a href="mailto:hello@tooldrawer.app">hello@tooldrawer.app</a> or visit <a href="#help">ToolDrawer support</a>.</p>
    </details>

    <h2 id="terms">Terms of Use</h2>
    <p class="lead">Effective date: December 18, 2026. ToolDrawer is an open-source, free-to-use local AI toolbox served from `,
    `.</p>

    <details class="topic"><summary>Open-source license</summary>
    <p>ToolDrawer's <a href="${escapeHtml(registry.repository.url)}">source code</a> is released under the <strong>MIT License</strong> by its maintainers. The open-weight models loaded by your browser (${TERMS_MODEL_LIST}) remain subject to their own open-source model licenses.</p>
    </details>
    <details class="topic"><summary>Provided as is</summary>
    <p>ToolDrawer is provided free of charge on an "as is" and "as available" basis, without warranties of any kind, express or implied, including fitness for a particular purpose, accuracy of transcriptions or speech, or uninterrupted availability.</p>
    </details>
    <details class="topic"><summary>Your content and responsibility</summary>
    <p>Because processing happens locally on your own device, you keep full ownership of and responsibility for any text, recordings, audio files, or transcripts you process with ToolDrawer. You are responsible for making sure you have the rights and consent needed to record or transcribe any audio you load. Text your assistant sends to a tool passes through ToolDrawer’s server as the <a href="#privacy">Privacy Policy</a> describes.</p>
    </details>
    <details class="topic"><summary>Acceptable use</summary>
    <p>Do not abuse the hosted Worker endpoint with automated denial-of-service traffic or use ToolDrawer to violate applicable laws.</p>
    </details>
    <details class="topic"><summary>Limitation of liability</summary>
    <p>To the maximum extent permitted by law, ToolDrawer and its maintainers are not liable for any direct, indirect, incidental, or consequential damages arising out of your use of, or inability to use, the site, MCP connector, or locally cached models.</p>
    </details>
    <details class="topic"><summary>Changes and contact</summary>
    <p>We may update these terms as new local tools are added to the drawer. Continued use after an update means you accept the updated terms. Questions? Reach out at <a href="mailto:hello@tooldrawer.app">hello@tooldrawer.app</a> or visit <a href="#help">ToolDrawer support</a>.</p>
    </details>

    <script>
      (() => {
        // Preserve bookmarks into the old policy pages, including #usage.
        if (location.pathname === "/privacy" || location.pathname === "/terms") {
          const hash = location.hash || "#" + location.pathname.slice(1);
          history.replaceState(null, "", "/support" + location.search + hash);
          document.getElementById(hash.slice(1))?.scrollIntoView();
        }
      })();
    </script>${OPEN_LINKED_TOPIC}
  `,
  ],
});

export const renderPrivacyPage = renderSupportPage;
export const renderTermsPage = renderSupportPage;
