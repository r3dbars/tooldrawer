// ToolDrawer landing page for GET /.
// Writing rule: plain words, short sentences, and no em dashes anywhere.

import { cardPreviews } from "./card-previews.js";
import { websiteApps, websiteIcon } from "../website.js";
import { hero, navigation, shortcuts, welcome } from "./showcase.js";
import { STORY_HTML, HOME_VERSION } from "./html.generated.js";
import { iconLinks, shareImage, shareImageAlt, iconSvg, wordmarkSvg } from "../brand.js";
import { BRAND, TOOLS_CATALOG } from "./catalog.js";

const FALLBACK_ORIGIN = "https://tooldrawer.app";
const MCP_NAME = "tooldrawer";
<<<<<<< HEAD
import { HOSTED_MCP_URL, SETUP, listed, CLI_COMMANDS, PRIVACY_TIP, INVITES, LIBRARY_PROMPT } from "../connectors.js";
=======
import { HOSTED_MCP_URL, CLAUDE_CONNECTORS_URL, CHATGPT_PLUGINS_URL, SETUP, CLI_COMMANDS, AGENT_COMMANDS, INSTALL_PATH, PRIVACY_TIP, FILE_PRIVACY, INVITES, LIBRARY_PROMPT } from "../connectors.js";
>>>>>>> f94f3a6 (Make Add to your AI clear on phones for Claude, ChatGPT and coding agents)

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

const SIMPLE_ORIGIN_RE = /^https?:\/\/(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/;

function isSimpleOrigin(origin) {
  return typeof origin === "string" && SIMPLE_ORIGIN_RE.test(origin) && origin.indexOf("xn--") === -1;
}

function cleanOrigin(origin) {
  if (!origin) return FALLBACK_ORIGIN;
  if (isSimpleOrigin(origin)) return origin;
  try {
    const url = new URL(String(origin));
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
    lmstudio: `lmstudio://add_mcp?name=${MCP_NAME}&config=${encodeURIComponent(b64json({ url: mcpUrl }))}`,
  };
}

// ---------- Icons ----------

const OUT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 16 16 8M9.5 8H16v6.5"/></svg>`;
const MAG = `<svg class="mag" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>`;
const CLOSE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`;
// ---------- Pieces ----------

function searchText(t) {
  return [t.id, t.name, t.fullName, t.category, t.model, t.tagline, t.description, t.mcpToolName || "", ...t.tags]
    .join(" ")
    .toLowerCase();
}

const cardDescriptions = {
  voice: "Turn a draft into a voiceover. Pick a voice, listen, and save the audio.",
  transcribe: "Turn a recording into text. Follow along as the guest speaks, then copy the quote you need.",
  cutout: "Lift the subject out of a photo. Keep the fine edges and save a transparent PNG.",
  "clean-audio": "Clear up a noisy recording. Listen to the difference before you save it.",
  upscale: "Enlarge a photo to three times its size. Drag across the eye to see the difference.",
  youtube: "Search a video’s captions and jump to the moment you need.",
};

function liveCard(t, index) {
  const demo = cardPreviews[t.id];
  const name = esc(t.name);
  const number = demo ? `<span class="chapter" aria-hidden="true">0${index + 1} <span>/ 05</span></span>` : "";
  return `<article class="app-card${demo ? " feature" : ""}" data-app="${t.id}" id="show-${t.id}">
  <a class="tool live" href="${esc(t.path)}" data-tool-card data-tool="${t.id}" data-search="${esc(searchText(t))}" aria-label="Open ${name}" aria-describedby="outcome-${t.id}">
    <img src="${esc(websiteIcon(t.id))}" alt="" width="180" height="180" loading="lazy" decoding="async">
    <h2>${name}</h2>
    <p id="outcome-${t.id}">${esc(cardDescriptions[t.id])}</p>
    <span class="launch">Open ${name} ${OUT}</span>
  </a>
  ${demo ? `<div id="preview-${t.id}" class="card-preview">${demo}</div>${number}` : ""}
</article>`;
}

const CSS = `
:root{
  --paper:#faf9ff;--card:#ffffff;--ink:#432f62;--ink-2:#493e5b;--mute:#6b675f;--faint:#99948a;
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
@media(hover:hover){
  .btn-ink:hover{filter:brightness(1.12);transform:translateY(-1px)}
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
/* Compact, usable list before the external stylesheet arrives. */
.live{display:grid;grid-template-columns:auto 1fr auto;column-gap:14px;align-items:center;text-decoration:none;padding:16px 0}
.live img{grid-row:1/3;width:50px;height:auto}
.live h2{margin:0;font-size:22px;letter-spacing:-.05em;line-height:1.1;color:#5421e2}
.live p{margin:3px 0 0;grid-column:2;letter-spacing:-.02em;line-height:1.4}
.launch{grid-area:1/3/3/4;display:flex;align-items:center;color:#5421e2;font-size:0}
.launch svg{width:28px}
.card-preview,.chapter{display:none}
summary{display:flex;align-items:center;gap:12px;cursor:pointer;list-style:none;font-weight:570;letter-spacing:-.02em;padding:17px 4px}
summary::-webkit-details-marker{display:none}
summary:before{content:"";width:9px;height:9px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:translateY(-2px) rotate(45deg);transition:transform .2s}
details[open] summary:before{transform:translateY(2px) rotate(225deg)}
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
.drop-veil img{display:block;margin:0 auto 16px}
.drop-veil b{display:block;font-size:24px;letter-spacing:-.03em}
.drop-veil span{display:block;margin-top:6px;color:var(--mute);font-size:15px}
.toast{position:fixed;left:50%;bottom:calc(22px + env(safe-area-inset-bottom));z-index:120;padding:12px 16px;border-radius:13px;background:var(--ink);color:#fbf9f5;font-size:14.5px;font-weight:550;box-shadow:0 14px 30px -14px rgba(0,0,0,.5);opacity:0;transform:translate(-50%,16px);transition:opacity .2s,transform .25s var(--ease);pointer-events:none;max-width:calc(100vw - 32px)}
.toast.show{opacity:1;transform:translate(-50%,0)}

@media(min-width:640px){
  .modal{align-items:center;padding:24px}
  .sheet{padding:0 26px 26px;border-radius:26px;opacity:0;transform:translateY(14px) scale(.98);transition:transform .26s var(--ease),opacity .2s;box-shadow:0 40px 80px -30px rgba(0,0,0,.45)}
}
@media(max-width:650px){
  .search{height:48px;padding-left:13px}
  .search kbd{display:none}
}
@media(max-width:620px){
  .wrap{width:calc(100% - 36px)}
  .search{width:100%;max-width:none;gap:10px;border-radius:13px}
  .search input{font-size:16px}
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

// ---------- Static fragments (computed once at module load) ----------

const LIVE_TOOLS = Object.entries(websiteApps).map(([id, name]) => {
  const tool = TOOLS_CATALOG.find(t => t.id === id && t.status === "live");
  if (!tool) throw new Error("Missing website app " + id);
  return { ...tool, name, tags: [...tool.tags, tool.name] };
});
const DEEP_LINKS = deepLinks(HOSTED_MCP_URL);

const TITLE = "ToolDrawer | Free AI tools for audio and images";
export const DESCRIPTION =
  "Turn text into speech, transcribe or clean up audio, search YouTube captions, remove backgrounds and enlarge images on your device. Free to use without an account.";

const LIVE_CARDS_HTML = LIVE_TOOLS.map(liveCard).join("");

const CLI_ROWS_HTML = CLI_COMMANDS.map(
  (c) => `<div class="cli-row">
        <div class="cli-tx"><span class="cli-name">${esc(c.name)}</span><code data-cli-text="${esc(c.id)}">${esc(c.cmd)}</code></div>
        <button type="button" class="copy" data-copy="${esc(c.id)}" aria-label="Copy the ${esc(c.name)} command"><span data-label>Copy</span></button>
      </div>`
).join("\n      ");

function hostPanel(key, name, settingsUrl, limits, where) {
  return `<div data-panel="${key}" id="panel-${key}" role="tabpanel" aria-label="${esc(name)} setup"${key === "claude" ? "" : " hidden"}>
      <ol class="steps">
        <li class="step">
          <span class="step-n">1</span>
          <div class="step-tx">
            <a class="btn" href="${esc(settingsUrl)}" target="_blank" rel="noopener noreferrer"${key === "chatgpt" && !listed(key) ? " data-copy-on-open" : ""}>${key === "chatgpt" && !listed(key) ? "Copy URL &amp; Open ChatGPT" : esc(SETUP[key].action)} ${OUT}</a>
            <span>${esc(limits)}</span>
          </div>
        </li>
        <li class="step">
          <span class="step-n">2</span>
          <div class="step-tx"><b>${listed(key) ? "Add it" : key === "claude" ? "Confirm in Claude" : "Paste it in ChatGPT"}</b><span>${esc(where)}</span></div>
        </li>
        <li class="step library-step">
          <span class="step-n">3</span>
          <div class="step-tx">
            <b>Find a tool</b>
            <span>${key === "chatgpt" ? "In a new chat, type @ and select ToolDrawer. " : ""}Ask “Open ToolDrawer and show me the tool library.” Look for a search box and tool cards.</span>
            <div class="setup-actions">
              <button type="button" data-snippet="${esc(LIBRARY_PROMPT)}" aria-live="polite">Copy prompt</button>
              <button type="button" data-snippet="${esc(INVITES[key])}" aria-live="polite">${key === "claude" ? "Copy Claude invite" : "Copy setup link"}</button>
            </div>
            <div class="copy-help" data-manual hidden>Select and copy this text.<div class="manual-value" tabindex="0"></div></div>
          </div>
        </li>
      </ol>
      <details class="setup-help">
        <summary>Only got a text reply?</summary>
        <p>${key === "chatgpt" ? "Open the plugin settings on the web. Check that the server is connected. Refresh the tool list and look for open_tool. If you can’t add a server, ask your workspace admin." : "In Claude, check that ToolDrawer is on for this chat. Try the prompt in a new chat."}</p>
        <p>You can also <a href="/#drawer" data-web-drawer>browse the tools here</a>.</p>
      </details>
    </div>`;
}

const CLAUDE_PANEL_HTML = hostPanel(
  "claude",
  "Claude",
<<<<<<< HEAD
  SETUP.claude.href,
  SETUP.claude.limits,
  SETUP.claude.steps.join(" ") + " " + SETUP.claude.phone
=======
  CLAUDE_CONNECTORS_URL,
  "Claude Free allows one custom connector. On Team and Enterprise plans, ask an owner to add it.",
  SETUP.claude.steps.join(" ")
>>>>>>> f94f3a6 (Make Add to your AI clear on phones for Claude, ChatGPT and coding agents)
);
const CHATGPT_PANEL_HTML = hostPanel(
  "chatgpt",
  "ChatGPT",
<<<<<<< HEAD
  SETUP.chatgpt.href,
  listed("chatgpt") ? SETUP.chatgpt.limits : "This copies the URL and opens Plugins in your browser.",
  SETUP.chatgpt.steps.join(" ") + " " + SETUP.chatgpt.phone
=======
  CHATGPT_PLUGINS_URL,
  "This copies the URL and opens Plugins in your browser.",
  SETUP.chatgpt.steps.join(" ")
>>>>>>> f94f3a6 (Make Add to your AI clear on phones for Claude, ChatGPT and coding agents)
);

const SITE_TOKEN = "__TOOLDRAWER_SITE_ORIGIN__";
const JSON_LD_PARTS = safeJson({
  "@context": "https://schema.org",
  "@graph": [
    { "@type": "WebSite", "@id": `${SITE_TOKEN}/#website`, name: BRAND.name, url: `${SITE_TOKEN}/`, description: DESCRIPTION },
    {
      "@type": "ItemList",
      name: "Available ToolDrawer tools",
      itemListElement: LIVE_TOOLS.map((tool, index) => ({
        "@type": "ListItem", position: index + 1, url: SITE_TOKEN + tool.path, name: tool.name,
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
<link rel="preload" as="font" href="/fonts/inter.woff2" type="font/woff2" crossorigin>
<title>${ESC_TITLE}</title>
<meta name="description" content="${ESC_DESCRIPTION}">
<link rel="canonical" href="`;

const HEAD_P1 = `/">
${iconLinks}
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#101011" media="(prefers-color-scheme: dark)">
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
<script type="application/ld+json">`;

const BODY_PRE_YEAR = `</script>
<style>${CSS}</style>
<noscript><style>.mast .tour,.browse .search,.foot [data-how],.foot button{display:none}.action-track{position:static}</style></noscript>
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
  if (replay && !location.hash &&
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
    <h2>Free AI tools</h2>
    <div class="browse">
      <div class="search" role="search">
        <label class="search-hit" for="toolSearch"><span class="sr">Search tools</span></label>${MAG}
        <input id="toolSearch" type="search" placeholder="Search tools" autocomplete="off" spellcheck="false" enterkeyhint="search" aria-controls="drawer">
        <kbd data-kbd aria-hidden="true">&#8984;K</kbd>
        <button type="button" id="clearSearch" class="clear" aria-label="Clear search" hidden>${CLOSE}</button>
      </div>
    </div>
    <p class="intro-copy">Run AI on your device. No account, no file uploads.</p>
    <p class="sr" id="drawerStatus" role="status"></p>
    <p id="suggestionLabel" hidden>Suggested tools</p>
    <div class="catalog-body">
      <div class="grid-live" id="liveGroup">${LIVE_CARDS_HTML}</div>
      <div class="empty" id="drawerEmpty" hidden>
        <b>No tools found for <span id="emptyQuery">that</span>.</b>
        <button type="button" id="resetSearch" class="btn btn-ink">Show all tools</button>
      </div>
      <a class="see-all" href="/tools">See all tools <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M3 12h17m-7-7 7 7-7 7"/></svg></a>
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
        <p>Yes. Pick a tool above to use it here. For example, open <a href="/voice">Text to Speech</a>, paste your text, choose a voice, and save the audio.</p>
      </details>
      <details>
        <summary>Where do my files go?</summary>
        <p>Files you open inside a tool stay on your device. ${esc(PRIVACY_TIP)} Some features need an internet connection. For example, Speech to Text sends the video ID to ToolDrawer to find YouTube captions. <a href="/privacy">Read the privacy policy</a>.</p>
      </details>
      <details>
        <summary>Is ToolDrawer free?</summary>
        <p>Yes. You can use these tools without a ToolDrawer account. Your chat app may require a paid plan to add tools.</p>
      </details>
    </div>
  </section>
  </div>
</main>
<nav popover id="tool-menu" aria-label="Open a tool">
  ${LIVE_TOOLS.map(t => `<a href="${esc(t.path)}" data-direct="${t.id}"><img alt="" width="34" height="34" src="${websiteIcon(t.id)}">${esc(t.name)}${OUT}</a>`).join("")}
  <a href="/tools">See all tools →</a>
</nav>
<footer class="foot">
  <div class="wrap">
    <nav aria-label="Footer">
      <a class="brand" href="#top" aria-label="ToolDrawer">${wordmarkSvg}</a>
      <div><b>Product</b><a href="/tools">All tools</a><a href="/?tour=1">Replay tour</a><a href="/pro">Pro</a><button type="button" data-open-add aria-haspopup="dialog">Add to your AI</button></div>
      <div><b>Help</b><a href="#faq">Q&amp;A</a><a href="#how" data-how>How it works</a><a href="/docs">Docs</a><a href="/support">Support</a></div>
      <div><b>ToolDrawer</b><a href="mailto:hello@tooldrawer.app">Contact</a><a href="mailto:hello@tooldrawer.app?subject=Tool%20idea">Suggest a tool</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a></div>
    </nav>
    <div class="foot-end"><span>© `;

export const setupTabs = `    <div class="tabs" role="tablist" aria-label="Choose an app">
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
    <p class="copy-help" id="copyHelp" role="alert" hidden>Copy failed. Select the URL above and copy it.</p>

    ${CLAUDE_PANEL_HTML}
    ${CHATGPT_PANEL_HTML}

    <div data-panel="agents" id="panel-agents" role="tabpanel" aria-label="Personal agents" hidden>
      <p class="step-tx"><span>We haven’t tested these steps yet.</span></p>
      <details data-app="Grok Bot" name="agent" open>
        <summary>Grok Bot</summary>
        <p>In the desktop app, choose Connect apps → Add a custom connector. Name it ToolDrawer. Choose Remote HTTPS, paste the URL above, then choose Add plugin.</p>
        <p>Or ask your bot to add the MCP server using that URL. <a href="https://docs.grok.com/grok-bot/computer-and-apps" target="_blank" rel="noopener noreferrer">Grok Bot guide</a></p>
      </details>
      <details data-app="Meta Muse" name="agent">
        <summary>Meta Muse</summary>
        <p>Give Muse the URL above and ask it to add ToolDrawer as a custom connector. If Muse asks for login details, stop. ToolDrawer doesn’t need them.</p>
        <p>We don’t know yet if Muse supports this. <a href="https://www.meta.com/en-gb/help/superintelligence/1687253048996149/" target="_blank" rel="noopener noreferrer">Muse guide</a></p>
      </details>
      <details data-app="ChatGPT Dots" name="agent">
        <summary>ChatGPT Dots</summary>
        <p>Dots can use <a href="https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs" target="_blank" rel="noopener noreferrer">your existing ChatGPT connections</a>. If you already added ToolDrawer there, ask your dot to open Text to Speech.</p>
        <button type="button" class="btn btn-ink" data-switch-chatgpt>Show ChatGPT setup</button>
      </details>
      <button class="btn btn-ink" data-all-code>More coding apps</button>
      <p class="step-tx"><span>If a tool doesn’t appear in chat, ask for its browser link.</span></p>
    </div>
    <div data-panel="code" id="panel-code" role="tabpanel" aria-label="Coding tools" hidden>
      <p class="sub">Desktop app</p>
      <div class="apps">
        <a class="app" data-deeplink="lmstudio" href="${esc(DEEP_LINKS.lmstudio)}"><span class="app-ic">LM</span>LM Studio<small>Install</small></a>
      </div>

      <p class="sub">Command line</p>
      <p class="codex-tip">Run the command in Terminal. Then open a new Codex session.</p>
      <div class="cli">
        ${CLI_ROWS_HTML}
      </div>
      <p class="step-tx"><span>If the tool doesn’t appear, open its link in your browser.</span></p>
    </div>
    <div class="first-prompt">
      <h3>Try it in chat</h3>
      <p>Open a new chat and select @ToolDrawer.</p>
      <blockquote tabindex="-1">Open ToolDrawer Text to Speech and read “Fresh lemonade, ice cold, just a little fizzy.”</blockquote>
      <button type="button" class="btn btn-ink" data-copy-prompt aria-live="polite">Copy prompt</button>
      <p class="copy-help" role="status" hidden>Select the prompt above and copy it.</p>
    </div>
    <p class="step-tx"><span>${esc(PRIVACY_TIP)}</span></p>
    <p class="sheet-fine"><a href="/docs">Read the docs</a>.</p>`;

<<<<<<< HEAD
// The homepage's <td-add-to-ai> without JavaScript: the same four parts in the same order.
export const setupNoScript = `<section aria-label="Add ToolDrawer via MCP"><h2>Add to your AI</h2>${["chatgpt", "claude"].map(h => `<h3><a href="${esc(SETUP[h].href)}">Add to ${h === "claude" ? "Claude" : "ChatGPT"}</a></h3><ol>${SETUP[h].steps.map(s => `<li>${esc(s)}</li>`).join("")}</ol><p>${esc(SETUP[h].phone)} ${esc(SETUP[h].limits)}</p>`).join("")}<p>MCP URL: <code>${esc(HOSTED_MCP_URL)}</code></p><h3>Terminal commands</h3><ul>${CLI_COMMANDS.map(c => `<li><b>${esc(c.name)}</b>: <code>${esc(c.cmd)}</code></li>`).join("")}<li><a href="${esc(DEEP_LINKS.lmstudio)}">Add to LM Studio</a></li></ul><p><a href="/docs">Read the docs</a></p></section>`;
=======
// The homepage's <td-add-to-ai> without JavaScript: the same parts in the same order.
const noScriptSteps = host => `<ol>${SETUP[host].steps.map(step => `<li>${esc(step)}</li>`).join("")}</ol>`;
export const setupNoScript = `<section aria-label="Add ToolDrawer via MCP"><h2>Add to your AI</h2><p><a href="${esc(CHATGPT_PLUGINS_URL)}">Add to ChatGPT</a> · <a href="${esc(CLAUDE_CONNECTORS_URL)}">Add to Claude</a></p><p>MCP URL: <code>${esc(HOSTED_MCP_URL)}</code></p><h3>ChatGPT</h3>${noScriptSteps("chatgpt")}<h3>Claude</h3>${noScriptSteps("claude")}<p><b>Keep files private.</b> ${esc(FILE_PRIVACY)}</p><h3>Coding agents</h3><ul>${AGENT_COMMANDS.map(c => `<li><b>${esc(c.name)}</b>: <code>${esc(c.cmd)}</code></li>`).join("")}<li><a href="${INSTALL_PATH}">All agents and editors</a></li><li><a href="${esc(DEEP_LINKS.lmstudio)}">Add to LM Studio</a></li></ul><p><a href="/docs">Read the docs</a></p></section>`;
>>>>>>> f94f3a6 (Make Add to your AI clear on phones for Claude, ChatGPT and coding agents)

const BODY_POST_YEAR = ` ToolDrawer</span><a href="#top">Back to top ↑</a></div>
  </div>
</footer>

<dialog id="how" aria-labelledby="howTitle">
  <form method="dialog"><button class="x" aria-label="Close">${CLOSE}</button></form>
  ${iconSvg}
  <h2 id="howTitle">How it works</h2>
  <h3>Open the editor</h3>
  <p>Once you connect ToolDrawer, ask your AI to “Open Edit by Words.” If your chat can’t show the editor, <a href="/edit-audio">open it in your browser</a>.</p>
  <h3>Cut words from your recording</h3>
  <p>Choose an English recording in the editor. You’ll see the words you said. Tap the ones you want to cut, listen, then save a copy.</p>
  <details><summary>How does it find the words?</summary><p>The tour uses a sample with the words already marked. For your own recording, your browser downloads a small speech model called Whisper Tiny. It writes down what you said and finds when you said each word. Check the cut before you save. The timing can be off.</p></details>
  <details><summary>Who can see my file?</summary><p>Files you choose in the editor stay on your device. Your chat provider can see files and messages you send directly to chat. ToolDrawer’s server receives the instructions your AI sends to the tool. <a href="/privacy">Read our privacy policy</a>.</p></details>
  <details><summary>Does this use my AI credits?</summary><p>Your chat and the request to open the tool can count toward your plan’s limits. Cuts, previews and saves happen on your device. You don’t need to ask your AI for each change.</p></details>
  <details><summary>What are MCP and MCP apps?</summary><p>MCP stands for Model Context Protocol. It lets your AI use tools. An MCP app lets you use the controls yourself, like pressing play or undoing a cut, right in chat.</p></details>
  <details><summary>Where does the AI run?</summary><p>Your chat assistant may run in the cloud. ToolDrawer runs its models on your device. Some models have open weights. That means anyone can download the settings the model learned during training.</p><p>ToolDrawer handles the download for you. Your browser can reuse the model and, on some devices, use your graphics chip through WebGPU to speed things up.</p></details>
  <button class="btn btn-ink" data-open-add>Add to your AI</button>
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
${setupTabs}
  </div>
</div>

<div class="drop-veil" aria-hidden="true">
  <div><img src="${websiteIcon("transcribe")}" width="80" height="80" alt="" loading="lazy"><b>Let go to open Speech to Text</b><span>Your file stays on this device.</span></div>
</div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>

<script src="/home.js?v=${HOME_VERSION}"></script>
</body>
</html>`;

// ---------- Page ----------

// Two-generation bounded cache (max 16 origins): pure reads on warm hits, amortized O(1) eviction.
const CACHE_HALF = 8;
let pageCurr = new Map();
let pagePrev = new Map();
let lastSite;
let lastHtml = "";

let cachedYear = new Date().getUTCFullYear();
let yearStartMs = Date.UTC(cachedYear, 0, 1);
let yearEndMs = Date.UTC(cachedYear + 1, 0, 1);
let cachedBodyTail = BODY_PRE_YEAR + cachedYear + BODY_POST_YEAR;

// The footer shows the current year, so a new year invalidates every cached page.
// A warm isolate can outlive New Year's Eve.
function syncYear() {
  const now = Date.now();
  if (now >= yearStartMs && now < yearEndMs) return;
  const year = new Date(now).getUTCFullYear();
  cachedYear = year;
  yearStartMs = Date.UTC(year, 0, 1);
  yearEndMs = Date.UTC(year + 1, 0, 1);
  cachedBodyTail = BODY_PRE_YEAR + year + BODY_POST_YEAR;
  pageCurr = new Map();
  pagePrev = new Map();
  lastSite = undefined;
  lastHtml = "";
}

function cacheSet(site, html) {
  if (pageCurr.size >= CACHE_HALF) {
    pagePrev = pageCurr;
    pageCurr = new Map();
  }
  pageCurr.set(site, html);
}

const JSON_LD_0 = JSON_LD_PARTS[0];
const JSON_LD_LEN = JSON_LD_PARTS.length;

// Only the origin varies. Cache rendered HTML per cleaned origin (bounded max 16 origins).
export function renderLandingPage(origin) {
  syncYear();
  if (typeof origin === "string") {
    if (origin === lastSite) return lastHtml;
    let direct = pageCurr.get(origin);
    if (direct !== undefined) {
      lastSite = origin;
      lastHtml = direct;
      return direct;
    }
    if (pagePrev.size > 0) {
      direct = pagePrev.get(origin);
      if (direct !== undefined) {
        cacheSet(origin, direct);
        lastSite = origin;
        lastHtml = direct;
        return direct;
      }
    }
    if (isSimpleOrigin(origin)) {
      const html = landingHtml(origin, true);
      cacheSet(origin, html);
      lastSite = origin;
      lastHtml = html;
      return html;
    }
  }
  const site = cleanOrigin(origin);
  if (site === lastSite) return lastHtml;
  let html = pageCurr.get(site);
  if (html === undefined) {
    html = pagePrev.size > 0 ? pagePrev.get(site) : undefined;
    if (html !== undefined) {
      cacheSet(site, html);
    } else {
      html = landingHtml(site, false);
      cacheSet(site, html);
    }
  }
  lastSite = site;
  lastHtml = html;
  return html;
}

function landingHtml(site, simple) {
  return landingHead(site, simple) + cachedBodyTail;
}

export function landingHead(site, simple = false) {
  const escSite = simple ? site : esc(site);
  const jsonSite = simple ? site : safeJsonFragment(site);
  let ld = JSON_LD_0;
  for (let i = 1; i < JSON_LD_LEN; i++) {
    ld += jsonSite + JSON_LD_PARTS[i];
  }
  return (
    HEAD_P0 +
    escSite +
    HEAD_P1 +
    escSite +
    HEAD_P2 +
    escSite +
    HEAD_P3 +
    escSite +
    HEAD_P4 +
    ld
  );
}
