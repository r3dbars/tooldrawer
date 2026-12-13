// ToolDrawer landing page for GET /.
// Writing rule: plain words, short sentences, and no em dashes anywhere.

import { hero, navigation, shortcuts, welcome } from "./showcase.js";
import { STORY_HTML, HOME_VERSION } from "./html.generated.js";
import { iconLinks, shareImage, iconSvg, wordmarkSvg } from "../brand.js";
import { BRAND, TOOLS_CATALOG } from "./catalog.js";

const FALLBACK_ORIGIN = "https://tooldrawer.app";
const MCP_NAME = "tooldrawer";
import { HOSTED_MCP_URL, CLAUDE_CONNECTORS_URL, CHATGPT_PLUGINS_URL, SETUP, CLI_COMMANDS, PRIVACY_TIP, INVITES, LIBRARY_PROMPT } from "../connectors.js";

const CATEGORIES = ["Audio", "Images", "Text", "Privacy"];

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJson(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

function cleanOrigin(origin) {
  try {
    const url = new URL(String(origin || ""));
    if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
  } catch {
    // fall through
  }
  return FALLBACK_ORIGIN;
}

function b64json(obj) {
  const json = JSON.stringify(obj);
  if (typeof btoa === "function") return btoa(json);
  return Buffer.from(json, "utf8").toString("base64");
}

function deepLinks(mcpUrl) {
  return {
    cursor: `cursor://anysphere.cursor-deeplink/mcp/install?name=${MCP_NAME}&config=${b64json({ type: "http", url: mcpUrl })}`,
    vscode: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: MCP_NAME, type: "http", url: mcpUrl }))}`,
    lmstudio: `lmstudio://add_mcp?name=${MCP_NAME}&config=${encodeURIComponent(b64json({ url: mcpUrl }))}`,
  };
}

// ---------- Icons ----------

const ACCENT = "#ff692e";
const svgOpen = (extra = "") =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>`;

const TOOL_ICONS = {
  voice: `${svgOpen()}<path d="M4 10v4M8 7v10M16 8v8M20 11v2"/><path class="ac" d="M12 4v16" stroke="${ACCENT}"/></svg>`,
  transcribe: `${svgOpen()}<rect x="4.5" y="3" width="5" height="10" rx="2.5"/><path d="M2.5 10.5a4.5 4.5 0 0 0 9 0M7 15v4.5M14.5 7h6M14.5 11h6"/><path class="ac" d="M14.5 15h3.5" stroke="${ACCENT}"/></svg>`,
  cutout: `${svgOpen()}<rect x="3" y="3" width="18" height="18" rx="3.5" stroke-dasharray="2.2 2.6"/><path d="M6.8 18.6a5.2 5.2 0 0 1 10.4 0"/><circle class="ac" cx="12" cy="9.6" r="3" fill="${ACCENT}" stroke="none"/></svg>`,
  ocr: `${svgOpen()}<path d="M3 8V5.5A2.5 2.5 0 0 1 5.5 3H8M16 3h2.5A2.5 2.5 0 0 1 21 5.5V8M21 16v2.5a2.5 2.5 0 0 1-2.5 2.5H16M8 21H5.5A2.5 2.5 0 0 1 3 18.5V16M7.5 9.5h9M7.5 12.5h9"/><path class="ac" d="M7.5 15.5h5" stroke="${ACCENT}"/></svg>`,
  scrub: `${svgOpen()}<path d="M4 6.5h16M4 17.5h10M18.5 12H20"/><rect class="ac" x="4" y="10" width="11.5" height="4" rx="1.2" fill="${ACCENT}" stroke="none"/></svg>`,
  denoise: `${svgOpen()}<path d="M2.5 12l1.4-3.2 1.6 6.4 1.5-5.4 1.4 4.2 1.4-2"/><path class="ac" d="M12.5 12c1.2-3.6 2.6-3.6 3.8 0s2.6 3.6 3.8 0" stroke="${ACCENT}"/></svg>`,
  upscale: `${svgOpen()}<rect x="3" y="12" width="9" height="9" rx="2"/><path d="M3 8.5V5.5A2.5 2.5 0 0 1 5.5 3h13A2.5 2.5 0 0 1 21 5.5v13a2.5 2.5 0 0 1-2.5 2.5h-3" stroke-dasharray="2.2 2.4"/><path class="ac" d="M13.5 10.5 18 6M14 6h4v4" stroke="${ACCENT}"/></svg>`,
  cluster: `<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="currentColor"><circle cx="6.5" cy="7.5" r="2.3"/><circle cx="4.8" cy="14.5" r="2.3"/><circle cx="10.2" cy="12.4" r="2.3"/></g><g class="ac" fill="${ACCENT}"><circle cx="17.5" cy="8.5" r="2.3"/><circle cx="14.6" cy="16.6" r="2.3"/><circle cx="19.6" cy="15.4" r="2.3"/></g></svg>`,
};

const OUT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 16 16 8M9.5 8H16v6.5"/></svg>`;
const PLUS = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`;
const MAG = `<svg class="mag" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>`;
const CLOSE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`;
// ---------- Pieces ----------

function searchText(t) {
  return [t.id, t.name, t.fullName, t.category, t.model, t.tagline, t.description, t.mcpToolName || "", ...t.tags]
    .join(" ")
    .toLowerCase();
}

function liveCard(t, index) {
  const priority = index < 2 ? "" : ' fetchpriority="low"';
  const art = t.art ? `<img src="/art/${esc(t.art)}.webp" alt="" width="640" height="427" loading="lazy" decoding="async"${priority}>` : "";
  return `<a class="tool live" href="${esc(t.path)}" data-tool-card data-tool="${esc(t.id)}" data-status="live" data-cat="${esc(t.category.toLowerCase())}" data-search="${esc(searchText(t))}" aria-label="Open ${esc(t.fullName)}">
  <h2>${esc(t.name)}</h2>
  <p>${esc(t.tagline)}</p>
  ${art}
</a>`;
}

function soonCard(t) {
  return `<article class="tool soon" data-tool-card data-tool="${esc(t.id)}" data-status="soon" data-cat="${esc(t.category.toLowerCase())}" data-search="${esc(searchText(t))}">
  ${TOOL_ICONS[t.id] || ""}
  <h3>${esc(t.fullName)}</h3>
  <p>${esc(t.tagline)}</p>
</article>`;
}

const CSS = `
:root{
  --paper:#faf9ff;--card:#ffffff;--ink:#201934;--ink-2:#2b2925;--mute:#6b675f;--faint:#99948a;
  --line:#e6e0f2;--line-2:#dbd3ef;--tray:#f3eee5;--signal:#ff692e;--signal-ink:#5221cb;--led:#1c8552;--gadget:#151513;
  --sans:Inter,-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Inter,Roboto,"Helvetica Neue",Arial,sans-serif;
  --mono:ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace;
  --ease:cubic-bezier(.2,.8,.2,1);
}
*,*::before,*::after{box-sizing:border-box}
[hidden]{display:none!important}
html{scroll-behavior:smooth;-webkit-text-size-adjust:100%;background:var(--paper)}
html.modal-open{overflow:hidden}
body{margin:0;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);background:var(--paper);color:var(--ink);font:400 16px/1.55 var(--sans);-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;overflow-x:hidden}
a{color:inherit}
button{font-family:inherit}
::selection{background:rgba(242,84,45,.22)}
:focus-visible{outline:2px solid var(--signal);outline-offset:3px}
.sr{position:absolute!important;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
/* Buttons */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:9px;height:46px;padding:0 18px;border-radius:13px;border:0;font:650 15px/1 var(--sans);letter-spacing:-.01em;text-decoration:none;cursor:pointer;white-space:nowrap;transition:transform .16s var(--ease),box-shadow .16s var(--ease),background .16s,filter .16s}
.btn svg{width:17px;height:17px;flex:none}
.btn-ink{background:linear-gradient(#272623,#201934);color:#fbf9f5;box-shadow:inset 0 0 0 1px #201934,inset 0 2px 0 #ffffff24,0 2px 3px #2a211118,0 6px 12px -6px #2a211135}
.btn-signal{background:var(--signal);color:var(--ink);box-shadow:inset 0 1px 0 #ffffff40,inset 0 -2px 0 #76220f38,0 2px 4px #67251012}
@media(hover:hover){
  .btn-ink:hover,.btn-signal:hover{filter:brightness(1.12);transform:translateY(-1px)}
}
.btn:active{transform:translateY(1px) scale(.985)}
.btn-sm{height:38px;padding:0 14px;font-size:14px;border-radius:11px}
.btn-sm svg{width:15px;height:15px}
/* Catalog */
@font-face{font-family:Inter;src:url(/fonts/inter.woff2) format("woff2");font-weight:100 900;font-display:swap}
.wrap{width:min(90%,1140px);margin-inline:auto}
.brand{display:inline-flex;min-height:44px;align-items:center}
.search{position:relative;display:flex;align-items:center;gap:12px;width:94%;max-width:500px;height:54px;background:var(--card);border:1px solid #c3bfb6;border-radius:15px;padding:0 12px 0 17px;box-shadow:0 2px 3px #31261008,0 5px 12px -6px #31261010;transition:border-color .2s,box-shadow .2s}
.search:focus-within{border-color:var(--signal-ink);box-shadow:0 0 0 4px #ef490e1a}
.mag{width:22px;flex:none;stroke-width:1.9;pointer-events:none}
.search:focus-within .mag{color:var(--signal-ink)}
.search-hit{position:absolute;inset:0;cursor:text}
.search input,.clear{position:relative}
.search input{flex:1;min-width:0;height:100%;background:none;border:0;outline:none;padding:0;font:450 17px var(--sans);letter-spacing:-.02em;color:var(--ink)}
.search input::placeholder{color:#696862;opacity:1}
.search input::-webkit-search-cancel-button{display:none}
.search kbd{font:550 13px var(--sans);white-space:nowrap;letter-spacing:.02em;background:var(--paper);padding:4px 7px;border:1px solid #e4e2de;border-radius:7px;box-shadow:0 1px 0 #dedad2;color:#55534f;pointer-events:none}
.search input:not(:placeholder-shown) ~ kbd{display:none}
.clear{display:grid;place-items:center;width:44px;height:44px;padding:0;border:0;border-radius:12px;background:none;cursor:pointer;margin-right:-8px;color:var(--mute)}
.clear svg{width:22px;padding:3px;border-radius:50%;background:#efede8;stroke-width:2.4}
.clear:is(:hover,:focus-visible) svg{color:white;background:var(--ink)}
#drawer{scroll-margin-top:68px}
.pills{gap:4px}
.pill-btn{appearance:none;min-width:44px;min-height:44px;border:0;background:none;color:#504f4d;font:550 16px var(--sans);letter-spacing:-.025em;cursor:pointer;padding:0 17px;border-radius:100px;white-space:nowrap;transition:background .18s,color .18s,transform .15s var(--ease)}
@media(hover:hover){.pill-btn:hover{background:#ebe9e3}}
.pill-btn[aria-pressed=true]{background:#5421e2;color:#fff;box-shadow:inset 0 1px 0 #ffffff20,0 2px 3px #291b0a12}
.pill-btn:active{transform:scale(.96)}
.grid-live,.grid-soon{display:grid;gap:16px}
.grid-live{grid-template-columns:repeat(4,minmax(0,1fr))}
.live{display:flex;flex-direction:column;text-decoration:none;background:#fff;border:1px solid var(--line);border-radius:22px;padding:20px 21px 24px;box-shadow:0 3px 0 #43277108;transition:border-color .2s,transform .2s var(--ease),box-shadow .2s}
.live h2{font-size:clamp(21px,2vw,26px);font-weight:750;letter-spacing:-.05em;line-height:1.12;margin:0;overflow-wrap:anywhere}
.live p{font-size:16px;line-height:1.35;letter-spacing:-.025em;color:#655e77;margin:6px 0 0;text-wrap:pretty}
.live img{order:-1;width:110px;height:80px;object-fit:contain;object-position:left center;margin:0 0 14px -6px;transition:transform .32s var(--ease)}
@media(hover:hover){
  .live:hover{transform:translateY(-2px);border-color:#b198ef;box-shadow:0 7px 14px -7px #43277129}
  .live:hover img{transform:rotate(-4deg) scale(1.06)}
}
.live:active{transform:translateY(1px);box-shadow:none}
#soonGroup{margin-top:22px;border-top:1px solid var(--line-2)}
summary{display:flex;align-items:center;gap:12px;cursor:pointer;list-style:none;font-weight:570;letter-spacing:-.02em;padding:17px 4px}
summary::-webkit-details-marker{display:none}
summary:before{content:"";width:9px;height:9px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:translateY(-2px) rotate(45deg);transition:transform .2s}
details[open] summary:before{transform:translateY(2px) rotate(225deg)}
#soonCount{background:#eae8e3;border-radius:16px;padding:2px 9px;font-size:13px}
.grid-soon{grid-template-columns:repeat(3,minmax(0,1fr));padding-bottom:22px;gap:18px 32px}
.soon{display:grid;grid-template-columns:26px 1fr;gap:5px 10px;padding:12px 0}
.soon svg{width:24px}
.soon h3,.soon p{margin:0;letter-spacing:-.022em;font-size:16px}
.soon p{grid-column:2;color:#5d5b56;font-size:14px}
.empty{text-align:center;padding:40px 0 64px;overflow-wrap:anywhere}
.empty button{margin-top:14px}
.empty b{display:block;letter-spacing:-.025em;font-size:18px}
dialog{width:min(92vw,480px);padding:30px;border-radius:22px;background:var(--paper);border:0;color:inherit;box-shadow:0 24px 64px #17120c36}
dialog::backdrop{background:#15141066;backdrop-filter:blur(4px)}
dialog form{float:right}
dialog h2{font-size:32px;letter-spacing:-.05em;margin:4px 0}
dialog h3{font-size:17px;letter-spacing:-.03em;margin:18px 0 4px}
dialog p{font-size:15px;margin:0;color:#575650}
dialog .btn{margin-top:20px}
html:has(dialog[open]){overflow:hidden}
/* Modal */
.modal{position:fixed;inset:0;z-index:100;display:flex;align-items:flex-end;justify-content:center}
.scrim{position:absolute;inset:0;background:rgba(22,21,19,.42);-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px);opacity:0;transition:opacity .24s}
.sheet{position:relative;width:100%;max-width:560px;max-height:92vh;max-height:92dvh;overflow:auto;overscroll-behavior:contain;padding:0 18px calc(22px + env(safe-area-inset-bottom));scroll-padding-top:104px;border-radius:26px 26px 0 0;background:var(--paper);box-shadow:0 -24px 60px -24px rgba(0,0,0,.4);transform:translateY(100%);transition:transform .32s var(--ease)}
.modal.is-open .scrim{opacity:1}
.modal.is-open .sheet{transform:none;opacity:1}
.sheet-head{position:sticky;top:0;z-index:1;display:flex;align-items:flex-start;gap:10px;padding:20px 0 15px;background:var(--paper);border-bottom:1px solid var(--line-2)}
.sheet-head h2{margin:0;font-size:clamp(21px,5.7vw,28px);line-height:1.15;letter-spacing:-.045em}
.sheet-head p{margin:4px 0 0;color:var(--mute);font-size:14px}
.x{flex:none;margin-left:auto;width:44px;height:44px;border:0;border-radius:50%;display:grid;place-items:center;background:var(--card);color:var(--ink);cursor:pointer;box-shadow:inset 0 0 0 1px var(--line-2);transition:background .15s,transform .15s}
.x:active,.app:active{transform:scale(.97)}
.x svg{width:18px;height:18px}
.x:hover{background:var(--tray)}
.url{display:flex;align-items:center;gap:9px;margin-top:16px;padding:5px 5px 5px 14px;border-radius:14px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line-2)}
.url .led{flex:none;width:7px;height:7px;background:var(--led);border-radius:50%;box-shadow:0 0 0 3px #1c855215}
.url code{flex:1;min-width:0;overflow-wrap:anywhere;-webkit-user-select:all;user-select:all;font:550 13px/1.45 var(--mono)}
.copy-help{margin:8px 0 0;color:var(--signal-ink);font-size:14px}
.copy{flex:none;min-width:76px;height:44px;padding:0 12px;border:0;border-radius:10px;background:var(--ink);color:#fbf9f5;font:620 13.5px/1 var(--sans);cursor:pointer;transition:background .15s,transform .12s}
.url .copy{min-width:92px}
.copy:hover{background:#33312d}
.copy:active{transform:scale(.96)}
.copy.copied{background:#166f45!important;color:#fff!important}
.tabs{display:grid;grid-template-columns:1fr 1.18fr 1fr .8fr;gap:4px;margin-top:18px;padding:4px;border-radius:15px;background:#ebe8e1}
.tab{padding:0 4px;height:44px;border:0;border-radius:11px;background:transparent;color:#58544d;font:630 15px/1 var(--sans);cursor:pointer;transition:background .15s,color .15s}
.tab:hover{color:var(--ink)}
.tab[aria-selected="true"]{background:var(--card);color:var(--ink);box-shadow:0 0 0 1px #27211a0c,0 2px 5px #211b1212}
#panel-agents details{border-top:1px solid var(--line-2)}
#panel-agents details p{font-size:15px;color:#494640;margin:0 0 14px}
#panel-agents summary{padding-block:13px}
#panel-agents p a{text-underline-offset:3px}
#panel-agents .step-tx{margin:14px 0}
#panel-agents .btn{margin-bottom:16px}
.steps{margin:12px 0 0;padding:0 16px;list-style:none;border:1px solid var(--line-2);border-radius:17px;background:var(--card)}
.step{display:flex;align-items:flex-start;gap:12px;padding:15px 0}
.step+.step{border-top:1px solid var(--line)}
.step-n{flex:none;width:26px;height:26px;border-radius:50%;display:grid;place-items:center;background:var(--tray);font:650 13px/1 var(--mono)}
.step:first-child .step-n{margin-top:9px}
.step-tx{flex:1;min-width:0;display:flex;flex-direction:column;gap:5px}
.step-tx b{font-size:16px;font-weight:650;letter-spacing:-.025em}
.step-tx span{font-size:14px;line-height:1.46;color:#57534d}
.step .btn{min-height:44px;height:auto;padding:10px;gap:6px;font-size:15px;border-radius:11px;margin-bottom:4px;white-space:normal;text-align:center;line-height:1.25}
.step .btn svg{width:19px;height:19px}
.setup-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:6px}
.setup-actions button{flex:1 0 auto;min-height:44px;padding:0 12px;background:var(--paper);border:1px solid var(--line-2);border-radius:11px;cursor:pointer;font:600 14px/1.2 var(--sans);color:var(--ink)}
.setup-actions button:hover{background:var(--tray)}
.setup-actions button.copied{color:#166f45}
.setup-help{font-size:14px;color:#494640;margin:8px 0}
.setup-help summary{padding:12px 0;min-height:44px;cursor:pointer;font-weight:600}
.setup-help p{margin:0 0 10px}
.manual-value{font:500 14px/1.4 var(--mono);overflow-wrap:anywhere;user-select:all;-webkit-user-select:all}
.sub{margin:24px 0 11px;font:650 11.5px/1.4 var(--mono);letter-spacing:.09em;text-transform:uppercase;color:var(--mute)}
.apps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.app{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:5px;padding:12px 2px;border-radius:14px;background:var(--card);text-decoration:none;font-size:14px;font-weight:620;letter-spacing:-.02em;box-shadow:0 0 0 1px var(--line-2);transition:transform .15s var(--ease),box-shadow .15s}
.app:hover{transform:translateY(-2px);box-shadow:0 0 0 1px var(--line-2),0 12px 22px -16px rgba(22,21,19,.4)}
.app-ic{width:36px;height:36px;border-radius:11px;display:grid;place-items:center;background:linear-gradient(180deg,#23221f,#131312);color:#f3efe7;font:700 12.5px/1 var(--mono);box-shadow:inset 0 1px 0 rgba(255,255,255,.1)}
.app small{font:500 12px/1.2 var(--sans);color:var(--mute)}
.cli{padding-inline:14px;border-radius:16px;background:var(--gadget);color:#efece6}
.cli-row{display:flex;align-items:center;gap:12px;padding:14px 0}
.cli-row:focus-within .cli-name{color:#ff956a}
.app:focus,.cli-row .copy:focus{outline:2px solid var(--signal);outline-offset:2px}
.cli-row+.cli-row{border-top:1px solid #ffffff24}
.cli-tx{flex:1;min-width:0}
.cli-name{display:block;margin-bottom:6px;font:600 11px/1.25 var(--mono);letter-spacing:.08em;text-transform:uppercase;color:#c3bdb2}
.cli-row code{display:block;overflow-wrap:anywhere;white-space:pre-wrap;-webkit-user-select:all;user-select:all;font:500 12.5px/1.45 var(--mono)}
.cli-row .copy{background:#2c2b27;color:#efece6;box-shadow:inset 0 1px 0 rgba(255,255,255,.08)}
.cli-row .copy:hover{background:#3a3833}
.sheet-fine{margin:8px 0 0;text-align:center;font-size:13.5px;color:var(--mute)}
.sheet-fine a{display:inline-flex;align-items:center;min-height:44px;color:var(--ink);text-underline-offset:3px}

/* Drag veil + toast */
.drop-veil{position:fixed;inset:12px;z-index:90;display:none;place-items:center;border-radius:30px;border:2px dashed var(--signal);background:rgba(250,248,244,.9);-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px);pointer-events:none;text-align:center}
html.is-dragging .drop-veil{display:grid}
.drop-veil .tile{margin:0 auto 16px;width:64px;height:64px;border-radius:19px}
.drop-veil .tile svg{width:32px;height:32px}
.drop-veil b{display:block;font-size:24px;letter-spacing:-.03em}
.drop-veil span{display:block;margin-top:6px;color:var(--mute);font-size:15px}
.toast{position:fixed;left:50%;bottom:calc(22px + env(safe-area-inset-bottom));z-index:120;padding:12px 16px;border-radius:13px;background:var(--ink);color:#fbf9f5;font-size:14.5px;font-weight:550;box-shadow:0 14px 30px -14px rgba(0,0,0,.5);opacity:0;transform:translate(-50%,16px);transition:opacity .2s,transform .25s var(--ease);pointer-events:none;max-width:calc(100vw - 32px)}
.toast.show{opacity:1;transform:translate(-50%,0)}

@media(min-width:640px){
  .modal{align-items:center;padding:24px}
  .sheet{padding:0 26px 26px;border-radius:26px;opacity:0;transform:translateY(14px) scale(.98);transition:transform .26s var(--ease),opacity .2s;box-shadow:0 40px 80px -30px rgba(0,0,0,.45)}
}
@media(max-width:930px){
  .grid-live{grid-template-columns:repeat(3,minmax(0,1fr))}
  .grid-live{gap:12px}
  .pill-btn{font-size:15px;padding-inline:13px}
  .grid-soon{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media(max-width:650px){
  .grid-live{grid-template-columns:repeat(2,minmax(0,1fr))}
  .search{height:48px;padding-left:13px}
  .search kbd{display:none}
}
@media(max-width:620px){
  .wrap{width:calc(100% - 36px)}
  .search{width:100%;max-width:none;gap:10px;border-radius:13px}
  .search input{font-size:16px}
  .pills{width:100%;justify-content:space-between;gap:0}
  .pill-btn{padding:0 min(2vw,12px);font-size:clamp(13px,3.65vw,15px)}
  .grid-live{gap:11px}
  .live{padding:13px 14px 17px;border-radius:17px}
  .live h2{font-size:clamp(16px,4.9vw,22px)}
  .live p{font-size:14px;margin:4px 0 0}
  .live img{width:80px;height:58px;margin:0 0 8px -6px}
  .grid-soon{grid-template-columns:1fr;gap:0}
  dialog{padding:22px}
  .sheet{padding-inline:14px}
}
@media(max-width:430px){
  .tab{font-size:clamp(13px,3.5vw,15px);padding:0}
  .url{display:grid;grid-template-columns:auto minmax(0,1fr);padding:12px;gap:10px}
  .url code{font-size:clamp(12px,3.6vw,13px)}
  .url .copy{grid-column:1/-1}
  .steps{padding-inline:11px}
  .step{gap:8px;padding:12px 0}
  .step .btn{font-size:14px;padding-inline:6px}
  .sheet{scroll-padding-top:112px}
}
@media(max-height:500px){
  .sheet-head{position:static;padding-block:12px}
  .sheet{scroll-padding-top:8px}
}
@media(max-width:365px){
  .wrap{width:calc(100% - 26px)}
  .pill-btn{padding-inline:1.45vw}
  .sheet-head h2{font-size:20px}
  .app{font-size:13px}
}
.modal{inset:env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left)}
.modal .sheet{max-height:min(92dvh,100%)}
@media(hover:none){.search kbd{display:none}}
@media(prefers-reduced-motion:reduce){
  html{scroll-behavior:auto}
  *,*::before,*::after{transition:none!important}
}
`;

// ---------- Page ----------

// Only the origin varies. Keep one page per warm Worker, bounded across hosts.
let cachedPage;
export function renderLandingPage(origin) {
  const site = cleanOrigin(origin);
  if (cachedPage?.site !== site) cachedPage = { site, html: landingHtml(site) };
  return cachedPage.html;
}

function landingHtml(site) {
  const mcpUrl = HOSTED_MCP_URL;
  const links = deepLinks(mcpUrl);
  const live = TOOLS_CATALOG.filter((t) => t.status === "live");
  const soon = TOOLS_CATALOG.filter((t) => t.status !== "live");

  const title = "ToolDrawer | Free tools for Claude, ChatGPT and coding agents";
  const description =
    "Make voiceovers, clean up recordings and remove photo backgrounds in your browser or a connected chat. ToolDrawer runs on your device without another subscription.";

  const pills = [
    `<button type="button" class="pill-btn" data-filter="all" aria-pressed="true">All tools</button>`,
    ...CATEGORIES.map(
      (c) =>
        `<button type="button" class="pill-btn" data-filter="${esc(c.toLowerCase())}" aria-pressed="false">${esc(c)}</button>`
    ),
  ].join("");

  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebSite", "@id": `${site}/#website`, name: BRAND.name, url: `${site}/`, description },
      {
        "@type": "ItemList",
        name: "Available ToolDrawer tools",
        itemListElement: live.map((tool, index) => ({
          "@type": "ListItem", position: index + 1, url: site + tool.path, name: tool.name,
        })),
      },
    ],
  };

  const cliRows = CLI_COMMANDS.map(
    (c) => `<div class="cli-row">
        <div class="cli-tx"><span class="cli-name">${esc(c.name)}</span><code data-cli-text="${esc(c.id)}">${esc(c.cmd)}</code></div>
        <button type="button" class="copy" data-copy="${esc(c.id)}" aria-label="Copy the ${esc(c.name)} command"><span data-label>Copy</span></button>
      </div>`
  ).join("\n      ");

  const hostPanel = (key, name, settingsUrl, limits, where) => `<div data-panel="${key}" id="panel-${key}" role="tabpanel" aria-label="${esc(name)} setup"${key === "claude" ? "" : " hidden"}>
      <ol class="steps">
        <li class="step">
          <span class="step-n">1</span>
          <div class="step-tx">
            <a class="btn btn-signal" href="${esc(settingsUrl)}" target="_blank" rel="noopener noreferrer"${key === "chatgpt" ? " data-copy-on-open" : ""}>${key === "claude" ? "Connect Claude" : "Copy URL &amp; Open ChatGPT"} ${OUT}</a>
            <span>${esc(limits)}</span>
          </div>
        </li>
        <li class="step">
          <span class="step-n">2</span>
          <div class="step-tx"><b>${key === "claude" ? "Confirm in Claude" : "Paste it in ChatGPT"}</b><span>${esc(where)}</span></div>
        </li>
        <li class="step library-step">
          <span class="step-n">3</span>
          <div class="step-tx">
            <b>Open the drawer</b>
            <span>${key === "chatgpt" ? "In a new chat, type @ and select ToolDrawer. " : ""}Ask “Open ToolDrawer and show me the tool library.” Look for a search box and tool cards.</span>
            <div class="setup-actions">
              <button type="button" data-snippet="${esc(LIBRARY_PROMPT)}" aria-live="polite">Copy prompt</button>
              <button type="button" data-snippet="${esc(INVITES[key])}" aria-live="polite">${key === "claude" ? "Copy Claude invite" : "Copy setup link"}</button>
            </div>
            <div class="copy-help" data-manual hidden>Copy this text by hand.<div class="manual-value" tabindex="0"></div></div>
          </div>
        </li>
      </ol>
      <details class="setup-help">
        <summary>Only got a text reply?</summary>
        <p>${key === "chatgpt" ? "Open the plugin’s settings on the web. Check that the server is connected, refresh the tool list and look for open_tool. If you can’t add a server, check with your workspace admin." : "In Claude, check that ToolDrawer is enabled for this chat. Start a new chat and try the prompt again."}</p>
        <p>If your chat can’t show the drawer, <a href="/#drawer" data-web-drawer>browse the tools here</a>.</p>
      </details>
    </div>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<link rel="preload" as="font" href="/fonts/inter.woff2" type="font/woff2" crossorigin fetchpriority="high">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(site)}/">
${iconLinks}
<meta name="theme-color" content="#5421e2">
<meta name="color-scheme" content="light">
<meta property="og:title" content="${esc(`${BRAND.name}: ${BRAND.slogan}`)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(site)}/">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(BRAND.name)}">
<meta property="og:image" content="${esc(site)}${shareImage}">
<meta name="twitter:card" content="summary_large_image">
<link rel="alternate" type="application/json" href="/tools.json" title="ToolDrawer tools and MCP schemas">
<link rel="alternate" type="text/plain" href="/llms.txt" title="ToolDrawer for agents">
<meta name="twitter:title" content="${esc(`${BRAND.name}: ${BRAND.slogan}`)}">
<meta name="twitter:description" content="${esc(description)}">
<script type="application/ld+json">${safeJson(jsonLd)}</script>
<style>${CSS}</style>
<noscript><style>.mast .tour,.browse .search,.pills,.foot [data-how],.foot button{display:none}.action-track{position:static}</style></noscript>
<script>
// Keep the catalog usable with no script, a failed bundle or blocked storage.
try {
  const root = document.documentElement;
  const url = new URL(location.href);
  const replay = url.searchParams.get("tour") === "1";
  if (replay) {
    url.searchParams.delete("tour");
    history.replaceState(null, "", url);
  }
  if (!location.hash && (replay || !localStorage.getItem("td-intro-seen")) &&
      performance.getEntriesByType("navigation")[0]?.type !== "back_forward") {
    root.dataset.arrival = matchMedia("(prefers-reduced-motion: reduce)").matches ? "tour" : "splash";
    window.tdIntroTimeout = setTimeout(() => {
      delete root.dataset.arrival;
    }, 8500);
  }
} catch {}
</script>
<link rel="stylesheet" href="/home.css?v=${HOME_VERSION}">
</head>
<body id="top">

${navigation}
<main>
  ${hero}
  ${STORY_HTML}
  ${welcome}
  <div class="wrap action-track"><a class="btn" href="/docs" data-open-add aria-haspopup="dialog">Add to your AI</a></div>
  <div class="wrap">
  <section id="drawer" aria-label="Tool drawer">
    <h2>${live.length} free tools</h2>
    <div class="browse">
      <div class="search" role="search">
        <label class="search-hit" for="toolSearch"><span class="sr">Search tools</span></label>${MAG}
        <input id="toolSearch" type="search" placeholder="Search tools" autocomplete="off" spellcheck="false" enterkeyhint="search" aria-controls="drawer">
        <kbd data-kbd aria-hidden="true">&#8984;K</kbd>
        <button type="button" id="clearSearch" class="clear" aria-label="Clear search" hidden>${CLOSE}</button>
      </div>
      <div class="pills" role="group" aria-label="Filter by category">${pills}</div>
    </div>
    <p class="sr" id="drawerStatus" role="status"></p>
    <p id="suggestionLabel" hidden>Suggested tools</p>
    <div class="grid-live" id="liveGroup">${live.map(liveCard).join("")}</div>
    <details id="soonGroup"${soon.length ? "" : " hidden"}>
      <summary>In the works <span id="soonCount">${soon.length}</span></summary>
      <div class="grid-soon">${soon.map(soonCard).join("")}</div>
    </details>
    <div class="empty" id="drawerEmpty" hidden>
      <b>No tools found for <span id="emptyQuery">that</span>.</b>
      <button type="button" id="resetSearch" class="btn btn-ink">Show all tools</button>
    </div>
  </section>
  <section id="faq" aria-labelledby="faqTitle">
    <h2 id="faqTitle">Q&amp;A</h2>
    <div>
      <details>
        <summary>How do I add ToolDrawer to my AI app?</summary>
        <p>Choose <strong>Add to your AI</strong>. Select your app and follow the instructions. Then ask, “Use ToolDrawer to read my draft aloud.”</p>
      </details>
      <details>
        <summary>Do I need to connect each time?</summary>
        <p>No. Once you’ve added ToolDrawer, just ask for what you need in your usual chat app.</p>
      </details>
      <details>
        <summary>Can I use the tools without a chat app?</summary>
        <p>Yes. Pick a tool above to use it here. For example, open <a href="/voice">Voice</a>, paste your text, choose a voice, and save the audio.</p>
      </details>
      <details>
        <summary>Where do my files go?</summary>
        <p>Files you open inside a tool stay on your device. ${esc(PRIVACY_TIP)} Some features need an internet connection. For example, Transcribe sends the video ID to ToolDrawer to find YouTube captions. <a href="/privacy">Read the privacy policy</a>.</p>
      </details>
      <details>
        <summary>Is ToolDrawer free?</summary>
        <p>Yes. You can use these tools without a ToolDrawer account. Your chat app may require a paid plan to add tools.</p>
      </details>
    </div>
  </section>
  <section class="pro-preview" aria-label="ToolDrawer Pro">${wordmarkSvg}<b>Pro</b><span>Coming soon</span></section>
  </div>
</main>
<footer class="foot">
  <div class="wrap">
    <nav aria-label="Footer">
      <a class="brand" href="#top" aria-label="ToolDrawer">${wordmarkSvg}</a>
      <div><b>Product</b><a href="#drawer">All tools</a><a href="/?tour=1">Replay tour</a><a href="/pro">Pro</a><button type="button" data-open-add aria-haspopup="dialog">Add to your AI</button></div>
      <div><b>Help</b><a href="#faq">Q&amp;A</a><a href="#how" data-how>How it works</a><a href="/docs">Docs</a><a href="/support">Support</a></div>
      <div><b>ToolDrawer</b><a href="mailto:hello@tooldrawer.app">Contact</a><a href="mailto:hello@tooldrawer.app?subject=Tool%20idea">Suggest a tool</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a></div>
    </nav>
    <div class="foot-end"><span>© ${new Date().getUTCFullYear()} ToolDrawer</span><a href="#top">Back to top ↑</a></div>
  </div>
</footer>

<dialog id="how" aria-labelledby="howTitle">
  <form method="dialog"><button class="x" aria-label="Close">${CLOSE}</button></form>
  ${iconSvg}
  <h2 id="howTitle">How it works</h2>
  <h3>Add ToolDrawer once</h3>
  <p>Choose your app and follow its setup steps. ToolDrawer uses MCP to connect your AI to these tools. You don’t need a ToolDrawer account.</p>
  <h3>Ask for what you need</h3>
  <p>Try “Open ToolDrawer Voice to read this ad aloud.” Choose a voice, press Play and save the audio. If your app can’t show the tool in chat, open it in your browser.</p>
  <h3>Your device does the work</h3>
  <p>Some tools download an AI model the first time you use them. Files you open in a tool stay on your device. ${esc(PRIVACY_TIP)} <a href="/privacy">Read our privacy policy</a>.</p>
  <details><summary>What are MCP and MCP apps?</summary><p>MCP lets your assistant find and open tools. An MCP app gives you controls in the conversation, like a voice picker and a Play button.</p></details>
  <details><summary>Who reads my script?</summary><p>Voice uses Kokoro, an open-weight speech model, on your device. Your chat service still sees what you type in chat. To keep a draft private, paste it directly into Voice.</p></details>
  <details><summary>Do I download a model every time?</summary><p>Usually only once. The smaller Voice model is about 92 MB. Your browser may need to download it again if you clear its cache or switch devices.</p></details>
  <details><summary>What does it cost?</summary><p>ToolDrawer is free. Your chat app’s own plan limits still apply.</p></details>
  <button class="btn btn-ink" data-open-add>${PLUS}Add ToolDrawer</button>
</dialog>

<div class="modal" id="addModal" hidden>
  <div class="scrim" data-close></div>
  <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="addTitle">
    <div class="sheet-head">
      <div>
        <h2 id="addTitle">Add ToolDrawer via MCP</h2>
        <p>Choose your app. No ToolDrawer account needed.</p>
      </div>
      <button type="button" class="x" data-close aria-label="Close">${CLOSE}</button>
    </div>

    ${shortcuts}
    <button class="choose-again" type="button">← All apps</button>
    <div class="tabs" role="tablist" aria-label="Choose an app">
      <button type="button" class="tab" role="tab" data-host="claude" aria-controls="panel-claude" aria-selected="true">Claude</button>
      <button type="button" class="tab" role="tab" data-host="chatgpt" aria-controls="panel-chatgpt" aria-selected="false" tabindex="-1">ChatGPT</button>
      <button type="button" class="tab" role="tab" data-host="agents" aria-controls="panel-agents" aria-selected="false" tabindex="-1">Agents</button>
      <button type="button" class="tab" role="tab" data-host="code" aria-controls="panel-code" aria-selected="false" tabindex="-1">Code</button>
    </div>
    <div class="url">
      <span class="led" aria-hidden="true"></span>
      <code tabindex="0" data-mcp-text>${esc(HOSTED_MCP_URL)}</code>
      <button type="button" class="copy" data-copy="mcp" aria-live="polite"><span data-label>Copy URL</span></button>
    </div>
    <p class="copy-help" id="copyHelp" role="alert" hidden>Copy failed. Select the URL above and copy it manually.</p>

    ${hostPanel("claude", "Claude", CLAUDE_CONNECTORS_URL,
      "Claude Free allows one custom connector. Team and Enterprise need an owner to add it.",
      SETUP.claude.steps)}
    ${hostPanel("chatgpt", "ChatGPT", CHATGPT_PLUGINS_URL,
      "This copies the server address and opens Plugins in your browser.",
      SETUP.chatgpt.steps)}

    <div data-panel="agents" id="panel-agents" role="tabpanel" aria-label="Personal agents" hidden>
      <p class="step-tx"><span>These setup steps are experimental. We haven’t tested them in these apps yet.</span></p>
      <details data-app="Grok Bot" name="agent" open>
        <summary>Grok Bot</summary>
        <p>In the desktop app, open Connect apps → Add a custom connector. Name it ToolDrawer, pick Remote HTTPS and paste the URL above. Choose Add plugin.</p>
        <p>Or ask your bot to add the MCP server using that URL. <a href="https://docs.grok.com/grok-bot/computer-and-apps" target="_blank" rel="noopener noreferrer">Grok Bot guide</a></p>
      </details>
      <details data-app="Meta Muse" name="agent">
        <summary>Meta Muse</summary>
        <p>Ask Muse to create a custom connector for ToolDrawer. Give it the MCP URL above. If Muse asks for credentials, stop. ToolDrawer has no sign-in.</p>
        <p>We haven’t confirmed that Muse accepts this kind of connection. <a href="https://www.meta.com/en-gb/help/superintelligence/1687253048996149/" target="_blank" rel="noopener noreferrer">Muse guide</a></p>
      </details>
      <details data-app="ChatGPT Dots" name="agent">
        <summary>ChatGPT Dots</summary>
        <p>Dots can use <a href="https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs" target="_blank" rel="noopener noreferrer">your existing ChatGPT connections</a>. If you already added ToolDrawer there, ask your dot to open Voice.</p>
        <button type="button" class="btn btn-ink" data-switch-chatgpt>Show ChatGPT setup</button>
      </details>
      <button class="btn btn-ink" data-all-code>More coding apps</button>
      <p class="step-tx"><span>Try “Open ToolDrawer Voice.” If no player appears, ask for the browser link or <a href="/voice">open Voice here</a>.</span></p>
    </div>
    <div data-panel="code" id="panel-code" role="tabpanel" aria-label="Coding tools" hidden>
      <p class="sub">Desktop apps</p>
      <div class="apps">
        <a class="app" data-deeplink="cursor" href="${esc(links.cursor)}"><span class="app-ic">Cu</span>Cursor<small>Install</small></a>
        <a class="app" data-deeplink="vscode" href="${esc(links.vscode)}"><span class="app-ic">VS</span>VS Code<small>Install</small></a>
        <a class="app" data-deeplink="lmstudio" href="${esc(links.lmstudio)}"><span class="app-ic">LM</span>LM Studio<small>Install</small></a>
      </div>

      <p class="sub">Command line &middot; copy and paste</p>
      <p class="codex-tip">Run this command in Terminal, then open a new Codex session.</p>
      <div class="cli">
        ${cliRows}
      </div>
      <p class="step-tx"><span>Ask your agent to open ToolDrawer Voice. If it can’t show the tool, follow its link to your browser.</span></p>
    </div>
    <div class="first-prompt">
      <h3>Try it in your chat</h3>
      <p>Open a new chat and select @ToolDrawer.</p>
      <blockquote tabindex="-1">Open ToolDrawer Voice and read “Fresh lemonade, ice cold, just a little fizzy.”</blockquote>
      <button type="button" class="btn btn-ink" data-copy-prompt aria-live="polite">Copy prompt</button>
      <p class="copy-help" role="status" hidden>Select the prompt above and copy it.</p>
    </div>
    <p class="step-tx"><span>${esc(PRIVACY_TIP)}</span></p>
    <p class="sheet-fine"><a href="/docs">Read the docs</a>.</p>
  </div>
</div>

<div class="drop-veil" aria-hidden="true">
  <div><span class="tile">${TOOL_ICONS.transcribe}</span><b>Let go to open Transcribe</b><span>Your file stays on this device.</span></div>
</div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>

<script src="/home.js?v=${HOME_VERSION}"></script>
</body>
</html>`;
}
