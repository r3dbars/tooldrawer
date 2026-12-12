// ToolDrawer landing page for GET /.
// Warm studio paper on the outside, matte black gadgets on the inside.
// Writing rule: plain words, short sentences, and no em dashes anywhere.

import { BRAND, TOOLS_CATALOG } from "./catalog.js";

const FALLBACK_ORIGIN = "https://tooldrawer.app";
const MCP_NAME = "tooldrawer";
import { HOSTED_MCP_URL, CLAUDE_CONNECTORS_URL, CHATGPT_PLUGINS_URL } from "../connectors.js";

const CLI_COMMANDS = [
  { id: "claude-code", name: "Claude Code", template: "claude mcp add --transport http --scope user {name} {url}" },
  { id: "codex", name: "Codex CLI", template: "codex mcp add {name} --url {url}" },
  { id: "gemini", name: "Gemini CLI", template: "gemini mcp add --transport http {name} {url}" },
];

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

function cliText(template, mcpUrl) {
  return template.split("{name}").join(MCP_NAME).split("{url}").join(mcpUrl);
}

// ---------- Icons ----------

const ACCENT = "#f2542d";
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

function liveCard(t) {
  const art = t.art ? `<img src="/art/${esc(t.art)}.webp" alt="" width="640" height="427" loading="lazy">` : "";
  return `<a class="tool live" href="${esc(t.path)}" data-tool-card data-tool="${esc(t.id)}" data-status="live" data-cat="${esc(t.category.toLowerCase())}" data-search="${esc(searchText(t))}" aria-label="Open ${esc(t.fullName)}">
  <h2>${esc(t.name)}</h2>
  <p>${esc(t.tagline)}</p>
  <span class="open">${OUT}</span>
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
  --paper:#f9f8f5;--card:#ffffff;--ink:#141413;--ink-2:#2b2925;--mute:#6b675f;--faint:#99948a;
  --line:#ebe6dc;--line-2:#d6d3cd;--tray:#f3eee5;--signal:#f2542d;--signal-ink:#c4401d;--led:#1c8552;--gadget:#151513;
  --sans:Inter,-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Inter,Roboto,"Helvetica Neue",Arial,sans-serif;
  --serif:"Iowan Old Style","Charter","Palatino Linotype",Palatino,Georgia,serif;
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
.btn-ink{background:linear-gradient(#272623,#141413);color:#fbf9f5;box-shadow:inset 0 0 0 1px #141413,inset 0 2px 0 #ffffff24,0 2px 3px #2a211118,0 6px 12px -6px #2a211135}
.btn-signal{background:var(--signal);color:var(--ink);box-shadow:inset 0 1px 0 #ffffff40,inset 0 -2px 0 #76220f38,0 2px 4px #67251012}
@media(hover:hover){
  .btn-ink:hover,.btn-signal:hover{filter:brightness(1.12);transform:translateY(-1px)}
}
.btn:active{transform:translateY(1px) scale(.985)}
.btn-sm{height:38px;padding:0 14px;font-size:14px;border-radius:11px}
.btn-sm svg{width:15px;height:15px}
/* Cabinet and catalog */
@font-face{font-family:Inter;src:url(/fonts/inter.woff2) format("woff2");font-weight:100 900;font-display:swap}
.wrap{width:min(90%,1140px);margin-inline:auto}
.top-in{display:flex;align-items:center;justify-content:space-between;height:80px;border-bottom:1px solid var(--line-2)}
.brand{display:inline-flex;min-height:44px;align-items:center;gap:10px;text-decoration:none;font-weight:810;font-size:26px;letter-spacing:-.064em}
.brand svg{width:35px;height:35px;transition:transform .25s var(--ease)}
@media(hover:hover){.brand:hover svg{transform:rotate(-5deg)}}
.nav,.foot nav{display:flex;align-items:center;gap:32px}
.lnk,.foot nav a,.local{font-weight:500;text-decoration:none;letter-spacing:-.025em}
.lnk:hover,.foot nav a:hover,.local:hover{color:var(--signal-ink)}
.nav .lnk,.local,.foot nav a{display:inline-flex;align-items:center;min-height:44px;border-radius:5px;transition:color .16s}
.nav .btn{height:44px;font-size:15px;padding:0 17px;gap:7px;font-weight:600}
.nav .btn svg{color:#ff8057;width:18px;height:18px}
.hero{display:grid;grid-template-columns:48% 52%;grid-auto-flow:column;grid-template-rows:auto auto auto;align-content:center;position:relative;padding:clamp(42px,4.5vw,58px) 0}
h1{margin:0 0 20px -.045em;font-size:clamp(52px,7.12vw,91px);letter-spacing:-.059em;word-spacing:.015em;font-weight:790;line-height:.98}
h1 em{display:block;font:italic 700 1.13em/.98 "Times New Roman",Times,serif;letter-spacing:-.04em;color:#ef490e}
.lead{font-size:clamp(17px,1.65vw,21px);line-height:1.38;color:#555451;letter-spacing:-.024em;max-width:23em;margin:0 0 25px}
.cabinet{position:absolute;right:-4%;top:50%;transform:translateY(-49%);width:58.5%;height:auto;pointer-events:none;user-select:none}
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
#drawer{scroll-margin-top:84px;border-top:1px solid var(--line-2)}
.toolbar,.pills,.local{display:flex;align-items:center}
.toolbar{justify-content:space-between;padding:16px 0 18px}
.pills{gap:4px}
.pill-btn{appearance:none;min-width:44px;min-height:44px;border:0;background:none;color:#504f4d;font:550 16px var(--sans);letter-spacing:-.025em;cursor:pointer;padding:0 17px;border-radius:100px;white-space:nowrap;transition:background .18s,color .18s,transform .15s var(--ease)}
@media(hover:hover){.pill-btn:hover{background:#ebe9e3}}
.pill-btn[aria-pressed=true]{background:var(--ink);color:#fff;box-shadow:inset 0 1px 0 #ffffff20,0 2px 3px #291b0a12}
.pill-btn:active{transform:scale(.96)}
.local{gap:7px;font-size:15px;color:#484743}
.local svg{width:20px;stroke-width:1.7;color:var(--ink)}
.grid-live,.grid-soon{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px}
.live{position:relative;isolation:isolate;display:flex;flex-direction:column;align-items:start;text-decoration:none;background:linear-gradient(115deg,#fff 15%,#fdfbf7);overflow:hidden;border:1px solid #d7d3ca;border-radius:20px;padding:clamp(20px,2vw,26px);min-height:clamp(180px,15vw,195px);box-shadow:inset 0 0 0 1px #ffffffb3,0 1px 2px #37280508,0 6px 14px -9px #37280512;transition:border-color .2s,transform .2s var(--ease),box-shadow .2s}
.live h2{font-size:clamp(26px,2.85vw,37px);font-weight:750;letter-spacing:-.055em;line-height:1.12;margin:0}
.live p{font-size:clamp(15px,1.35vw,17px);line-height:1.38;letter-spacing:-.022em;color:#55534f;margin:7px 0 18px;width:59%;text-wrap:pretty}
.live img{object-fit:contain;position:absolute;z-index:-1;width:46%;height:93%;right:1%;top:50%;transform:translateY(-49%);transition:transform .45s var(--ease)}
.live:not([data-tool=voice],[data-tool=transcribe]) img{height:80%;width:38%;right:3%}
.open{width:36px;height:36px;border:1px solid #cac6bd;background:#fff;border-radius:50%;display:grid;place-items:center;margin-top:auto;box-shadow:0 1px 2px #3728050c;transition:background .18s,color .18s,border-color .18s}
.open svg{width:26px;stroke-width:1.8;transition:transform .24s var(--ease)}
@media(hover:hover){
  .live:hover{transform:translateY(-2px);border-color:#bfb8ae;box-shadow:0 2px 4px #41270c08,0 12px 22px -12px #41270c2b}
  .live:hover img{transform:translateY(-51%) scale(1.035)}
  .live:hover .open{color:white;background:var(--ink);border-color:var(--ink)}
  .live:hover .open svg{transform:translate(1px,-1px)}
}
.live:is(:focus-visible,:active) .open{background:var(--signal);border-color:var(--signal);color:var(--ink)}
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
.foot{display:flex;align-items:center;gap:20px;border-top:1px solid var(--line-2);padding:22px 0 32px;font-size:13px;color:#595854}
.foot .brand{font-size:17px;gap:7px;color:var(--ink)}
.foot .brand svg{width:23px;height:23px}
.foot span{border-left:1px solid var(--line-2);padding-left:20px}
.foot nav{margin-left:auto;gap:20px}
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
.tabs{display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-top:18px;padding:4px;border-radius:15px;background:#ebe8e1}
.tab{height:44px;border:0;border-radius:11px;background:transparent;color:#58544d;font:630 15px/1 var(--sans);cursor:pointer;transition:background .15s,color .15s}
.tab:hover{color:var(--ink)}
.tab[aria-selected="true"]{background:var(--card);color:var(--ink);box-shadow:0 0 0 1px #27211a0c,0 2px 5px #211b1212}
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
.sub{margin:24px 0 11px;font:650 11.5px/1.4 var(--mono);letter-spacing:.09em;text-transform:uppercase;color:var(--mute)}
.apps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.app{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:5px;padding:12px 2px;border-radius:14px;background:var(--card);text-decoration:none;font-size:14px;font-weight:620;letter-spacing:-.02em;box-shadow:0 0 0 1px var(--line-2);transition:transform .15s var(--ease),box-shadow .15s}
.app:hover{transform:translateY(-2px);box-shadow:0 0 0 1px var(--line-2),0 12px 22px -16px rgba(22,21,19,.4)}
.app-ic{width:36px;height:36px;border-radius:11px;display:grid;place-items:center;background:linear-gradient(180deg,#23221f,#131312);color:#f3efe7;font:700 12.5px/1 var(--mono);box-shadow:inset 0 1px 0 rgba(255,255,255,.1)}
.app small{font:500 12px/1.2 var(--sans);color:var(--mute)}
.cli{padding-inline:14px;border-radius:16px;background:var(--gadget);color:#efece6}
.cli-row{display:flex;align-items:center;gap:12px;padding:14px 0}
.cli-row+.cli-row{border-top:1px solid #ffffff24}
.cli-tx{flex:1;min-width:0}
.cli-name{display:block;margin-bottom:6px;font:600 11px/1.25 var(--mono);letter-spacing:.08em;text-transform:uppercase;color:#c3bdb2}
.cli-row code{display:block;overflow-wrap:anywhere;white-space:pre-wrap;-webkit-user-select:all;user-select:all;font:500 12.5px/1.45 var(--mono)}
.cli-row .copy{background:#2c2b27;color:#efece6;box-shadow:inset 0 1px 0 rgba(255,255,255,.08)}
.cli-row .copy:hover{background:#3a3833}
.sheet details{margin-top:20px;border-block:1px solid var(--line);padding-inline:2px}
.sheet details[open]{padding-bottom:18px}
.sheet details .sub:first-of-type{margin-top:4px}
.sheet summary{font-size:15px}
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
  .live p{width:55%;text-wrap:balance}
  .grid-live{gap:12px}
  .foot span{display:none}
  .pill-btn{font-size:15px;padding-inline:13px}
  .grid-soon{grid-template-columns:repeat(2,minmax(0,1fr))}
  .nav{gap:20px}
}
@media(max-width:760px){
  .top-in{height:68px}
  .brand{font-size:22px;gap:7px}
  .brand svg{width:29px;height:29px}
  .local{display:none}
  .grid-live{grid-template-columns:1fr}
  .live{min-height:156px}
  .live img{width:43%;max-width:212px;right:2%}
  .hero{padding:35px 0;grid-template-columns:51% 49%}
  .cabinet{right:-4%;width:56%}
  h1{font-size:6.95vw;margin-bottom:14px}
  .lead{font-size:16px;margin-bottom:18px}
  .search{height:48px;padding-left:13px}
  .search kbd{display:none}
}
@media(max-width:620px){
  .wrap{width:calc(100% - 36px)}
  .nav .lnk{display:none}
  .nav .btn{height:44px;font-size:14px;padding:0 13px}
  .hero{display:flex;flex-direction:column;align-items:center;text-align:center;padding:22px 0 10px}
  h1{font-size:clamp(43px,13vw,68px);margin:0}
  .lead{margin:14px 0 0;max-width:22em;text-wrap:balance;font-size:16px}
  .cabinet{position:static;transform:none;width:min(70%,268px);margin:8px 0 4px}
  .search{width:100%;max-width:none;gap:10px;border-radius:13px}
  .search input{font-size:16px}
  #drawer{border-top:none}
  .toolbar{padding:0 0 12px}
  .pills{width:100%;justify-content:space-between;gap:0}
  .pill-btn{padding:0 min(2vw,12px);font-size:clamp(13px,3.65vw,15px)}
  .grid-live{gap:11px}
  .live{padding:15px 17px;min-height:142px;border-radius:17px}
  .live h2{font-size:clamp(23px,7vw,29px)}
  .live p{font-size:15px;margin:5px 0 10px;text-wrap:balance}
  .open{width:33px;height:33px}
  .open svg{width:22px}
  .live img{width:45%;right:1%;max-width:206px}
  .foot{flex-direction:column;gap:13px}
  .foot nav{margin:0;gap:16px;flex-wrap:wrap;justify-content:center}
  .grid-soon{grid-template-columns:1fr;gap:0}
  dialog{padding:22px}
  .sheet{padding-inline:14px}
}
@media(max-width:430px){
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
@media(max-width:360px){
  .wrap{width:calc(100% - 26px)}
  .brand{font-size:19px}
  .pill-btn{padding-inline:1.45vw}
  .nav .btn{padding-inline:10px}
  .sheet-head h2{font-size:20px}
  .app{font-size:13px}
}
.modal{inset:env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left)}
.modal .sheet{max-height:min(92dvh,100%)}
@media(max-height:710px) and (max-width:620px){
  .top-in{height:56px}
  .hero{padding-block:16px 10px}
  h1{font-size:clamp(36px,10vw,47px)}
  .lead{margin-top:8px;font-size:15px}
  .cabinet{width:min(48%,25dvh);margin:5px auto}
}
@media(min-width:621px) and (max-height:710px){
  .top-in{height:58px}
  .hero{padding-block:20px}
  h1{font-size:clamp(39px,5.6vw,58px);margin-bottom:10px}
  .lead{font-size:16px;margin-bottom:14px}
  .cabinet{max-height:100%;object-fit:contain}
  .toolbar{padding-block:10px}
  .local{display:none}
}
@media(hover:none){.search kbd{display:none}}
@media(prefers-reduced-motion:reduce){
  html{scroll-behavior:auto}
  *,*::before,*::after{transition:none!important}
}
`;

// ---------- Client script ----------
// String.raw keeps regex backslashes intact. No template interpolation inside on purpose.

const CLIENT_JS = String.raw`(function () {
  "use strict";
  var doc = document;
  var root = doc.documentElement;
  var reduce = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  var cfg = {};
  try { cfg = JSON.parse(doc.getElementById("td-config").textContent || "{}"); } catch (e) {}
  var NAME = cfg.mcpName || "tooldrawer";
  var origin = cfg.fallbackOrigin || "https://tooldrawer.app";
  try {
    if (/^https?:$/.test(location.protocol) && location.origin && location.origin !== "null") origin = location.origin;
  } catch (e) {}
  var mcpUrl = origin + "/mcp";

  function byId(id) { return doc.getElementById(id); }
  function all(sel, el) { return Array.prototype.slice.call((el || doc).querySelectorAll(sel)); }
  function closest(el, sel) { return el && el.closest ? el.closest(sel) : null; }

  var help = byId("how");
  all("[data-how]").forEach(function (link) {
    link.addEventListener("click", function (e) {
      e.preventDefault();
      help.showModal();
    });
  });
  help.addEventListener("click", function (e) {
    if (e.target !== help) return;
    var box = help.getBoundingClientRect();
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) help.close();
  });
  if (location.hash === "#how") help.showModal();

  /* Toast */
  var toastEl = byId("toast");
  var toastTimer = 0;
  function toast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove("show"); }, 2400);
  }

  /* Chat providers need the hosted URL even on a local preview. */
  function b64(obj) { return btoa(JSON.stringify(obj)); }
  var copyMap = { mcp: doc.querySelector("[data-mcp-text]").textContent };
  (cfg.cli || []).forEach(function (c) {
    copyMap[c.id] = String(c.template).split("{name}").join(NAME).split("{url}").join(mcpUrl);
  });
  all("[data-cli-text]").forEach(function (el) {
    var t = copyMap[el.getAttribute("data-cli-text")];
    if (t) el.textContent = t;
  });
  var links = {
    cursor: "cursor://anysphere.cursor-deeplink/mcp/install?name=" + NAME + "&config=" + b64({ type: "http", url: mcpUrl }),
    vscode: "vscode:mcp/install?" + encodeURIComponent(JSON.stringify({ name: NAME, type: "http", url: mcpUrl })),
    lmstudio: "lmstudio://add_mcp?name=" + NAME + "&config=" + encodeURIComponent(b64({ url: mcpUrl }))
  };
  all("[data-deeplink]").forEach(function (el) {
    var href = links[el.getAttribute("data-deeplink")];
    if (href) el.setAttribute("href", href);
  });

  /* Copy buttons */
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) return await navigator.clipboard.writeText(text);
    } catch (e) { /* Try the selection fallback before asking for a manual copy. */ }
    var active = doc.activeElement;
    var ta = doc.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-1000px";
    ta.style.opacity = "0";
    doc.body.appendChild(ta);
    try {
      ta.select();
      if (!doc.execCommand("copy")) throw new Error("copy failed");
    } finally {
      doc.body.removeChild(ta);
      if (active && active.focus) active.focus({ preventScroll: true });
    }
  }
  function flash(btn) {
    var label = btn.querySelector("[data-label]") || btn;
    if (!btn.hasAttribute("data-orig")) btn.setAttribute("data-orig", label.textContent);
    label.textContent = "Copied";
    btn.classList.add("copied");
    clearTimeout(btn._tdTimer);
    btn._tdTimer = setTimeout(function () {
      label.textContent = btn.getAttribute("data-orig");
      btn.classList.remove("copied");
    }, 1600);
  }

  /* Add Everywhere modal */
  var modal = byId("addModal");
  var sheet = modal ? modal.querySelector(".sheet") : null;
  var lastFocus = null;
  var closeTimer = 0;
  var background = all("body > header, body > main, body > footer");
  function focusables() {
    if (!sheet) return [];
    return all('summary, a[href], button:not([disabled]), input, [tabindex]:not([tabindex="-1"])', sheet).filter(function (el) {
      return el.tabIndex >= 0 && !closest(el, "[hidden],details:not([open]) :not(summary)") && el.getClientRects().length > 0;
    });
  }
  function openModal() {
    if (!modal) return;
    clearTimeout(closeTimer);
    if (help.open) help.close();
    if (!modal.classList.contains("is-open")) lastFocus = doc.activeElement;
    modal.hidden = false;
    modal.inert = false;
    background.forEach(function (el) { el.inert = true; });
    sheet.scrollTop = 0;
    root.classList.add("modal-open");
    void modal.offsetWidth;
    modal.classList.add("is-open");
    var first = sheet.querySelector("[data-autofocus]") || focusables()[0];
    if (first) { try { first.focus({ preventScroll: true }); } catch (e) { first.focus(); } }
  }
  function closeModal() {
    if (!modal || modal.hidden) return;
    modal.classList.remove("is-open");
    modal.inert = true;
    background.forEach(function (el) { el.inert = false; });
    root.classList.remove("modal-open");
    closeTimer = setTimeout(function () { modal.hidden = true; }, reduce ? 0 : 280);
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus({ preventScroll: true }); } catch (e) {} }
    if (addHash.test(location.hash) && history.replaceState) history.replaceState(null, "", location.pathname + location.search);
  }

  var addHash = /^#add(?:-(claude|chatgpt))?$/;
  function syncAddHash() {
    var match = addHash.exec(location.hash);
    if (!match) {
      if (modal.classList.contains("is-open")) closeModal();
      return;
    }
    if (match[1]) setHost(match[1]);
    openModal();
  }
  var tabs = all("[data-host]");
  function setHost(host, focus) {
    tabs.forEach(function (t) {
      var on = t.getAttribute("data-host") === host;
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
    });
    all("[data-panel]").forEach(function (p) { p.hidden = p.getAttribute("data-panel") !== host; });
    if (addHash.test(location.hash) && history.replaceState) history.replaceState(null, "", "#add-" + host);
  }
  tabs.forEach(function (t, i) {
    t.addEventListener("click", function () { setHost(t.getAttribute("data-host")); });
    t.addEventListener("keydown", function (e) {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      e.preventDefault();
      var next = tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
      setHost(next.getAttribute("data-host"), true);
    });
  });

  doc.addEventListener("click", function (e) {
    var copyBtn = closest(e.target, "[data-copy], [data-copy-open]");
    if (copyBtn) {
      // Start the copy during the gesture. Leave navigation to the real link.
      var open = copyBtn.hasAttribute("data-copy-open");
      if (!open) e.preventDefault();
      var key = open ? "mcp" : copyBtn.getAttribute("data-copy");
      var text = copyMap[key];
      if (!text) return;
      copyText(text).then(function () {
        flash(open ? sheet.querySelector('[data-copy="mcp"]') : copyBtn);
        if (key === "mcp") byId("copyHelp").hidden = true;
      }, function () {
        if (key !== "mcp") return toast("Copy did not work here. Select the text and copy it by hand.");
        byId("copyHelp").hidden = false;
      });
      return;
    }
    if (closest(e.target, "[data-open-add]")) { e.preventDefault(); openModal(); return; }
    if (modal && !modal.hidden && closest(e.target, "[data-close]")) { e.preventDefault(); closeModal(); }
  });

  /* Drawer search and filters */
  var cards = all("[data-tool-card]");
  var search = byId("toolSearch");
  var clear = byId("clearSearch");
  var pills = all("[data-filter]");
  var liveGroup = byId("liveGroup");
  var soonGroup = byId("soonGroup");
  var emptyEl = byId("drawerEmpty");
  var emptyQ = byId("emptyQuery");
  var soonCount = byId("soonCount");
  var statusEl = byId("drawerStatus");
  var state = { cat: "all" };
  function apply() {
    clear.hidden = !search.value;
    var query = search.value.trim();
    var q = query.toLowerCase();
    var tokens = q ? q.split(/\s+/) : [];
    var live = 0, soon = 0;
    cards.forEach(function (card) {
      var hay = card.getAttribute("data-search") || "";
      var okCat = state.cat === "all" || card.getAttribute("data-cat") === state.cat;
      var okQ = tokens.every(function (t) { return hay.indexOf(t) !== -1; });
      var show = okCat && okQ;
      card.hidden = !show;
      if (show) { if (card.getAttribute("data-status") === "live") live++; else soon++; }
    });
    if (liveGroup) liveGroup.hidden = live === 0;
    if (soonGroup) soonGroup.hidden = soon === 0;
    if (emptyEl) emptyEl.hidden = live + soon > 0;
    if (emptyQ) emptyQ.textContent = query ? "\u201c" + query + "\u201d" : "that";
    soonCount.textContent = soon;
    soonGroup.open = !!q || state.cat !== "all";
    if (statusEl) {
      var filtered = q || state.cat !== "all";
      statusEl.textContent = filtered ? live + " available now, " + soon + " in the works" : "";
    }
  }
  if (search) {
    function clearQuery() {
      search.value = "";
      apply();
      search.focus();
    }
    clear.addEventListener("click", clearQuery);
    search.addEventListener("input", apply);
    window.addEventListener("pageshow", function () { if (search.value || !clear.hidden) apply(); });
    search.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.isComposing) {
        var hits = all("a[data-tool-card]:not([hidden])");
        var exact = hits.find(function (card) { return card.dataset.tool === search.value.trim().toLowerCase(); });
        if (exact) exact.click();
        else if (hits.length === 1) hits[0].click();
        else { search.blur(); byId("drawer").scrollIntoView(); }
      }
      if (e.key === "Escape" && search.value) { e.preventDefault(); clearQuery(); }
    });
  }
  pills.forEach(function (p) {
    p.addEventListener("keydown", function (e) {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      var index = pills.indexOf(p);
      if (e.key === "ArrowLeft") index--;
      else if (e.key === "ArrowRight") index++;
      else if (e.key === "Home") index = 0;
      else if (e.key === "End") index = pills.length - 1;
      else return;
      e.preventDefault();
      var next = pills[(index + pills.length) % pills.length];
      next.focus();
      next.click();
    });
    p.addEventListener("click", function () {
      state.cat = p.getAttribute("data-filter");
      pills.forEach(function (o) { o.setAttribute("aria-pressed", o === p ? "true" : "false"); });
      apply();
    });
  });

  var isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || "");
  all("[data-kbd]").forEach(function (el) { el.textContent = isMac ? "\u2318K" : "Ctrl K"; });
  function isTyping(el) {
    return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
  }
  function focusSearch() {
    search.focus();
    search.select();
  }
  byId("resetSearch").addEventListener("click", function () {
    search.value = "";
    pills[0].click();
    focusSearch();
  });

  doc.addEventListener("keydown", function (e) {
    if (help.open) return;
    if (modal && modal.classList.contains("is-open")) {
      if (e.key === "Escape") { e.preventDefault(); closeModal(); return; }
      if (e.key === "Tab") {
        var f = focusables();
        if (!f.length) return;
        var first = f[0], last = f[f.length - 1];
        if (e.shiftKey && doc.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
        else if (!sheet.contains(doc.activeElement)) { e.preventDefault(); first.focus(); }
      }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === "k" || e.key === "K")) { e.preventDefault(); focusSearch(); return; }
    if (e.key === "/" && !e.metaKey && !e.ctrlKey && !isTyping(e.target)) { e.preventDefault(); focusSearch(); }
  });

  /* Drop an audio file anywhere to jump into Transcribe.
     The file is parked in this browser (IndexedDB "tooldrawer-handoff", store "files", key "audio")
     and a matching one-time token lets Transcribe pick it up. Nothing is uploaded. */
  var AUDIO_EXT = /\.(mp3|m4a|wav|ogg|oga|opus|webm|mp4|aac|flac|mov|caf|aiff?)$/i;
  function hasFiles(e) {
    var dt = e.dataTransfer;
    if (!dt || !dt.types) return false;
    for (var i = 0; i < dt.types.length; i++) if (dt.types[i] === "Files") return true;
    return false;
  }
  function isAudio(f) { return /^(audio|video)\//.test(f.type || "") || AUDIO_EXT.test(f.name || ""); }
  function stash(file) {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error("no idb")); return; }
      var token = crypto.randomUUID();
      var expired = false, tx;
      var timer = setTimeout(function () {
        expired = true;
        try { if (tx) tx.abort(); } catch (err) {}
        reject(new Error("Storage timed out"));
      }, 30000);
      var req = indexedDB.open("tooldrawer-handoff", 1);
      req.onupgradeneeded = function () { req.result.createObjectStore("files"); };
      req.onerror = function () { clearTimeout(timer); reject(req.error); };
      req.onsuccess = function () {
        var db = req.result;
        try {
          if (expired) { db.close(); return; }
          tx = db.transaction("files", "readwrite");
          tx.objectStore("files").put({ token: token, file: file, name: file.name, type: file.type, savedAt: Date.now() }, "audio");
          tx.oncomplete = function () { clearTimeout(timer); db.close(); resolve(token); };
          tx.onabort = function () { clearTimeout(timer); db.close(); reject(tx.error); };
        } catch (err) { clearTimeout(timer); db.close(); reject(err); }
      };
    });
  }
  var dragDepth = 0;
  function endDrag() { dragDepth = 0; root.classList.remove("is-dragging"); }
  window.addEventListener("dragenter", function (e) {
    if (!hasFiles(e) || (modal && !modal.hidden)) return;
    dragDepth++;
    root.classList.add("is-dragging");
  });
  window.addEventListener("dragleave", function (e) {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) root.classList.remove("is-dragging");
  });
  window.addEventListener("dragover", function (e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  });
  window.addEventListener("drop", function (e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    endDrag();
    var files = Array.prototype.slice.call((e.dataTransfer && e.dataTransfer.files) || []);
    var file = files.filter(isAudio)[0];
    if (!file) { toast("That one is not audio. Try an MP3, M4A, WAV, or a video clip."); return; }
    toast("Opening Transcribe with " + file.name);
    stash(file).then(function (token) {
      location.href = "/transcribe#handoff=" + token;
    }, function () {
      toast("Could not open that file here. Open Transcribe and choose the file directly.");
    });
  });
  window.addEventListener("blur", endDrag);

  window.addEventListener("hashchange", syncAddHash);
  syncAddHash();
})();`;

// ---------- Page ----------

export function renderLandingPage(origin) {
  const site = cleanOrigin(origin);
  const mcpUrl = `${site}/mcp`;
  const links = deepLinks(mcpUrl);
  const live = TOOLS_CATALOG.filter((t) => t.status === "live");
  const soon = TOOLS_CATALOG.filter((t) => t.status !== "live");
  const faviconHref = `data:image/svg+xml,${encodeURIComponent(BRAND.iconSvg)}`;

  const title = "ToolDrawer | Free Local AI Tools for Audio, Photos & PDFs";
  const description =
    "Transcribe audio, read text aloud, redact PDFs and remove backgrounds in your browser. Files process on your device. Free, no account. Works with Claude and ChatGPT.";

  const pills = [
    `<button type="button" class="pill-btn" data-filter="all" aria-pressed="true">All tools</button>`,
    ...CATEGORIES.map(
      (c) =>
        `<button type="button" class="pill-btn" data-filter="${esc(c.toLowerCase())}" aria-pressed="false">${esc(c)}</button>`
    ),
  ].join("");

  const config = {
    mcpName: MCP_NAME,
    fallbackOrigin: FALLBACK_ORIGIN,
    cli: CLI_COMMANDS.map(({ id, template }) => ({ id, template })),
  };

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
        <div class="cli-tx"><span class="cli-name">${esc(c.name)}</span><code data-cli-text="${esc(c.id)}">${esc(cliText(c.template, mcpUrl))}</code></div>
        <button type="button" class="copy" data-copy="${esc(c.id)}" aria-label="Copy the ${esc(c.name)} command"><span data-label>Copy</span></button>
      </div>`
  ).join("\n      ");

  const hostPanel = (key, name, settingsUrl, limits, where) => `<div data-panel="${key}" id="panel-${key}" role="tabpanel" aria-label="${esc(name)} setup"${key === "claude" ? "" : " hidden"}>
      <ol class="steps">
        <li class="step">
          <span class="step-n">1</span>
          <div class="step-tx">
            <a class="btn btn-signal" href="${esc(settingsUrl)}" target="_blank" rel="noopener noreferrer" ${key === "claude" ? "" : "data-copy-open"}>${key === "claude" ? "Connect Claude" : "Copy URL &amp; open ChatGPT"} ${OUT}</a>
            <span>${esc(limits)}</span>
          </div>
        </li>
        <li class="step">
          <span class="step-n">2</span>
          <div class="step-tx"><b>${key === "claude" ? "Confirm in Claude" : "Paste it in ChatGPT"}</b><span>${esc(where)}</span></div>
        </li>
      </ol>
    </div>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(site)}/">
<link rel="icon" type="image/svg+xml" href="${esc(faviconHref)}">
<meta name="theme-color" content="#f9f8f5">
<meta name="color-scheme" content="light">
<meta property="og:title" content="${esc(`${BRAND.name}: ${BRAND.slogan}`)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(site)}/">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(BRAND.name)}">
<meta property="og:image" content="${esc(site)}/art/drawer.webp">
<meta name="twitter:card" content="summary_large_image">
<link rel="alternate" type="application/json" href="/tools.json" title="ToolDrawer tools and MCP schemas">
<link rel="alternate" type="text/plain" href="/llms.txt" title="ToolDrawer for agents">
<meta name="twitter:title" content="${esc(`${BRAND.name}: ${BRAND.slogan}`)}">
<meta name="twitter:description" content="${esc(description)}">
<script type="application/ld+json">${safeJson(jsonLd)}</script>
<link rel="preload" as="font" href="/fonts/inter.woff2" type="font/woff2" crossorigin>
<style>${CSS}</style>
</head>
<body>

<header class="wrap top-in">
  <a class="brand" href="/" aria-label="ToolDrawer home">${BRAND.iconSvg}ToolDrawer</a>
  <nav class="nav" aria-label="Primary">
    <a class="lnk" href="/docs" data-how>How it works</a>
    <a class="lnk" href="/docs">Docs</a>
    <a class="btn btn-ink btn-sm" href="/docs" data-open-add aria-haspopup="dialog">${PLUS}Add to chat</a>
  </nav>
</header>
<main class="wrap">
  <section class="hero" aria-labelledby="heroTitle">
    <h1 id="heroTitle">Tiny AI tools.<em>All yours.</em></h1>
    <p class="lead">Run AI tools right in your browser. Free, private, and ready without an account.</p>
    <img class="cabinet" width="1280" height="853" fetchpriority="high" alt="" src="/art/drawer.webp">
    <div class="search" role="search">
      <label class="search-hit" for="toolSearch"><span class="sr">Search tools</span></label>${MAG}
      <input id="toolSearch" type="search" placeholder="Search tools..." autocomplete="off" spellcheck="false" enterkeyhint="search" aria-controls="drawer">
      <kbd data-kbd aria-hidden="true">&#8984;K</kbd>
      <button type="button" id="clearSearch" class="clear" aria-label="Clear search" hidden>${CLOSE}</button>
    </div>
  </section>
  <section id="drawer" aria-label="Tool drawer">
    <div class="toolbar">
      <div class="pills" role="group" aria-label="Filter by category">${pills}</div>
      <a class="local" href="/privacy">${svgOpen()}<path d="M12 2c3 2 6 3 9 3.5V11q0 7-9 11-9-4-9-11V5.5Q8 4.5 12 2Z"/><path d="m8 12 2.7 2.7 5.3-5.4"/></svg>Runs on your device</a>
    </div>
    <p class="sr" id="drawerStatus" role="status"></p>
    <div class="grid-live" id="liveGroup">${live.map(liveCard).join("")}</div>
    <details id="soonGroup">
      <summary>In the works <span id="soonCount">${soon.length}</span></summary>
      <div class="grid-soon">${soon.map(soonCard).join("")}</div>
    </details>
    <div class="empty" id="drawerEmpty" hidden>
      <b>No tools found for <span id="emptyQuery">that</span>.</b>
      <button type="button" id="resetSearch" class="btn btn-ink">Show all tools</button>
    </div>
  </section>
</main>
<footer class="wrap foot">
  <a class="brand" href="/">${BRAND.iconSvg}ToolDrawer</a>
  <span>A small collection of local AI utilities.</span>
  <nav aria-label="Footer">
    <a href="/docs" data-how>How it works</a><a href="/docs">Docs</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a>
  </nav>
</footer>

<dialog id="how" aria-labelledby="howTitle">
  <form method="dialog"><button class="x" aria-label="Close">${CLOSE}</button></form>
  ${BRAND.iconSvg}
  <h2 id="howTitle">How it works</h2>
  <h3>Pick a tool</h3>
  <p>Paste a draft into <a href="/voice">Voice</a> to hear it aloud. Drop a recording anywhere on this page to open <a href="/transcribe">Transcribe</a>.</p>
  <h3>Your device does the work</h3>
  <p>On first use, your browser downloads a small AI model. Voice needs about 92 MB on CPU or 326 MB on WebGPU and Transcribe about 50 MB. Your browser can save the model for next time. Files you open here stay on your device.</p>
  <h3>Bring your tools into chat</h3>
  <p>Connect ToolDrawer to Claude or ChatGPT and ask it to read a draft aloud. Your chat app handles anything you share in the conversation. <a href="/privacy">Read our privacy policy</a>.</p>
  <button class="btn btn-ink" data-open-add>${PLUS}Add to chat</button>
</dialog>

<div class="modal" id="addModal" hidden>
  <div class="scrim" data-close></div>
  <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="addTitle">
    <div class="sheet-head">
      <div>
        <h2 id="addTitle">Add ToolDrawer to chat</h2>
        <p>Finish setup in your chat app.</p>
      </div>
      <button type="button" class="x" data-close aria-label="Close">${CLOSE}</button>
    </div>

    <div class="url">
      <span class="led" aria-hidden="true"></span>
      <code data-mcp-text>${esc(HOSTED_MCP_URL)}</code>
      <button type="button" class="copy" data-copy="mcp" aria-live="polite" data-autofocus><span data-label>Copy URL</span></button>
    </div>
    <p class="copy-help" id="copyHelp" role="alert" hidden>Copy failed. Select the URL above and copy it manually.</p>

    <div class="tabs" role="tablist" aria-label="Chat app">
      <button type="button" class="tab" role="tab" data-host="claude" aria-controls="panel-claude" aria-selected="true">Claude</button>
      <button type="button" class="tab" role="tab" data-host="chatgpt" aria-controls="panel-chatgpt" aria-selected="false" tabindex="-1">ChatGPT</button>
    </div>
    ${hostPanel("claude", "Claude", CLAUDE_CONNECTORS_URL,
      "Free allows one custom connector. On Team or Enterprise, ask an owner to add it first.",
      "Check the prefilled name and URL, then choose Continue → No sign-in → Add. If the form is blank, copy the URL above.")}
    ${hostPanel("chatgpt", "ChatGPT", CHATGPT_PLUGINS_URL,
      "Web only. Your plan and workspace must allow custom MCP servers.",
      "Plugins → + → Add custom MCP server. Name it ToolDrawer. Paste the URL under Connection and choose no authentication. Review the warning, then Create as a plugin. Check the tools and install.")}

    <details>
      <summary>Desktop apps &amp; command line</summary>
      <p class="sub">Desktop apps</p>
      <div class="apps">
        <a class="app" data-deeplink="cursor" href="${esc(links.cursor)}"><span class="app-ic">Cu</span>Cursor<small>Install</small></a>
        <a class="app" data-deeplink="vscode" href="${esc(links.vscode)}"><span class="app-ic">VS</span>VS Code<small>Install</small></a>
        <a class="app" data-deeplink="lmstudio" href="${esc(links.lmstudio)}"><span class="app-ic">LM</span>LM Studio<small>Install</small></a>
      </div>

      <p class="sub">Command line &middot; copy and paste</p>
      <div class="cli">
        ${cliRows}
      </div>
    </details>
    <p class="sheet-fine">Want the details? <a href="/docs">Read the docs</a>.</p>
  </div>
</div>

<div class="drop-veil" aria-hidden="true">
  <div><span class="tile">${TOOL_ICONS.transcribe}</span><b>Let go to open Transcribe</b><span>Your file stays on this device.</span></div>
</div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>

<script type="application/json" id="td-config">${safeJson(config)}</script>
<script>${CLIENT_JS}</script>
</body>
</html>`;
}
