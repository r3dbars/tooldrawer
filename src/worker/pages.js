import { guides, pageData, renderGuide } from "../guides.js";
import { SEARCH_PAGE_BY_PATH, plainText, linkedHtml } from "../search-pages.js";
import { SEARCH_PATHS } from "../search-paths.js";
import { HOSTED_MCP_URL, AGENT_COMMANDS, INSTALL_PATH, SETUP, listed } from "../connectors.js";
import registry from "../../server.json" with { type: "json" };
import { iconLinks, shareImage, shareImageAlt, iconSvg, siteName } from "../brand.js";
import { websiteCatalog } from "./site-tools.js";
import { websiteApps } from "../website.js";
import { hostedMcpOmits } from "../edition.js";
import { retiredTool } from "../tools/tool-names.js";
import { BRAND, TOOLS_CATALOG } from "./catalog.js";
import * as build from "./html.generated.js";

const EM_DASH = /\u2014/g;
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

function clean(value) {
  return String(value ?? "").replace(EM_DASH, " - ");
}

function escapeHtml(value) {
  const s = String(value ?? "");
  return ESC_TEST.test(s) ? s.replace(ESC_ALL, (c) => ESC_MAP[c]) : s;
}

const ORIGIN_SPECIAL_RE = /[\u2014&<>"'\\\u0000-\u001f\ud800-\udfff]/;
const JSON_ESC_TEST = /[\\"<\u0000-\u001f\ud800-\udfff]/;
function jsonEscapeFragment(str) {
  return JSON_ESC_TEST.test(str) ? JSON.stringify(str).slice(1, -1).replaceAll("<", "\\u003c") : str;
}

const BRAND_NAME = typeof BRAND?.name === "string" && BRAND.name ? clean(BRAND.name) : "ToolDrawer";
const BRAND_SLOGAN =
  typeof BRAND?.slogan === "string" && BRAND.slogan
    ? clean(BRAND.slogan)
    : "Your AI is the brain. ToolDrawer is the hands.";
const ESC_BRAND_NAME = escapeHtml(BRAND_NAME);
const ESC_BRAND_SLOGAN = escapeHtml(BRAND_SLOGAN);
const ESC_SHARE_ALT = escapeHtml(shareImageAlt);

// Precompute catalog partitions and path lookup once at module load.
const CATALOG = Array.isArray(TOOLS_CATALOG) ? TOOLS_CATALOG.filter(Boolean) : [];
const LIVE_TOOLS = [];
const LIVE_BY_PATH = new Map();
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
const BEFORE_HEAD_CONFLICT_RE =
  /<link rel="icon"|<body>|id="topbar" aria-label="ToolDrawer" hidden|class="intro" id="intro" hidden|<h1><\/h1>|<p><\/p>|aria-label="Switch tool\. Text to Speech is open\."|<span class="sw-name" id="toolSwitchName">Text to Speech<\/span>|<!--TOOL_GUIDE-->/;

const toolRouteMetaCache = Object.create(null);

function getToolRouteMeta(tool) {
  let meta = toolRouteMetaCache[tool.id];
  if (meta) return meta;
  const { title, description, schema } = pageData(tool.id, ORIGIN_TOKEN);
  const escTitle = escapeHtml(title);
  const escDesc = escapeHtml(description);
  const escName = escapeHtml(websiteApps[tool.id] || tool.name);
  const escTagline = escapeHtml(tool.tagline);
  const escPath = escapeHtml("/" + tool.id);
  const escImgPath = escapeHtml("/art/" + tool.id + ".webp");
  const schemaParts = (JSON.stringify(schema).replaceAll("<", "\\u003c") + "</script>").split(ORIGIN_TOKEN);
  const kind = tool.id === "voice" ? "voice" : tool.id === "transcribe" ? "transcribe" : "studio";
  const chunkMap = build.SITE_TOOL_CHUNKS;
  const preloads = chunkMap
    ? [...(chunkMap.shared || []), ...(chunkMap[kind] || [])].map(h => `<link rel="modulepreload" href="${h}" fetchpriority="low">`).join("")
    : "";
  meta = {
    h0: `<title>${escTitle}</title>\n<meta name="description" content="${escDesc}">\n<link rel="canonical" href="`,
    h1: `${escPath}">\n<meta property="og:title" content="${escTitle}">\n<meta property="og:description" content="${escDesc}">\n<meta property="og:url" content="`,
    h2: `${escPath}">\n<meta property="og:type" content="website">\n<meta property="og:site_name" content="ToolDrawer">\n<meta property="og:image" content="`,
    h3: `${escImgPath}">\n<meta property="og:image:alt" content="ToolDrawer ${escName} icon">\n<meta name="twitter:card" content="summary">\n<link rel="alternate" type="text/markdown" href="`,
    h4: `${escPath}.md" title="Markdown guide">\n<link rel="alternate" type="application/json" href="/tools.json" title="ToolDrawer tool catalog">\n<script type="application/ld+json">`,
    schemaParts,
    h5: `\n<noscript><style>#app,#topbar .add-btn,#standaloneBar{display:none!important}</style></noscript>`,
    preloads,
    h1Tag: `<h1>${escName}</h1>`,
    pTag: `<p>${escTagline}</p>`,
    switchAria: `aria-label="Switch tool. ${escName} is open."`,
    switchName: `<span class="sw-name" id="toolSwitchName">${escName}</span>`,
    guideBlock: `<noscript><p class="js-notice">Enable JavaScript to run the tool on your device. <a href="/support">Get help</a></p></noscript>
      <section id="tool-guide" data-tool="${tool.id}">
      ${renderGuide(tool.id)}</section>`,
  };
  toolRouteMetaCache[tool.id] = meta;
  return meta;
}

function buildToolHead(meta, escOrigin, jsonOrigin) {
  return (
    meta.h0 +
    escOrigin +
    meta.h1 +
    escOrigin +
    meta.h2 +
    escOrigin +
    meta.h3 +
    escOrigin +
    meta.h4 +
    meta.schemaParts.join(jsonOrigin) +
    meta.h5
  );
}

const TEMPLATE_CACHE_HALF = 4;
const ROUTE_ORIGIN_HALF = 4;
let tplCurr = new Map();
let tplPrev = new Map();
let lastTemplateHtml;
let lastTemplate;

const BODY_OPEN = "<body>";
const BODY_STANDALONE = '<body class="standalone">';
const TOPBAR_HIDDEN = 'id="topbar" aria-label="ToolDrawer" hidden';
const TOPBAR_SHOWN = 'id="topbar" aria-label="ToolDrawer"';
const INTRO_HIDDEN = 'class="intro" id="intro" hidden';
const INTRO_SHOWN = 'class="intro" id="intro"';
const ICON_PREFIX = '<link rel="icon"';
const SWITCH_ARIA_DEFAULT = 'aria-label="Switch tool. Text to Speech is open."';
const SWITCH_NAME_DEFAULT = '<span class="sw-name" id="toolSwitchName">Text to Speech</span>';

function splitSwitchSlots(s3) {
  const iAria = s3.indexOf(SWITCH_ARIA_DEFAULT);
  const iName =
    iAria !== -1
      ? s3.indexOf(SWITCH_NAME_DEFAULT, iAria + SWITCH_ARIA_DEFAULT.length)
      : s3.indexOf(SWITCH_NAME_DEFAULT);
  if (iAria !== -1 && iName !== -1) {
    return {
      s3a: s3.slice(0, iAria),
      s3b: s3.slice(iAria + SWITCH_ARIA_DEFAULT.length, iName),
      s3c: s3.slice(iName + SWITCH_NAME_DEFAULT.length),
      switchMode: 3,
    };
  }
  if (iAria !== -1) {
    return { s3a: s3.slice(0, iAria), s3b: s3.slice(iAria + SWITCH_ARIA_DEFAULT.length), s3c: "", switchMode: 1 };
  }
  if (iName !== -1) {
    return { s3a: s3.slice(0, iName), s3b: s3.slice(iName + SWITCH_NAME_DEFAULT.length), s3c: "", switchMode: 2 };
  }
  return { s3a: s3, s3b: "", s3c: "", switchMode: 0 };
}

function compileAppTemplate(html) {
  const mHead = HEAD_RE.exec(html);
  if (mHead) {
    const beforeHead = html.slice(0, mHead.index);
    if (!BEFORE_HEAD_CONFLICT_RE.test(beforeHead)) {
      const afterHead = html.slice(mHead.index + mHead[0].length);
      const iIcon = afterHead.indexOf(ICON_PREFIX);
      const iIconEnd = iIcon !== -1 ? afterHead.indexOf(">", iIcon + ICON_PREFIX.length) : -1;
      const iBody = iIconEnd !== -1 ? afterHead.indexOf(BODY_OPEN, iIconEnd + 1) : -1;
      const iTopbar = iBody !== -1 ? afterHead.indexOf(TOPBAR_HIDDEN, iBody + BODY_OPEN.length) : -1;
      const iIntro = iTopbar !== -1 ? afterHead.indexOf(INTRO_HIDDEN, iTopbar + TOPBAR_HIDDEN.length) : -1;
      const iH1 = iIntro !== -1 ? afterHead.indexOf("<h1></h1>", iIntro + INTRO_HIDDEN.length) : -1;
      if (iH1 !== -1) {
        const iP = afterHead.indexOf("<p></p>", iH1 + 9);
        if (iP !== -1) {
          const iGuide = afterHead.indexOf("<!--TOOL_GUIDE-->", iP + 7);
          if (iGuide !== -1) {
            const s1Full =
              afterHead.slice(0, iIcon) +
              iconLinks +
              afterHead.slice(iIconEnd + 1, iBody) +
              BODY_STANDALONE +
              afterHead.slice(iBody + BODY_OPEN.length, iTopbar) +
              TOPBAR_SHOWN +
              afterHead.slice(iTopbar + TOPBAR_HIDDEN.length, iIntro) +
              INTRO_SHOWN +
              afterHead.slice(iIntro + INTRO_HIDDEN.length, iH1);
            const iPreload = s1Full.indexOf("<!--TOOL_PRELOADS-->");
            const s3Parts = splitSwitchSlots(afterHead.slice(iP + 7, iGuide));
            return {
              fast: true,
              s0: beforeHead,
              s1a: iPreload !== -1 ? s1Full.slice(0, iPreload) : s1Full,
              s1b: iPreload !== -1 ? s1Full.slice(iPreload + 20) : "",
              hasPreload: iPreload !== -1,
              s2: afterHead.slice(iH1 + 9, iP),
              ...s3Parts,
              s4: afterHead.slice(iGuide + 17),
              tails: Object.create(null),
              curr: null,
              prev: null,
              lastOrigin: undefined,
              lastOriginMap: null,
            };
          }
        }
      }
      const staticAfterHead = afterHead
        .replace(ICON_RE, iconLinks)
        .replace(BODY_OPEN, BODY_STANDALONE)
        .replace(TOPBAR_HIDDEN, TOPBAR_SHOWN)
        .replace(INTRO_HIDDEN, INTRO_SHOWN);
      const fH1 = staticAfterHead.indexOf("<h1></h1>");
      if (fH1 !== -1) {
        const fP = staticAfterHead.indexOf("<p></p>", fH1 + 9);
        if (fP !== -1) {
          const fGuide = staticAfterHead.indexOf("<!--TOOL_GUIDE-->", fP + 7);
          if (fGuide !== -1) {
            const s1Full = staticAfterHead.slice(0, fH1);
            const iPreload = s1Full.indexOf("<!--TOOL_PRELOADS-->");
            const s3Parts = splitSwitchSlots(staticAfterHead.slice(fP + 7, fGuide));
            return {
              fast: true,
              s0: beforeHead,
              s1a: iPreload !== -1 ? s1Full.slice(0, iPreload) : s1Full,
              s1b: iPreload !== -1 ? s1Full.slice(iPreload + 20) : "",
              hasPreload: iPreload !== -1,
              s2: staticAfterHead.slice(fH1 + 9, fP),
              ...s3Parts,
              s4: staticAfterHead.slice(fGuide + 17),
              tails: Object.create(null),
              curr: null,
              prev: null,
              lastOrigin: undefined,
              lastOriginMap: null,
            };
          }
        }
      }
    }
  }
  return {
    fast: false,
    raw: html,
    curr: null,
    prev: null,
    lastOrigin: undefined,
    lastOriginMap: null,
  };
}

function storeTemplate(html, tpl) {
  if (tplCurr.size >= TEMPLATE_CACHE_HALF) {
    tplPrev = tplCurr;
    tplCurr = new Map();
  }
  tplCurr.set(html, tpl);
}

function getAppTemplate(html) {
  if (html === lastTemplateHtml) return lastTemplate;
  let tpl = tplCurr.get(html);
  if (tpl === undefined) {
    tpl = tplPrev.get(html);
    if (tpl !== undefined) {
      storeTemplate(html, tpl);
    } else {
      tpl = compileAppTemplate(html);
      storeTemplate(html, tpl);
    }
  }
  lastTemplateHtml = html;
  lastTemplate = tpl;
  return tpl;
}

function getOriginRouteMap(tpl, origin) {
  if (origin === tpl.lastOrigin) return tpl.lastOriginMap;
  let curr = tpl.curr;
  let originMap;
  if (curr === null) {
    if (tpl.lastOrigin !== undefined) {
      curr = new Map();
      curr.set(tpl.lastOrigin, tpl.lastOriginMap);
      tpl.curr = curr;
      originMap = Object.create(null);
      curr.set(origin, originMap);
    } else {
      originMap = Object.create(null);
    }
  } else {
    originMap = curr.get(origin);
    if (originMap === undefined) {
      originMap = tpl.prev !== null ? tpl.prev.get(origin) : undefined;
      if (originMap === undefined) originMap = Object.create(null);
      if (curr.size >= ROUTE_ORIGIN_HALF) {
        tpl.prev = curr;
        curr = new Map();
        tpl.curr = curr;
      }
      curr.set(origin, originMap);
    }
  }
  tpl.lastOrigin = origin;
  tpl.lastOriginMap = originMap;
  return originMap;
}

export function injectAppRouteMeta(html, pathname, origin) {
  if (html === lastTemplateHtml && typeof origin === "string" && typeof pathname === "string") {
    if (origin === lastTemplate.lastOrigin) {
      const hit = lastTemplate.lastOriginMap[pathname];
      if (hit !== undefined) return hit;
    } else if (lastTemplate.curr !== null) {
      const map = lastTemplate.curr.get(origin);
      if (map !== undefined) {
        const hit = map[pathname];
        if (hit !== undefined) {
          lastTemplate.lastOrigin = origin;
          lastTemplate.lastOriginMap = map;
          return hit;
        }
      }
    }
  }

  const tool = LIVE_BY_PATH.get(pathname);
  if (!tool) {
    // Preserve exact error behavior for unknown pathnames.
    pageData(tool.id, origin);
  }
  const tpl = getAppTemplate(html);
  let originMap = null;
  if (typeof origin === "string") {
    originMap = getOriginRouteMap(tpl, origin);
    const cached = originMap[pathname];
    if (cached !== undefined) return cached;
  }

  const meta = getToolRouteMeta(tool);
  const rawOrigin = String(origin);
  let escOrigin;
  let jsonOrigin;
  if (!ORIGIN_SPECIAL_RE.test(rawOrigin)) {
    escOrigin = rawOrigin;
    jsonOrigin = rawOrigin;
  } else {
    escOrigin = escapeHtml(rawOrigin);
    jsonOrigin = jsonEscapeFragment(rawOrigin);
  }
  const head = buildToolHead(meta, escOrigin, jsonOrigin);

  // The embedded MCP document never passes through this renderer.
  let rendered;
  if (tpl.fast) {
    let tail = tpl.tails[tool.id];
    if (tail === undefined) {
      const mid =
        tpl.switchMode === 3
          ? tpl.s3a + meta.switchAria + tpl.s3b + meta.switchName + tpl.s3c
          : tpl.switchMode === 1
            ? tpl.s3a + meta.switchAria + tpl.s3b
            : tpl.switchMode === 2
              ? tpl.s3a + meta.switchName + tpl.s3b
              : tpl.s3a;
      tail = tpl.s1a + (tpl.hasPreload ? meta.preloads : "") + tpl.s1b + meta.h1Tag + tpl.s2 + meta.pTag + mid + meta.guideBlock + tpl.s4;
      tpl.tails[tool.id] = tail;
    }
    rendered = tpl.s0 + head + tail;
  } else {
    rendered = tpl.raw
      .replace(HEAD_RE, () => head)
      .replace(ICON_RE, iconLinks)
      .replace("<!--TOOL_PRELOADS-->", () => meta.preloads)
      .replace(BODY_OPEN, BODY_STANDALONE)
      .replace(TOPBAR_HIDDEN, TOPBAR_SHOWN)
      .replace(INTRO_HIDDEN, INTRO_SHOWN)
      .replace("<h1></h1>", () => meta.h1Tag)
      .replace("<p></p>", () => meta.pTag)
      .replace(SWITCH_ARIA_DEFAULT, () => meta.switchAria)
      .replace(SWITCH_NAME_DEFAULT, () => meta.switchName)
      .replace("<!--TOOL_GUIDE-->", () => meta.guideBlock);
  }

  if (originMap) originMap[pathname] = rendered;
  return rendered;
}

// ---------- Task pages ----------
// A task page is the tool's own page under a search-shaped headline, with
// honest notes and real questions below the tool. The app reads the tool from
// the path (src/search-paths.js), so the tool works exactly as on its own page.
const SEARCH_CSS = `<style>
.sp-hero{max-width:var(--page-width,832px);margin:0 auto;padding:clamp(4px,1.5vw,12px) clamp(12px,3vw,24px) clamp(12px,2.4vw,22px);font-family:var(--sans);color:var(--text)}
.sp-hero h1{margin:0;font-size:clamp(26px,5vw,40px);line-height:1.1;font-weight:760;letter-spacing:-.045em;text-wrap:balance}
.sp-hero p{margin:10px 0 0;max-width:62ch;color:var(--soft);font-size:clamp(15px,1.8vw,17px);line-height:1.45;letter-spacing:-.01em;text-wrap:pretty}
#search-page{max-width:var(--page-width,832px);margin:8px auto 0;padding:20px clamp(16px,3vw,24px) 28px;border-top:1px solid var(--line);color:var(--soft);font:400 15px/1.6 var(--sans)}
#search-page h2{margin:26px 0 6px;color:var(--text);font-size:18px;line-height:1.3;font-weight:650;letter-spacing:-.02em;text-wrap:balance}
#search-page>section:first-child>h2{margin-top:0}
#search-page h3{margin:16px 0 2px;color:var(--text);font-size:15px;line-height:1.4;font-weight:600}
#search-page p{margin:0 0 8px;max-width:68ch}
#search-page :is(ol,ul){margin:6px 0 8px;padding-left:1.4em;max-width:68ch}
#search-page li{margin-block:4px;padding-left:2px}
#search-page pre{margin:6px 0 10px;padding:12px 14px;white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid var(--line);border-radius:10px;color:var(--text);font:400 13px/1.5 var(--mono)}
#search-page a{color:var(--text);text-decoration-color:var(--line-strong);text-underline-offset:3px}
#search-page nav{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
#search-page nav a{display:inline-flex;align-items:center;min-height:44px;padding:0 14px;border:1px solid var(--line);border-radius:999px;text-decoration:none;font-weight:500}
@media(hover:hover){#search-page a:hover{text-decoration-color:var(--td-gold,currentColor)}#search-page nav a:hover{border-color:var(--line-strong)}}
@media print{.sp-hero,#search-page{max-width:none}}
</style>`;

const TOOL_BY_ID = new Map(LIVE_TOOLS.map((tool) => [tool.id, tool]));
const linkLabel = (path) => SEARCH_PATHS[path]?.[1] ?? guides[path.slice(1)].linkText;
const searchText = (text) => linkedHtml(text, escapeHtml);

function searchSection({ h, p = [], steps, list, code, after }) {
  const items = steps || list;
  const tag = steps ? "ol" : "ul";
  return `<section><h2>${escapeHtml(h)}</h2>${p.map((text) => `<p>${searchText(text)}</p>`).join("")}${
    items ? `<${tag}>${items.map((text) => `<li>${searchText(text)}</li>`).join("")}</${tag}>` : ""
  }${code ? `<pre tabindex="0"><code>${escapeHtml(code)}</code></pre>` : ""}${after ? `<p>${searchText(after)}</p>` : ""}</section>`;
}

const searchBodyCache = new Map();
function searchBody(page) {
  let parts = searchBodyCache.get(page.path);
  if (parts) return parts;
  const name = escapeHtml(websiteApps[page.tool] || TOOL_BY_ID.get(page.tool).name);
  const faq = page.faq.map(({ q, a }) => `<h3>${escapeHtml(q)}</h3><p>${searchText(a)}</p>`).join("");
  const related = page.related.map((path) => `<a href="${escapeHtml(path)}">${escapeHtml(linkLabel(path))}</a>`).join("");
  parts = {
    hero: `<header class="sp-hero" id="search-hero" data-search-page="${page.tool}"><h1>${escapeHtml(page.h1)}</h1><p>${escapeHtml(page.lede)}</p></header>\n`,
    article: `\n<article id="search-page" data-search-page="${page.tool}" aria-label="About ${name}">${page.sections.map(searchSection).join("")}
      <section><h2>Questions</h2>${faq}</section>
      <section><h2>More free tools</h2><nav aria-label="Related tools">${related}<a href="/tools">All tools</a></nav></section></article>`,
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
        description: page.description,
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
<meta property="og:image" content="${escapeHtml(origin + "/art/" + tool.id + ".webp")}">
<meta property="og:image:alt" content="ToolDrawer ${escapeHtml(websiteApps[tool.id] || tool.name)} icon">
<meta name="twitter:card" content="summary">
<link rel="alternate" type="text/markdown" href="${escUrl}.md" title="Markdown guide">
<link rel="alternate" type="application/json" href="/tools.json" title="ToolDrawer tool catalog">
<script type="application/ld+json">${JSON.stringify(ld).replaceAll("<", "\\u003c")}</script>
<noscript><style>#app,#topbar .add-btn,#standaloneBar{display:none!important}</style></noscript>${SEARCH_CSS}`;
}

/** The HTML for a task page, or null when the path is not one. */
export function renderSearchPage(html, pathname, origin) {
  const page = SEARCH_PAGE_BY_PATH.get(pathname);
  const tool = page && TOOL_BY_ID.get(page.tool);
  if (!tool) return null;
  const site = String(origin);
  const rendered = injectAppRouteMeta(html, tool.path, site);
  const meta = getToolRouteMeta(tool);
  const toolHead = ORIGIN_SPECIAL_RE.test(site)
    ? buildToolHead(meta, escapeHtml(site), jsonEscapeFragment(site))
    : buildToolHead(meta, site, site);
  const { hero, article } = searchBody(page);
  // One h1 per page: the search headline. The tool switcher heading steps down to h2.
  let out = rendered.replace(toolHead, () => searchHead(page, tool, site))
    .replace(meta.h1Tag, () => "<h2" + meta.h1Tag.slice(3, -5) + "</h2>");
  const intro = out.indexOf('<div class="intro" id="intro"');
  if (intro !== -1) out = out.slice(0, intro) + hero + out.slice(intro);
  const guide = out.indexOf(meta.guideBlock);
  if (guide !== -1) {
    // Render a single hidden #tool-guide mount for client hydration without
    // duplicating the full tool guide above the task article.
    const end = guide + meta.guideBlock.length;
    const mount = `<section id="tool-guide" data-tool="${tool.id}" hidden></section>`;
    out = out.slice(0, guide) + mount + article + out.slice(end);
  }
  return out;
}

const NAV_ITEMS = [
  ["/support#help", "Help"],
  ["/support#privacy", "Privacy"],
  ["/support#terms", "Terms"],
];
const navLinks = NAV_ITEMS.map(([href, label]) => `<a href="${href}">${label}</a>`).join("");

const SHELL_STYLE_TO_TOPBAR = `${iconLinks}
<style>@font-face{font-family:Inter;src:url(/fonts/inter.woff2) format("woff2");font-weight:100 900;font-display:swap}:root{--paper:#fffaf0;--surface:#fffdf9;--well:#f2edff;--pill:#eee8ff;--ink:#432f62;--soft:#3c3454;--mute:#5e5478;--violet:#5421e2;--violet-hi:#7443fd;--violet-deep:#4312c6;--violet-ink:#4d21c7;--signal:#ff5b1d;--accent:#c5370a;--line:#e4dcf7;--line-strong:#d3c6f5;--sans:Inter,-apple-system,BlinkMacSystemFont,"Helvetica Neue",sans-serif;--mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace;--gutter:clamp(16px,4vw,32px)}*,*::before,*::after{box-sizing:border-box}html{background:var(--paper);-webkit-text-size-adjust:100%;scroll-padding-top:84px}body{margin:0;color:var(--soft);font:400 1rem/1.65 var(--sans);letter-spacing:-.012em;-webkit-font-smoothing:antialiased;overflow-wrap:anywhere}::selection{color:var(--ink);background:#dfd3ff}a{color:var(--violet-ink);text-decoration-color:rgba(84,33,226,.36);text-underline-offset:.22em;text-decoration-thickness:1.5px;transition:color .14s,text-decoration-color .14s}a:hover{color:var(--violet-deep);text-decoration-color:var(--signal);text-decoration-thickness:2px}:focus-visible{outline:2.5px solid #e0440a;outline-offset:3px;border-radius:4px}.skip{position:absolute;top:-10rem;left:var(--gutter);z-index:20;background:var(--surface);color:var(--ink);border:1px solid var(--line-strong);border-radius:10px;padding:8px 14px;font-weight:620;text-decoration:none;box-shadow:0 8px 20px -8px rgba(43,9,134,.35)}.skip:focus{top:10px}.topbar{position:sticky;top:0;z-index:10;padding:env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left);background:radial-gradient(110% 240% at 22% -35%,var(--violet-hi),var(--violet) 64%,var(--violet-deep));color:#fffaf0;border-bottom:1px solid rgba(43,9,134,.26);box-shadow:inset 0 -1px 0 rgba(255,250,240,.12),0 10px 26px -18px rgba(43,9,134,.55)}.topbar :focus-visible{outline-color:#ff8548}.topbar-inner,.foot-inner{width:min(100% - 2 * var(--gutter),960px);margin:auto;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0 24px}.topbar-inner{padding:10px 0}.brand{display:inline-flex;align-items:center;gap:9px;min-height:44px;color:#fffaf0;font-size:1.375rem;font-weight:820;letter-spacing:-.046em;font-feature-settings:"ss01";text-decoration:none}.brand:hover{color:#fffaf0}.brand .td-handle{stroke-width:8}.brand .td-wordmark{width:6.7em;height:auto;display:block}.nav,.foot-links{display:flex;align-items:center;flex-wrap:wrap;gap:0 clamp(14px,2vw,24px)}.nav a,.foot-links a{display:inline-flex;align-items:center;min-height:44px;font-size:.875rem;font-weight:560;text-decoration:none}.nav a{color:#efe9ff}.nav a:hover{color:#fffaf0;text-decoration:underline 2px rgba(255,250,240,.58);text-underline-offset:6px}.nav a[aria-current]{color:#fffaf0;font-weight:700;text-decoration:underline 2.5px #ff7d35;text-underline-offset:7px}.content{width:min(100% - 2 * var(--gutter),720px);margin:auto;padding:clamp(32px,5vw,60px) env(safe-area-inset-right) clamp(32px,5vw,60px) env(safe-area-inset-left)}.eyebrow,.tag,.meta{font:550 .78rem/1.45 var(--mono);letter-spacing:0}.eyebrow{display:flex;align-items:center;gap:10px;margin:0 0 14px;font-size:.72rem;letter-spacing:.09em;text-transform:uppercase;color:var(--violet-ink)}.eyebrow::before{content:"";flex:none;width:24px;height:3px;border-radius:99px;background:linear-gradient(90deg,#ff7d35,#ff4712)}strong{color:var(--ink)}h1,h2,h3{color:var(--violet-ink);text-wrap:balance}h1{margin:0 0 16px;font-size:clamp(2rem,6vw,3.35rem);line-height:1.05;letter-spacing:-.052em;font-weight:800;font-feature-settings:"ss01"}.lead{margin:0;max-width:62ch;font-size:clamp(1.0625rem,2vw,1.1875rem);line-height:1.55;letter-spacing:-.02em}h2{margin:34px 0 12px;padding-top:24px;border-top:1px solid var(--line);font-size:clamp(1.25rem,3.2vw,1.5rem);line-height:1.24;letter-spacing:-.036em;font-weight:720}h3{margin:24px 0 6px;font-size:1.125rem;line-height:1.35;letter-spacing:-.024em;font-weight:680}p{margin:0 0 12px;text-wrap:pretty}strong{font-weight:650}code{font:.86em/1.5 var(--mono);color:var(--ink);background:var(--well);border:1px solid var(--line);padding:2px 5px;border-radius:6px;letter-spacing:0}.codebox{display:flex;align-items:center;justify-content:space-between;gap:8px 16px;margin-top:14px;padding:6px 6px 6px 16px;border:1px solid var(--line-strong);border-radius:16px;background:var(--well);box-shadow:inset 0 1px 0 rgba(255,255,255,.72),0 2px 0 rgba(84,33,226,.08)}.codebox code{min-width:0;padding:6px 0;border:0;background:transparent;user-select:all;-webkit-user-select:all}.codebox .copy{flex:none;margin-left:auto}.copy-status{margin:6px 0 0;font-size:.875rem;color:var(--soft)}.copy-status:empty{margin:0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,295px),1fr));gap:16px;margin-top:22px}.card{min-width:0;padding:18px 20px;border:1px solid var(--line);border-radius:18px;background:linear-gradient(160deg,var(--surface),#fff9ef);box-shadow:inset 0 1px 0 #fff,0 2px 0 #e6def8,0 10px 22px -18px rgba(43,9,134,.28)}.card-head{display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:6px 10px}.tag{display:inline-block;padding:3px 10px;border-radius:999px;background:var(--pill);color:var(--violet-ink);font-weight:600}.availability{font-size:.75rem;font-weight:600;color:var(--mute)}.card h3{margin:10px 0 0}.card h3 a{color:var(--ink);text-decoration-color:rgba(84,33,226,.3)}.card h3 a:hover{color:var(--violet-ink);text-decoration-color:var(--signal)}.card p{margin:8px 0 0;font-size:.9375rem;line-height:1.5}.card .prompt{color:var(--ink);padding-left:12px;border-left:2.5px solid rgba(84,33,226,.34)}.card .meta{font-size:.75rem;color:var(--mute);margin-top:12px}.cta-row{display:flex;flex-wrap:wrap;gap:10px;margin-top:22px}.btn,.copy{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:10px 18px;border:0;border-radius:14px;cursor:pointer;font:650 .875rem/1.3 var(--sans);letter-spacing:-.018em;text-decoration:none;transition:filter .14s,transform .1s,background .14s,border-color .14s,color .14s}.btn{background:linear-gradient(155deg,#e2490d,#c83305 82%);color:#fff;box-shadow:inset 0 1px 1px rgba(255,210,178,.55),0 2px 0 #9c2503,0 8px 18px -8px rgba(200,51,5,.42)}.btn:hover{filter:brightness(1.06);color:#fff}.btn:active{transform:translateY(1px);box-shadow:0 1px 0 #9c2503}.btn.secondary{background:var(--pill);color:var(--violet-ink);border:1px solid var(--line-strong);box-shadow:inset 0 1px 0 rgba(255,255,255,.8),0 2px 0 rgba(84,33,226,.1)}.btn.secondary:hover{filter:none;background:#e4daff;border-color:#bfb0f4;color:var(--violet-deep)}.btn.secondary:active{transform:translateY(1px);box-shadow:none}.copy{border-radius:11px;min-width:6.5rem;color:#fffaf0;background:linear-gradient(155deg,#6533f2,var(--violet) 82%);box-shadow:inset 0 1px 1px rgba(255,255,255,.26),0 2px 0 #3a12a8}.copy:hover{filter:brightness(1.08);color:#fffaf0}.copy:active{transform:translateY(1px);box-shadow:0 1px 0 #3a12a8}.copy.command{min-width:9.25rem}.copy[hidden]{display:none}.callout,.slogan{margin:24px 0;padding:14px 18px;border:1px solid var(--line);border-left:4px solid var(--signal);border-radius:14px;background:linear-gradient(160deg,var(--surface),#f7f3ff);font-size:.9375rem;box-shadow:0 2px 0 rgba(84,33,226,.06)}.callout p{margin:0}.foot{padding:0 env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);border-top:1px solid var(--line);background:linear-gradient(180deg,var(--paper),#f6f1ff)}.foot-inner{padding:18px 0 26px;font-size:.8125rem;color:var(--mute)}.foot-brand{display:inline-flex;align-items:center;gap:10px}.foot-brand svg{width:22px;height:22px;border-radius:6px;object-fit:cover;flex:none;display:block;box-shadow:0 1px 3px rgba(67,18,198,.22)}.foot-links a{color:var(--mute);font-size:inherit}.foot-links a:hover{color:var(--violet-ink);text-decoration:underline 1.5px var(--signal);text-underline-offset:5px}@media (max-width:720px){html{scroll-padding-top:12px}.topbar{position:static}.topbar-inner{padding:8px 0}.nav,.foot-links{width:100%;justify-content:space-between;gap:0 8px}.nav a{font-size:.8125rem}.foot-inner{row-gap:8px}}@media (max-width:420px){.nav [href="/"]{display:none}.btn{flex:1 1 auto;font-size:.8125rem;padding-inline:10px}.codebox{padding:10px;border-radius:14px;flex-direction:column;align-items:stretch}.codebox code{font-size:.8125rem}.copy{width:100%}.card{padding:16px}}@media (prefers-reduced-motion:reduce){*{transition:none!important}}</style></head><body><a class="skip" href="#main">Skip to content</a><header class="topbar"><div class="topbar-inner"><a class="brand" href="/" aria-label="${ESC_BRAND_NAME} home">${siteName}</a><nav class="nav" aria-label="Primary">`;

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
        showTopic();
      })();
    </script>`;

const SHELL_AFTER_BODY = `
</main>
<footer class="foot">
  <div class="foot-inner">
    <span class="foot-brand">${iconSvg}<span>${ESC_BRAND_SLOGAN}</span></span>
    <div class="foot-links">
      <a href="/">Home</a>
      ${navLinks}
    </div>
  </div>
</footer>
</body>
</html>`;

const PAGE_ORIGIN_HALF = 8;

function makeOriginPageRenderer({ title, description, pathname, bodyParts }) {
  const escTitle = escapeHtml(title);
  const escDescription = escapeHtml(description);
  const escPath = escapeHtml(pathname);

  const s0 = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0b0b0c">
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
<link rel="preload" as="font" href="/fonts/inter.woff2" type="font/woff2" crossorigin>
<meta name="twitter:title" content="${escTitle}">
<meta name="twitter:description" content="${escDescription}">
${SHELL_STYLE_TO_TOPBAR}${navLinks}</nav>
  </div>
</header>
<main class="content" id="main" tabindex="-1">
  `;

  // Each break in the body is a caller-specific origin, escaped below.
  const body = [...bodyParts];
  body[0] = midPrefix + body[0];
  body[body.length - 1] += SHELL_AFTER_BODY;

  let curr = new Map();
  let prev = new Map();
  let lastOrigin;
  let lastHtml = "";

  function store(origin, html) {
    if (curr.size >= PAGE_ORIGIN_HALF) {
      prev = curr;
      curr = new Map();
    }
    curr.set(origin, html);
  }

  return function renderPage(origin) {
    if (typeof origin === "string") {
      if (origin === lastOrigin) return lastHtml;
      let hit = curr.get(origin);
      if (hit !== undefined) {
        lastOrigin = origin;
        lastHtml = hit;
        return hit;
      }
      hit = prev.get(origin);
      if (hit !== undefined) {
        store(origin, hit);
        lastOrigin = origin;
        lastHtml = hit;
        return hit;
      }
    }
    const escOrigin = escapeHtml(origin);
    const escCanonOrigin = origin == null ? String(origin) : escOrigin;
    const html = s0 + escCanonOrigin + s1 + escCanonOrigin + s2 + escOrigin + body.join(escOrigin);
    if (typeof origin === "string") {
      store(origin, html);
      lastOrigin = origin;
      lastHtml = html;
    }
    return html;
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
<meta name="theme-color" content="#0b0b0c">
<meta name="robots" content="noindex">
<title>Page not found | ToolDrawer</title>
${SHELL_STYLE_TO_TOPBAR}${navLinks}</nav>
  </div>
</header>
<main class="content" id="main" tabindex="-1">
  <h1>Page not found</h1>
  <p class="lead">${escapeHtml(retired ? retired.message : "Nothing lives at this address.")} These free tools run in your browser.</p>
  <ul>${websiteCatalog.map(tool =>
    `<li><a href="${escapeHtml(tool.path)}">${escapeHtml(websiteApps[tool.id])}</a>. ${escapeHtml(tool.tagline)}</li>`).join("")}</ul>${SHELL_AFTER_BODY}`
    .replace("</head>", () => `<style>${build.DESIGN?.pages ?? ""}</style></head>`);
}

// A tool the hosted connector omits (src/edition.js) shows where it runs instead of a call name.
function renderCatalogCard(tool) {
  const href = typeof tool.path === "string" && tool.path.startsWith("/") ? tool.path : `/${tool.id}`;
  const meta = [tool.model, tool.size].filter(Boolean).map(escapeHtml).join(" &middot; ");
  const hosted = !hostedMcpOmits.includes(tool.id);
  return `<div class="card">
        <div class="card-head">
          <span class="tag">${escapeHtml(hosted ? tool.mcpToolName || tool.id : "Browser or CLI only")}</span>
        </div>
        <h3><a href="${escapeHtml(href)}">${escapeHtml(websiteApps[tool.id] || tool.name)}</a></h3>
        <p>${escapeHtml(tool.tagline || tool.description || "")}</p>
        ${hosted && tool.examplePrompt ? `<p class="prompt">"${escapeHtml(tool.examplePrompt)}"</p>` : ""}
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
const DOCS_AGENT_HTML = AGENT_COMMANDS.map(({ name, cmd }) => `<h3>${escapeHtml(name)}</h3>${copyBlock(cmd, "command")}`).join("");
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
    <p class="lead">Try <a href="/voice">Text to Speech</a>. Press Play to hear the sample, then paste your own words. Save the take you like as a WAV. No ToolDrawer account or API key.</p>
    <div class="cta-row">
      <a class="btn" href="/install#chatgpt">Use in chat</a>
      <a class="btn secondary" href="/install#terminal">Install CLI</a>
    </div>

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
    <details class="topic"><summary id="tools">MCP tools and example prompts</summary>
    <p>Agents can read the <a href="/tools.json">JSON tool catalog</a>, <a href="/llms.txt">guide index</a> or <a href="/llms-full.txt">all tool guides</a>. Each live entry includes the MCP call name and a browser link. Calls open an interactive tool. The user chooses files on their device and decides whether to share results.</p>
    <p>Ask for a tool by name, or use these two shortcuts.</p>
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
    <p>Your browser downloads the model the first time you use a tool. It can reuse that copy next time. Private windows and some chat apps may need to download it again. Clear cached files in your browser’s site data settings.</p>
    </details>
    <details class="topic"><summary id="coding-agents">Use a coding agent</summary>
    <p>Claude Code, Codex, Gemini CLI and other agents run ToolDrawer’s local MCP server from npm. It can generate speech, transcribe audio, remove backgrounds, clean up audio and enlarge images on files on your computer without uploading them. Models download once to <code>~/.cache/tooldrawer</code>. You need Node.js 20.12 or newer.</p>
    ${DOCS_AGENT_HTML}
    <p><a href="${INSTALL_PATH}">Install guide</a> for VS Code, Cursor, Windsurf and OpenClaw, a first test and the list of local tools.</p>
    </details>
    <details class="topic"><summary id="hosted-clients">Connect another app</summary>
    <p>To open interactive panels in an editor or app, add <code>${escapeHtml(HOSTED_MCP_URL)}</code> with Streamable HTTP and no authentication. Tool calls go to ToolDrawer’s server. Files are still chosen and processed in the panel. If your client can’t show an interactive app, ask for the tool’s <code>webUrl</code>.</p>
    </details>
    <details class="topic"><summary id="listings">Registry and listings</summary>
    <p>ToolDrawer is <code>${escapeHtml(registry.name)}</code> in the official MCP Registry. See the <a href="/mcp/server-card">server card</a>, the <a href="${escapeHtml(GLAMA_LISTING_URL)}">Glama listing</a> and the <a href="${escapeHtml(registry.repository.url)}">source on GitHub</a>.</p>
    </details>
    <script>
      for (const button of document.querySelectorAll(".copy")) {
        const code = button.previousElementSibling;
        const status = button.parentElement.nextElementSibling;
        const label = button.textContent;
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
  title: "Pro is coming soon | ToolDrawer",
  description: "ToolDrawer runs free on your device. Pro is paused right now while I focus on the free on-device tools.",
  pathname: "/pro",
  bodyParts: [
    `<style>
      .pro-demand{margin-top:34px;padding-top:24px;border-top:1px solid var(--line)}
      .pro-demand h2{margin-top:0;padding-top:0;border-top:0}
      .pro-picks{display:flex;flex-wrap:wrap;gap:10px;margin:16px 0 18px}
      .content .pro-pick{display:inline-flex;align-items:center;gap:9px;min-height:44px;padding:10px 15px;border:1px solid var(--line-strong);border-radius:12px;background:var(--panel,var(--surface));color:var(--ink);font:600 .875rem/1.3 var(--sans);letter-spacing:-.014em;text-decoration:none;cursor:pointer;transition:background .15s,border-color .15s,color .15s}
      .content .pro-pick[aria-pressed="true"]{border-color:var(--gold,var(--signal));background:color-mix(in srgb,var(--gold,#f3c443) 14%,var(--panel,#1c1c1e));color:var(--ink)}
      .pro-mark{flex:none;width:14px;height:14px;border-radius:999px;border:1.5px solid var(--mid,var(--line-strong));background:transparent;display:inline-block;transition:border-color .15s,background .15s}
      .pro-pick[aria-pressed="true"] .pro-mark{border-color:var(--gold,var(--signal));background:var(--gold,var(--signal));box-shadow:inset 0 0 0 3px var(--panel,var(--pill))}
      .pro-actions{display:flex;flex-direction:column;align-items:flex-start;gap:10px}
      .pro-note{margin:0;font-size:13px;line-height:1.5;color:var(--dim,var(--mute));min-height:1.5em;max-width:60ch}
      .pro-foot-cta{margin-top:34px;padding-top:22px;border-top:1px solid var(--line)}
      @media (hover:hover){.content .pro-pick:hover{background:var(--hover,var(--well));border-color:var(--mid,var(--line-strong));text-decoration:none}.content .pro-pick[aria-pressed="true"]:hover{border-color:var(--gold,var(--signal));background:color-mix(in srgb,var(--gold,#f3c443) 20%,var(--panel,#1c1c1e))}}
    </style>
    <p class="eyebrow">ToolDrawer Pro</p>
    <h1>ToolDrawer Pro is coming soon.</h1>
    <p class="lead">Pro is paused right now while I focus on the free on-device tools. When I pick it back up, it would be a paid option for AI models too large to run on your device. You can use the free tools today without an account.</p>

    <h2 id="free-commitment">What stays free?</h2>
    <p>If a model runs well on your phone or laptop, I want you to run it there for free. You already paid for the hardware.</p>

    <h2 id="how-pro-works">Where would my file go?</h2>
    <p>With Pro, you’d run a larger model on a GPU I rent. The tool would tell you what it needs to send before you choose to upload anything. ToolDrawer would delete the input and result when the job ends.</p>

    <h2 id="why-open">Why open weights?</h2>
    <p>When someone publishes a model’s weights, I can try running it on a phone. I can make the download smaller and check what that costs in quality. For a speech model, that means listening to the same lines before and after.</p>
    <p>If I can get the same job done well on your device, I’ll move it to the free tools.</p>

    <section class="pro-demand" id="what-next" aria-labelledby="what-next-heading">
      <h2 id="what-next-heading">What would you want here?</h2>
      <p>Before I rent GPUs for larger models, I want to know which jobs you actually miss in ToolDrawer. Pick any below to start an email draft to me, or write in with your own idea.</p>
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

    <div class="cta-row pro-foot-cta">
      <a class="btn" href="/#drawer">Explore the free tools</a>
      <a class="btn secondary" href="/support#privacy">How ToolDrawer handles files</a>
    </div>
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
            email.classList.add("secondary");
            status.textContent = "Nothing is tracked or saved here. Picking above only fills a draft to hello@tooldrawer.app when you click Email.";
            return;
          }
          const list = chosen.join(", ");
          const subject = "ToolDrawer Pro " + (chosen.length === 1 ? "idea: " : "ideas: ") + list;
          const body = "I'd use ToolDrawer for:\\n- " + chosen.join("\\n- ") + "\\n\\nWhat I'd make with it:\\n";
          email.href = "mailto:hello@tooldrawer.app?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(body);
          email.textContent = chosen.length === 1 ? "Email my pick (1)" : "Email my picks (" + chosen.length + ")";
          email.classList.remove("secondary");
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

const TERMS_MODELS = [...new Set(LIVE_TOOLS.map((tool) => tool.model).filter(Boolean))];
const TERMS_MODEL_LIST = (TERMS_MODELS.length ? TERMS_MODELS : ["Kokoro-82M", "Moonshine-Tiny"])
  .map((model) => `<code>${escapeHtml(model)}</code>`)
  .join(", ");

export const renderSupportPage = makeOriginPageRenderer({
  title: "Help, Privacy and Terms | ToolDrawer",
  description: "Help with ToolDrawer, private files, downloads and chat connectors.",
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
    <p class="lead">Effective December 18, 2026. Files you choose inside a tool stay on your device. Your chat provider receives what you put in chat. ToolDrawer’s server receives what your assistant sends in a tool call.</p>

    <div class="callout">
      <p><strong>For sensitive material,</strong> open a tool directly in your browser and paste text or choose a file there. Anything you attach or type in chat already goes to your chat provider.</p>
    </div>

    <details class="topic"><summary>1. Accounts, tracking and diagnostic settings</summary>
    <p>ToolDrawer requires no account, email address or API key. Cloudflare can collect page performance data such as page paths and load times. ToolDrawer does not use advertising pixels or session recorders.</p>

    <h3 id="usage">Basic diagnostics (on by default)</h3>
    <p>To find out why a tool fails or loads slowly, the website and chat cards that receive a reporting ticket send basic diagnostics unless your browser signals Global Privacy Control or Do Not Track. They go through Cloudflare to PostHog, and error categories go to Sentry.</p>
    <details><summary>What basic diagnostics include</summary>
    <p>Basic diagnostics say which page or tool opened; when a run starts and how it ends (ready, failed, timed out, blocked, cancelled, empty or a finished workflow step) with stage timings; how the input arrived, such as a file, typed text, a sample or the microphone, but never the input itself; the time to the first useful result and the length of the audio a run reads or makes; model loading steps with load times, model sizes, whether files came from the browser cache or the network, whether loading switched to a backup download source or another backend, with a fixed reason code for the switch, and whether the smaller model file was used; which version of the app’s model file, its weight format and the model library version were used, with a random ID for each model load; the processing backend and whether a GPU is available; memory and page responsiveness while a tool runs; whether a run was still running when the page was hidden or closed, or when the next page load in the same tab found it unfinished, with the step it had reached, the model and backend, whether the page was reloaded and a rough band for how long ago it started; error types with a fixed error code, status and stage, and which part of the app’s own code caught the error; save and export outcomes with the file’s broad type, such as audio or image, and its size in whole megabytes; playback state, position, speed, pauses and gaps; page visibility and connection changes; card start-up and connection steps; and device categories: platform, device type, browser and major version, OS major version, host app, rough memory and processor bands, GPU, worker and isolation support, touch and a screen width band; device capability bands: WebAssembly SIMD, threads support and shared memory, whether a GPU adapter is available (or a software GPU), two GPU features, whether storage is persistent, which recording formats work, and why a model ran on the processor instead of the GPU. App build and a debug flag are included. Each report also names its event and step, the tool, whether it came from the website or a card, which chat app family opened the card, whether the full or focused set of tools served it, random IDs for the visit, the page view and the report, its order and the time since the page opened, how many earlier reports were lost, and that it is a basic report.</p>
    <p>On the website, the first page of a visit also says how you arrived, as one broad category: typed or bookmarked, from another ToolDrawer page, a search engine, a chat assistant, GitHub, npm, an MCP directory, a social site or somewhere else. If you followed one of our own listing links, it also sends that listing’s short name, such as <code>glama</code>, which we put in the link as <code>?via=</code>. Your browser works out the category itself. The address you came from, its site name and the rest of the link are never sent, and the <code>via</code> part is removed from the address bar so it does not travel when you share the page.</p>
    </details>
    <p>Basic diagnostics never include your text, audio, file contents, filenames, links, search words, error messages, which buttons or controls you use, voice choices, feedback or the chat app’s own request IDs. No cookies are set. On the website a random visit ID in tab storage groups events for up to 30 minutes. While a tool runs on the website, a small note in tab storage holds the tool, a random run ID, its step, model and backend, so the next load in that tab can tell a run that stopped unexpectedly from one you closed; it is removed when the run ends. A card uses random IDs that last only as long as the card. When a card’s run starts and ends, its report also carries a random ID that ToolDrawer’s server created for the request that opened the card, so we can tell which request led to which run. That ID is made by our server, holds no text, account or personal details, is kept only in the card’s memory and is never sent when basic diagnostics are off. A card’s run start also says, as one fixed reason, whether it carries that ID or why not, such as no request, an edited request or another tool.</p>
    <label><input id="basic-choice" type="checkbox"> Send basic diagnostics from this browser</label>
    <p id="basic-state" role="status"></p>
    <p>Turning this off stops reports right away, clears the visit ID and stores a plain off setting in this browser. In a chat card, open Card diagnostics at the top of the card to turn reporting off for that card. A new card starts separately.</p>
    <h3 id="detailed">Detailed usage (opt-in)</h3>
    <p>When you turn this on, ToolDrawer also sends which buttons and controls you use, file selections, drops, paste and edit activity, feedback, return-day buckets, model and voice settings, experiment variant, local quality counts (never inputs), delivery gaps, a storage quota band (under 1 GB, 1 GB, 10 GB or 100 GB and up) and coarse GPU memory-limit bands. Controls are named by fixed labels, never by their text. Edits are sent as character counts only. Errors include the error message with links, paths, filenames, emails, numbers and quoted text removed. An opt-in version stored in this browser prevents reports from an earlier consent period from resuming. Reports exclude inputs, file contents, names, drafts, chat arguments and full URLs. No advertising or session recording.</p>
    <label><input id="usage-choice" type="checkbox"> Share detailed usage and error reports from this browser</label>
    <p id="usage-state" role="status"></p>
    <p>Your choice stays on this browser, with only the last active UTC day stored locally for return-day buckets. Turn this off to stop detailed reports and clear that local day. Detailed card reports require a separate opt-in under Device &amp; privacy in the card and include the same details for that card. Some hosts prevent reporting.</p>
    <p id="diagnostics-log">The Diagnostics log under Device &amp; privacy in a card lists recent events and errors from this page. It stays on your device and is never sent. Copy report puts it on your clipboard, so you decide whether to share it with support. On the website, add <code>?td_debug=1</code> to a page address to show the same log and mark this browser’s reports as debug reports. It does not turn reports on. <code>?td_debug=0</code> turns it off.</p>
    <script>
      (() => {
        const key = "td-metrics-v1", off = "td-basic-v1";
        const basic = document.getElementById("basic-choice"), box = document.getElementById("usage-choice");
        const signal = navigator.globalPrivacyControl === true || navigator.doNotTrack === "1";
        function unavailable() {
          basic.checked = box.checked = false;
          basic.disabled = box.disabled = true;
          document.getElementById("usage-state").textContent = "Storage unavailable. Reports are off.";
        }
        function show() {
          box.checked = localStorage.getItem(key) === "on";
          basic.checked = box.checked || (!signal && localStorage.getItem(off) !== "off");
          document.getElementById("basic-state").textContent = signal && !box.checked ?
            "Your browser signals Global Privacy Control or Do Not Track, so basic diagnostics are off." : "";
        }
        try { show(); } catch { unavailable(); }
        basic.disabled ||= signal;
        // Listeners run before metrics.js syncs, so storage is current when it reads it.
        basic.onchange = () => {
          try {
            if (basic.checked) localStorage.removeItem(off);
            else {
              localStorage.setItem(off, "off");
              localStorage.removeItem(key); localStorage.removeItem(key+"-epoch"); localStorage.removeItem("td-report-day"); localStorage.removeItem("td-debug");
              sessionStorage.removeItem(key);
            }
            show();
          } catch { unavailable(); }
        };
        box.onchange = () => {
          try {
            if (box.checked) { localStorage.removeItem(off); localStorage.setItem(key+"-epoch", crypto.randomUUID()); localStorage.setItem(key,"on"); }
            else { localStorage.removeItem(key); localStorage.removeItem(key+"-epoch"); localStorage.removeItem("td-report-day"); sessionStorage.removeItem(key); }
            show();
          } catch { unavailable(); }
        };
      })();
    </script>
    </details>
    <details class="topic"><summary>2. Local processing</summary>
    <p>ToolDrawer runs its models in your browser or the interactive view inside your chat app. Files you select there and audio you record there stay on your device during processing.</p>
    </details>
    <details class="topic"><summary>3. Remote MCP requests</summary>
    <p>When your assistant calls a tool, it sends the tool name and arguments to <code>`,
    `/mcp</code>. These can include search words for <code>find_tool</code>, a tool ID for <code>open_tool</code>, or a draft for <code>read_aloud</code>. ToolDrawer sends the tool details back to your chat provider. A prefilled link can contain text, so review it before sharing.</p>

    <p>Cloudflare counts protocol requests by time, endpoint, client family when recognizable, tool, request category, result type and latency. A call can be automatic. PostHog MCP Analytics receives these categories, the client family (a recognized name, or only the fact that an unrecognized name was sent, never the name itself), the HTTP library family and protocol version, advertised tools, recognized argument names, bounded intent categories, missing-capability reasons and random identifiers for calls and short-lived connections. If you opt in inside a panel, a random call ID can link a chat request to the first run you start. Read Aloud keeps that ID in memory while you decide. The link expires after 30 minutes. If you edit the draft, start a run before opting in or turn reporting off, the panel drops the link. These measurements exclude conversation IDs, raw user agents, raw search queries, argument values and result content.</p>
    </details>
    <details class="topic"><summary id="downloads">4. Model and library downloads</summary>
    <p>Cloudflare R2 serves public models from <code>models.tooldrawer.app</code>. Your browser can also fetch model files and the optional sample clip from Hugging Face (<code>huggingface.co</code>, <code>*.hf.co</code>, <code>*.xethub.hf.co</code>), public face and sound models from Google Cloud Storage (<code>storage.googleapis.com</code>) and JavaScript runtime modules from jsDelivr (<code>cdn.jsdelivr.net</code> or <code>fastly.jsdelivr.net</code>). Those third-party hosts receive standard HTTP request metadata (such as your IP address and browser user agent) when delivering static files, subject to their own privacy policies. None of your personal text or audio is sent to them.</p>

    <p><a href="https://models.tooldrawer.app/licenses/sources.txt">Model sources and licenses</a> include <a href="https://huggingface.co/KittenML/kitten-tts-nano-0.8-int8">KittenTTS Nano 0.8</a>, <a href="https://huggingface.co/KittenML/kitten-tts-nano-0.2">KittenTTS Nano 0.2</a>, <a href="https://huggingface.co/gradium/phonon-31m-en">Phonon 31M</a> and <a href="https://huggingface.co/gradium/phonon-voices">Phonon Voices</a> (<a href="/licenses/phonon.txt">Apache 2.0</a>), <a href="https://huggingface.co/onnx-community/ormbg-ONNX">OR-MBG</a>, <a href="https://huggingface.co/Xenova/whisper-tiny.en">Whisper Tiny</a>, <a href="https://github.com/tesseract-ocr/tesseract">Tesseract</a>, <a href="https://github.com/xiph/rnnoise">RNNoise</a>, <a href="/licenses/kokoro.txt">Kokoro (Apache 2.0)</a> and <a href="/licenses/moonshine.txt">Moonshine Tiny (MIT)</a>. See also <a href="/licenses/compact.txt">audio, photo, translation and document model credits</a>.</p>
    </details>
    <details class="topic"><summary>5. Browser cache storage</summary>
    <p>Your browser can save model files, voice presets and the public sample clip locally. Your browser may remove them to free up space. This data stays on your device and can be deleted at any time using the Clear Cache button inside ToolDrawer or your browser's site data settings.</p>

    <p>The tool library stores favorite and recent tool IDs on this device where allowed. You can remove stars and clear recent tools under Device &amp; privacy. Clearing site data also removes these preferences. Copy diagnostics includes capability flags and the last recorded issue category, never your file contents.</p>
    </details>
    <details class="topic"><summary>6. Local-only microphone usage</summary>
    <p>Microphone access is only requested if you explicitly press Record inside Speech to Text. Recorded audio is decoded and transcribed in local browser memory and is discarded when you clear the take or close the tab. Audio is never streamed to a remote server.</p>
    </details>
    <details class="topic"><summary>7. Sharing results with chat</summary>
    <p>Choosing <strong>Save via chat app</strong> passes the exported file to your host for download. If you select <strong>Stop waiting</strong>, the host may still finish saving the file. To keep it entirely outside the host, use the website. Choose <strong>Send to chat</strong> to share a result with your assistant. This adds the result text and related details, such as the selected narrator, to the assistant’s context. You may see no new message in the conversation. When a run ends, the card also tells the assistant, where the chat app supports it, which tool ran, whether it worked, failed or was cancelled, roughly how long it took, the kind of result and whether you saved it. Never your text, files, file names or results. Turning off Card diagnostics, or sending Global Privacy Control or Do Not Track, stops this too. Your provider’s privacy policy applies to what you share.</p>
    </details>
    <details class="topic"><summary>8. Infrastructure</summary>
    <p>The static web shell and stateless MCP endpoint (<code>`,
    `/mcp</code>) are served through Cloudflare Workers. Standard transient network logs may be handled by Cloudflare for routing and abuse protection. ToolDrawer does not persist tool inputs or outputs in any database. When a page, report, caption lookup or MCP request fails on the server, ToolDrawer records the kind of route, error type, a fixed error code and the status, sends that category to Sentry, and counts rejected reports and failed report deliveries by reason. It also times how long the server waits on YouTube, its file store, its report destinations and its rate limiter, by kind of route and result class. Cloudflare keeps the server’s own log lines, which name only where a report failed to go and its status. These records never include the address, query, request content or error message.</p>
    </details>
    <details class="topic"><summary id="cli">9. Command line and local MCP server</summary>
    <p>The <code>tooldrawer</code> npm package runs tools on your computer for coding agents and the terminal. It reads and writes only the files you or your agent name and never uploads them. It downloads model files from <code>models.tooldrawer.app</code>, checks each against a pinned SHA-256 and caches them in <code>~/.cache/tooldrawer</code>. YouTube Transcript contacts YouTube only when given a link or video ID. <code>tooldrawer doctor</code> checks the model host and this site’s status page and sends no data.</p>
    <p>Usage reports are off by default. If you set <code>TOOLDRAWER_DIAGNOSTICS=1</code>, the package sends one summary per tool attempt through ToolDrawer’s server to PostHog: the command, whether it ran from the terminal or MCP, a recognized MCP client family, the operating system, package version, whether it worked, a fixed error or download fallback code, which pinned model file, weight variant and library version ran (fixed labels such as <code>q8</code> or <code>ort-node-1-24-3</code>), elapsed time, cache hits, network attempts, downloaded bytes and download time, the processor architecture, the Node.js and operating system major versions, the step a failed run stopped in, a random ID made fresh each time the package starts so its reports can be grouped, and a coarse band for how recently you last reported a run. For that band it keeps only the day of the last report in a <code>report-day</code> file in the cache folder. Reports exclude arguments, file names, file contents, output, raw client names and persistent identifiers. <code>--offline</code> and <code>DO_NOT_TRACK=1</code> stop reports.</p>
    </details>
    <details class="topic"><summary id="processors">10. Service providers</summary>
    <p>ToolDrawer uses these processors to run the service. Each receives only the data described above.</p>
    <ul>
      <li><strong>Cloudflare</strong> hosts the website and MCP server on Workers, serves model files from R2 and counts MCP requests.</li>
      <li><strong>PostHog</strong> stores diagnostics, usage reports and MCP Analytics categories forwarded by ToolDrawer’s server.</li>
      <li><strong>Sentry</strong> stores error categories from the website, chat cards and ToolDrawer’s server, plus scrubbed error messages from detailed reports.</li>
    </ul>
    <p>Model and library hosts in section 4 deliver public files and are not sent your content. Your chat provider handles your conversation under its own policy.</p>
    </details>
    <details class="topic"><summary id="contact">11. Contact</summary>
    <p>Questions or privacy requests? Email <a href="mailto:hello@tooldrawer.app">hello@tooldrawer.app</a> or visit <a href="#help">ToolDrawer support</a>.</p>
    </details>

    <h2 id="terms">Terms of Use</h2>
    <p class="lead">Effective date: December 18, 2026. ToolDrawer is an open-source, free-to-use local AI toolbox served from `,
    `.</p>

    <details class="topic"><summary>1. Open-source license</summary>
    <p>ToolDrawer's <a href="${escapeHtml(registry.repository.url)}">source code</a> is released under the <strong>MIT License</strong> by its maintainers. The open-weight models loaded by your browser (${TERMS_MODEL_LIST}) remain subject to their own open-source model licenses.</p>
    </details>
    <details class="topic"><summary>2. Provided as is</summary>
    <p>ToolDrawer is provided free of charge on an "as is" and "as available" basis, without warranties of any kind, express or implied, including fitness for a particular purpose, accuracy of transcriptions or speech, or uninterrupted availability. Tools marked "coming soon" are plans, not promises.</p>
    </details>
    <details class="topic"><summary>3. Your content and responsibility</summary>
    <p>Because processing happens locally on your own device, you keep full ownership of and responsibility for any text, recordings, audio files, or transcripts you process with ToolDrawer. You are responsible for making sure you have the rights and consent needed to record or transcribe any audio you load. Text your assistant sends to a tool passes through ToolDrawer’s server as the <a href="#privacy">Privacy Policy</a> describes.</p>
    </details>
    <details class="topic"><summary>4. Acceptable use</summary>
    <p>Do not abuse the hosted Worker endpoint with automated denial-of-service traffic or use ToolDrawer to violate applicable laws.</p>
    </details>
    <details class="topic"><summary>5. Limitation of liability</summary>
    <p>To the maximum extent permitted by law, ToolDrawer and its maintainers are not liable for any direct, indirect, incidental, or consequential damages arising out of your use of, or inability to use, the site, MCP connector, or locally cached models.</p>
    </details>
    <details class="topic"><summary>6. Changes and contact</summary>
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
