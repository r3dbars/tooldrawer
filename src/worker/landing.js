// ToolDrawer landing page for GET /.
// Warm studio paper on the outside, matte black gadgets on the inside.
// Writing rule: plain words, short sentences, and no em dashes anywhere.

import { BRAND, TOOLS_CATALOG } from "./catalog.js";

const FALLBACK_ORIGIN = "https://tooldrawer.app";
const GITHUB_URL = "https://github.com/r3dbars/tooldrawer";
const MCP_NAME = "tooldrawer";
const CLAUDE_CONNECTORS_URL = "https://claude.ai/settings/connectors";
const CHATGPT_CONNECTORS_URL = "https://chatgpt.com/#settings/Connectors";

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

// "Your AI is the brain. ToolDrawer is the hands." -> two lines, last two words get the accent.
function sloganParts(slogan) {
  const m = /^(.+?[.!?])\s+(.+)$/.exec(slogan);
  if (!m) return { first: slogan, lead: "", tail: "" };
  const words = m[2].split(" ");
  const tail = words.splice(-2).join(" ");
  return { first: m[1], lead: words.join(" "), tail };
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

const ARROW = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`;
const OUT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 16 16 8M9.5 8H16v6.5"/></svg>`;
const PLUS = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`;
const MAG = `<svg class="mag" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>`;
const CLOSE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`;
const DROP = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M4.5 17.5v1A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5v-1"/></svg>`;
const SPARK = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5c.6 4.6 3.3 7.4 8 8.5-4.7 1.1-7.4 3.9-8 8.5-.6-4.6-3.3-7.4-8-8.5 4.7-1.1 7.4-3.9 8-8.5z" fill="#faf8f4"/></svg>`;
const PLAY = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6.8v10.4c0 .6.7 1 1.2.7l8.2-5.2a.8.8 0 0 0 0-1.4l-8.2-5.2c-.5-.3-1.2.1-1.2.7z" fill="#fff"/></svg>`;

const ART_BRAIN = `<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M20 12h24a12 12 0 0 1 12 12v8a12 12 0 0 1-12 12H30l-12 10 3-10h-1A12 12 0 0 1 8 32v-8a12 12 0 0 1 12-12z" fill="#fff" stroke="#161513" stroke-width="2.5" stroke-linejoin="round"/><circle cx="23" cy="28" r="3.2" fill="#161513"/><circle cx="32" cy="28" r="3.2" fill="#161513"/><circle cx="41" cy="28" r="3.2" fill="${ACCENT}"/></svg>`;
const ART_DEVICE = `<svg viewBox="0 0 64 64" aria-hidden="true"><rect x="11" y="13" width="42" height="29" rx="4.5" fill="#161513"/><rect x="15" y="17" width="34" height="21" rx="2.5" fill="#24221f"/><path d="M21 27.5v0M25 25v5M29 22.5v10M33 25.5v4M37 23v9M41 26v3" stroke="${ACCENT}" stroke-width="2.2" stroke-linecap="round"/><circle cx="45.5" cy="20.5" r="1.8" fill="#3ddc84"/><path d="M5 46h54l-3.5 5.5h-47z" fill="#fff" stroke="#161513" stroke-width="2.5" stroke-linejoin="round"/></svg>`;

// ---------- Pieces ----------

function searchText(t) {
  return [t.id, t.name, t.fullName, t.category, t.model, t.tagline, t.description, t.mcpToolName || "", ...t.tags]
    .join(" ")
    .toLowerCase();
}

function liveCard(t) {
  const isTranscribe = t.id === "transcribe";
  return `<a class="tool live" href="${esc(t.path)}" data-tool-card data-tool="${esc(t.id)}" data-status="live" data-cat="${esc(t.category.toLowerCase())}" data-search="${esc(searchText(t))}" aria-label="Open ${esc(t.fullName)}">
  <div class="tool-top">
    <span class="tile">${TOOL_ICONS[t.id] || ""}</span>
    <span class="ready"><span class="led pulse" aria-hidden="true"></span>Ready</span>
  </div>
  <h3>${esc(t.name)} <small>${esc(t.fullName)}</small></h3>
  <p>${esc(t.tagline)}</p>
  ${
    isTranscribe
      ? `<div class="drop-hint">${DROP}<span>Drop an audio file here to jump straight into Transcribe.</span></div>`
      : `<div class="say"><span>Try asking</span>&ldquo;${esc(t.examplePrompt)}&rdquo;</div>`
  }
  <div class="tool-foot">
    <span class="spec">${esc(t.model)} &middot; ${esc(t.size)}</span>
    <span class="open">Open ${ARROW}</span>
  </div>
</a>`;
}

function soonCard(t) {
  return `<article class="tool soon" data-tool-card data-tool="${esc(t.id)}" data-status="soon" data-cat="${esc(t.category.toLowerCase())}" data-search="${esc(searchText(t))}">
  <div class="tool-top">
    <span class="tile">${TOOL_ICONS[t.id] || ""}</span>
    <span class="next">Next</span>
  </div>
  <h3>${esc(t.fullName)}</h3>
  <p>${esc(t.tagline)}</p>
  <div class="tool-foot"><span class="spec">${esc(t.model)} &middot; ${esc(t.size)}</span><span class="cat">${esc(t.category)}</span></div>
</article>`;
}

function waveBars(count) {
  let out = "";
  for (let i = 0; i < count; i += 1) {
    const h = 18 + Math.round(78 * Math.abs(Math.sin(i * 1.73) * Math.cos(i * 0.41)));
    out += `<i style="height:${h}%"></i>`;
  }
  return out;
}

// ---------- Styles ----------

const CSS = `
:root{
  --paper:#faf8f4;--card:#ffffff;--ink:#161513;--ink-2:#2b2925;--mute:#6b675f;--faint:#99948a;
  --line:#ebe6dc;--line-2:#ddd6c8;--tray:#f3eee5;--signal:#f2542d;--signal-ink:#c4401d;--led:#1c8552;--gadget:#151513;
  --sans:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Inter,Roboto,"Helvetica Neue",Arial,sans-serif;
  --serif:"Iowan Old Style","Charter","Palatino Linotype",Palatino,Georgia,serif;
  --mono:ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace;
  --ease:cubic-bezier(.2,.8,.2,1);
}
*,*::before,*::after{box-sizing:border-box}
[hidden]{display:none!important}
html{scroll-behavior:smooth;-webkit-text-size-adjust:100%;background:var(--paper)}
html.modal-open{overflow:hidden}
body{margin:0;background:var(--paper);color:var(--ink);font:400 16px/1.55 var(--sans);-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;overflow-x:hidden}
a{color:inherit}
button{font-family:inherit}
::selection{background:rgba(242,84,45,.22)}
:focus-visible{outline:2px solid var(--signal);outline-offset:3px}
.wrap{width:100%;max-width:1120px;margin:0 auto;padding:0 20px}
.sr{position:absolute!important;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
section[id]{scroll-margin-top:76px}

/* Header */
.top{position:sticky;top:0;z-index:40;background:rgba(250,248,244,.84);-webkit-backdrop-filter:saturate(1.4) blur(14px);backdrop-filter:saturate(1.4) blur(14px);border-bottom:1px solid transparent;transition:border-color .2s}
.top.scrolled{border-bottom-color:var(--line)}
.top-in{display:flex;align-items:center;gap:12px;height:64px}
.brand{display:inline-flex;align-items:center;gap:10px;text-decoration:none;font-weight:700;font-size:17px;letter-spacing:-.025em;color:var(--ink)}
.brand svg{width:28px;height:28px;flex:none;transition:transform .25s var(--ease)}
.brand:hover svg{transform:rotate(-6deg) translateY(-1px)}
.nav{margin-left:auto;display:flex;align-items:center;gap:2px}
.lnk{padding:8px 12px;border-radius:10px;color:var(--mute);text-decoration:none;font-size:14.5px;font-weight:550;transition:color .15s,background .15s}
.lnk:hover{color:var(--ink);background:rgba(22,21,19,.05)}
.nav .btn{margin-left:8px}

/* Buttons */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:9px;height:46px;padding:0 18px;border-radius:13px;border:0;font:650 15px/1 var(--sans);letter-spacing:-.01em;text-decoration:none;cursor:pointer;white-space:nowrap;transition:transform .16s var(--ease),box-shadow .16s var(--ease),background .16s,filter .16s}
.btn svg{width:17px;height:17px;flex:none}
.btn:active{transform:translateY(1px) scale(.985)}
.btn-ink{background:var(--ink);color:#fbf9f5;box-shadow:inset 0 1px 0 rgba(255,255,255,.14),0 1px 0 rgba(0,0,0,.2),0 8px 18px -10px rgba(22,21,19,.6)}
.btn-ink:hover{background:#25231f;transform:translateY(-1px)}
.btn-signal{background:var(--signal);color:#fff;box-shadow:inset 0 1px 0 rgba(255,255,255,.3),inset 0 -2px 0 rgba(0,0,0,.12),0 10px 22px -12px rgba(242,84,45,.85)}
.btn-signal:hover{filter:brightness(1.05);transform:translateY(-1px)}
.btn-paper{background:var(--card);color:var(--ink);box-shadow:inset 0 0 0 1px var(--line-2),0 1px 2px rgba(22,21,19,.06)}
.btn-paper:hover{box-shadow:inset 0 0 0 1px #cbc3b3,0 8px 18px -12px rgba(22,21,19,.3);transform:translateY(-1px)}
.btn-sm{height:38px;padding:0 14px;font-size:14px;border-radius:11px}
.btn-sm svg{width:15px;height:15px}
.short{display:none}

/* Hero */
.hero{position:relative;padding:48px 0 56px;overflow:hidden}
.hero::before{content:"";position:absolute;inset:0;pointer-events:none;background-image:radial-gradient(rgba(22,21,19,.1) 1px,transparent 1.4px);background-size:22px 22px;-webkit-mask-image:radial-gradient(70% 70% at 72% 38%,#000 15%,transparent 72%);mask-image:radial-gradient(70% 70% at 72% 38%,#000 15%,transparent 72%)}
.hero-grid{position:relative;display:grid;align-items:start}
.hero-visual{margin-top:52px}
.pill{display:inline-flex;align-items:center;gap:9px;padding:7px 13px 7px 11px;border-radius:999px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line),0 1px 2px rgba(22,21,19,.04);font:600 12.5px/1 var(--mono);color:var(--ink-2)}
.led{display:inline-block;flex:none;width:8px;height:8px;border-radius:50%;background:var(--led);box-shadow:0 0 0 3px rgba(28,133,82,.15)}
.led.pulse{animation:pulse 2.6s ease-in-out infinite}
h1{margin:22px 0 0;font-size:clamp(40px,7.2vw,82px);line-height:.98;letter-spacing:-.048em;font-weight:780;text-wrap:balance}
h1 .h1-b{display:block}
h1 em,h2 em,.foot-slogan em{font-family:var(--serif);font-style:italic;font-weight:500;letter-spacing:-.02em}
h1 em{color:var(--signal)}
.lead{margin:22px 0 0;max-width:33em;font-size:clamp(17px,1.55vw,19.5px);line-height:1.55;color:var(--mute);text-wrap:pretty}
.lead b{color:var(--ink);font-weight:620}
.actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:30px}
.actions .btn{height:54px;padding:0 24px;font-size:16px;border-radius:15px}
.works{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;margin:22px 0 0;font-size:14px;color:var(--faint)}
.works a{color:var(--mute);text-underline-offset:3px;text-decoration-color:var(--line-2)}
.works a:hover{color:var(--ink);text-decoration-color:var(--signal)}

/* Hero chat mock */
.hero-visual{position:relative;padding:0 4px 46px}
.chat{position:relative;max-width:470px;margin:0 auto;background:var(--card);border-radius:26px;padding:14px 14px 16px;transform:rotate(-.8deg);box-shadow:0 0 0 1px var(--line),0 34px 60px -34px rgba(22,21,19,.42),0 14px 26px -18px rgba(22,21,19,.2)}
.chat-bar{display:flex;align-items:center;gap:10px;padding:2px 4px 12px;margin-bottom:14px;border-bottom:1px solid var(--line)}
.dots{display:flex;gap:6px}
.dots i{width:10px;height:10px;border-radius:50%;background:#e8e2d7}
.chat-title{font:600 12px/1 var(--mono);color:var(--faint)}
.msg{max-width:88%;font-size:15px;line-height:1.45;opacity:0;animation:rise .55s var(--ease) forwards}
.msg.me{margin-left:auto;width:fit-content;padding:11px 14px;border-radius:17px 17px 6px 17px;background:var(--tray);color:var(--ink);animation-delay:.2s}
.msg.ai{display:flex;gap:10px;align-items:flex-start;margin-top:14px;padding:0 4px;color:var(--ink-2);animation-delay:.75s}
.ai-mark{flex:none;width:24px;height:24px;border-radius:8px;background:var(--ink);display:grid;place-items:center}
.ai-mark svg{width:15px;height:15px}
.chip{display:inline-flex;align-items:center;gap:6px;margin-top:7px;padding:5px 8px;border-radius:8px;background:rgba(242,84,45,.09);color:var(--signal-ink);font:600 12px/1 var(--mono)}
.gadget{margin:14px 2px 0;padding:14px 16px 13px;border-radius:19px;color:#efece6;background:linear-gradient(180deg,#1d1c1a,#121211);box-shadow:inset 0 1px 0 rgba(255,255,255,.08),inset 0 0 0 1px rgba(255,255,255,.04),0 16px 30px -18px rgba(0,0,0,.7);opacity:0;animation:rise .6s var(--ease) 1.2s forwards}
.g-top{display:flex;justify-content:space-between;align-items:center;font:600 10.5px/1 var(--mono);letter-spacing:.13em;color:#a29d93}
.g-led{display:inline-flex;align-items:center;gap:6px;color:#7fd49a}
.g-led i{width:6px;height:6px;border-radius:50%;background:#3ddc84;box-shadow:0 0 8px rgba(61,220,132,.75)}
.g-body{display:flex;align-items:center;gap:14px;margin:14px 0 12px}
.g-play{flex:none;width:44px;height:44px;border-radius:50%;background:var(--signal);display:grid;place-items:center;box-shadow:inset 0 1px 0 rgba(255,255,255,.3),inset 0 -2px 0 rgba(0,0,0,.18),0 5px 14px -5px rgba(242,84,45,.8)}
.g-play svg{width:22px;height:22px}
.wave{position:relative;flex:1;height:42px}
.bars{position:absolute;inset:0;display:flex;align-items:center;gap:3px}
.bars i{flex:1;min-width:2px;border-radius:3px;background:#3b3934}
.bars.fill{clip-path:inset(0 100% 0 0);animation:play 7s linear 1.6s infinite}
.bars.fill i{background:var(--signal)}
.g-foot{display:flex;justify-content:space-between;gap:10px;font:500 11px/1 var(--mono);color:#8c877e}
.g-foot b{color:#7fd49a;font-weight:600}
.note{position:absolute;right:6px;bottom:0;max-width:200px;padding:11px 14px;border-radius:3px;background:#fff4c2;color:#4a4231;font:italic 500 14.5px/1.3 var(--serif);transform:rotate(3.5deg);box-shadow:0 10px 20px -12px rgba(22,21,19,.45);opacity:0;animation:rise .6s var(--ease) 1.8s forwards}

/* Sections */
.section{padding:64px 0}
.kicker{display:inline-flex;align-items:center;gap:9px;margin:0;font:650 12px/1 var(--mono);letter-spacing:.13em;text-transform:uppercase;color:var(--signal)}
.kicker::before{content:"";width:16px;height:2px;border-radius:2px;background:currentColor}
h2{margin:14px 0 0;font-size:clamp(31px,4.4vw,50px);line-height:1.03;letter-spacing:-.038em;font-weight:760;text-wrap:balance}
.sec-lead{margin:14px 0 0;max-width:36em;color:var(--mute);font-size:17px;text-wrap:pretty}

/* Brain + hands */
.beats{display:grid;gap:18px;margin-top:40px}
.beat{position:relative;padding:24px;border-radius:22px;background:var(--card);box-shadow:0 0 0 1px var(--line),0 1px 2px rgba(22,21,19,.04)}
.beat-n{font:650 12px/1 var(--mono);letter-spacing:.1em;color:var(--faint)}
.beat-art{height:72px;display:flex;align-items:center;margin:14px 0 16px}
.beat-art svg{width:64px;height:64px}
.beat h3{margin:0;font-size:21px;letter-spacing:-.025em;font-weight:700}
.beat h3 small{display:block;margin-top:5px;font:500 12.5px/1.2 var(--mono);letter-spacing:0;color:var(--faint)}
.beat p{margin:9px 0 0;color:var(--mute);font-size:15.5px;text-wrap:pretty}
.bubble{display:inline-block;margin-top:16px;padding:10px 13px;border-radius:15px 15px 15px 5px;background:var(--tray);font-size:14px;line-height:1.4;color:var(--ink-2)}
.zero{display:inline-flex;align-items:center;gap:8px;margin-top:16px;padding:8px 12px;border-radius:999px;background:rgba(28,133,82,.08);color:var(--led);font:650 12.5px/1 var(--mono)}
.beat:not(:first-child)::before{content:"";position:absolute;left:46px;top:-18px;height:18px;border-left:2px dashed var(--line-2)}
.beat:not(:first-child)::after{content:"";position:absolute;left:43px;top:-18px;width:8px;height:8px;border-radius:50%;background:var(--signal);animation:dropY 2.4s var(--ease) infinite}
.beat:nth-child(3)::after{animation-delay:1.2s}
.beat-drawer svg{width:62px;height:62px;transition:transform .35s var(--ease)}
.beat:hover .beat-drawer svg{transform:translateY(-3px) rotate(-4deg)}

/* Drawer */
.drawer-head{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:18px}
.count{display:inline-flex;align-items:center;gap:10px;padding:9px 14px;border-radius:999px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line);font:600 13px/1 var(--mono);color:var(--mute)}
.count b{color:var(--ink);font-weight:700}
.count .sep{color:var(--line-2)}
.tray{position:relative;margin-top:28px;padding:34px 14px 20px;border-radius:30px;background:var(--tray);box-shadow:inset 0 2px 0 rgba(255,255,255,.75),inset 0 0 0 1px rgba(22,21,19,.05),inset 0 22px 34px -28px rgba(22,21,19,.3)}
.tray::before{content:"";position:absolute;top:13px;left:50%;width:58px;height:6px;margin-left:-29px;border-radius:6px;background:#d6cebf;box-shadow:inset 0 1px 1px rgba(22,21,19,.15)}
.toolbar{display:flex;flex-direction:column;gap:12px}
.search{position:relative;flex:1;max-width:440px}
.search input{width:100%;height:50px;padding:0 70px 0 44px;border:0;border-radius:15px;background:var(--card);color:var(--ink);font:500 16px/1 var(--sans);outline:none;-webkit-appearance:none;appearance:none;box-shadow:inset 0 0 0 1px var(--line-2),0 1px 2px rgba(22,21,19,.05);transition:box-shadow .15s}
.search input::placeholder{color:var(--faint)}
.search input:focus{box-shadow:inset 0 0 0 2px var(--ink),0 0 0 5px rgba(242,84,45,.14)}
.search input::-webkit-search-cancel-button{-webkit-appearance:none;appearance:none}
.search .mag{position:absolute;left:15px;top:50%;width:18px;height:18px;margin-top:-9px;color:var(--faint);pointer-events:none}
.kbd{position:absolute;right:11px;top:50%;transform:translateY(-50%);padding:6px 8px;border-radius:8px;background:var(--paper);box-shadow:inset 0 0 0 1px var(--line-2),0 1px 0 var(--line-2);font:650 12px/1 var(--mono);color:var(--mute);pointer-events:none}
.pills{display:flex;gap:8px;overflow-x:auto;padding:3px;margin:-3px;scrollbar-width:none;-webkit-overflow-scrolling:touch}
.pills::-webkit-scrollbar{display:none}
.pill-btn{flex:none;display:inline-flex;align-items:center;gap:7px;height:40px;padding:0 15px;border:0;border-radius:999px;background:transparent;color:var(--mute);font:620 14px/1 var(--sans);cursor:pointer;box-shadow:inset 0 0 0 1px var(--line-2);transition:background .15s,color .15s,transform .12s}
.pill-btn span{font:600 11.5px/1 var(--mono);color:var(--faint)}
.pill-btn:hover{color:var(--ink);background:rgba(255,255,255,.75)}
.pill-btn:active{transform:scale(.97)}
.pill-btn[aria-pressed="true"]{background:var(--ink);color:#fbf9f5;box-shadow:inset 0 1px 0 rgba(255,255,255,.12),0 4px 10px -6px rgba(22,21,19,.6)}
.pill-btn[aria-pressed="true"] span{color:#b5afa4}
.group-label{display:flex;align-items:center;gap:12px;margin:28px 0 14px;font:650 12px/1 var(--mono);letter-spacing:.11em;text-transform:uppercase;color:var(--mute)}
.group-label::after{content:"";flex:1;height:1px;background:var(--line-2)}
.grid-live{display:grid;gap:14px}
.grid-soon{display:grid;gap:12px}
.tool{position:relative;display:flex;flex-direction:column;border-radius:22px;text-decoration:none;color:inherit}
.tool.live{padding:22px;background:var(--card);box-shadow:0 0 0 1px var(--line),0 14px 30px -22px rgba(22,21,19,.35);transition:transform .22s var(--ease),box-shadow .22s var(--ease)}
.tool.live:hover{transform:translateY(-3px);box-shadow:0 0 0 1px var(--line-2),0 26px 44px -26px rgba(22,21,19,.45)}
.tool.live:active{transform:translateY(-1px)}
.tool-top{display:flex;align-items:center;justify-content:space-between;gap:10px}
.tile{flex:none;width:54px;height:54px;border-radius:16px;display:grid;place-items:center;color:#f3efe7;background:linear-gradient(180deg,#23221f,#131312);box-shadow:inset 0 1px 0 rgba(255,255,255,.1),inset 0 0 0 1px rgba(255,255,255,.03),0 8px 16px -10px rgba(0,0,0,.7)}
.tile svg{width:27px;height:27px}
.tool.live:hover .tile{animation:wiggle .5s var(--ease)}
.ready{display:inline-flex;align-items:center;gap:8px;padding:7px 11px;border-radius:999px;background:rgba(28,133,82,.08);color:var(--led);font:650 12px/1 var(--mono)}
.ready .led{width:7px;height:7px}
.tool h3{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px;margin:18px 0 0;font-size:25px;line-height:1.1;letter-spacing:-.03em;font-weight:740}
.tool h3 small{font:500 12.5px/1 var(--mono);letter-spacing:0;color:var(--faint)}
.tool p{margin:8px 0 0;color:var(--mute);font-size:15.5px;line-height:1.5;text-wrap:pretty}
.say{margin-top:16px;padding:10px 12px;border-radius:12px;background:var(--paper);font-size:14px;line-height:1.4;color:var(--ink-2)}
.say span{display:block;margin-bottom:4px;font:600 10.5px/1 var(--mono);letter-spacing:.1em;text-transform:uppercase;color:var(--faint)}
.drop-hint{display:flex;align-items:center;gap:10px;margin-top:16px;padding:11px 12px;border-radius:12px;border:1.5px dashed var(--line-2);font-size:14px;line-height:1.35;color:var(--mute);transition:border-color .15s,background .15s,color .15s}
.drop-hint svg{flex:none;width:18px;height:18px;color:var(--signal)}
.tool-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:auto;padding-top:20px}
.spec{font:500 12.5px/1.25 var(--mono);color:var(--faint)}
.open{display:inline-flex;align-items:center;gap:6px;font-size:15px;font-weight:680;color:var(--ink);transition:color .15s}
.open svg{width:17px;height:17px;transition:transform .22s var(--ease)}
.tool.live:hover .open{color:var(--signal-ink)}
.tool.live:hover .open svg{transform:translateX(4px)}
.tool.soon{padding:18px;border:1.5px dashed var(--line-2);background:rgba(255,255,255,.4)}
.tool.soon .tile{width:42px;height:42px;border-radius:13px;background:transparent;color:#8f8a80;box-shadow:inset 0 0 0 1.5px var(--line-2)}
.tool.soon .tile svg{width:21px;height:21px}
.tool.soon .ac{opacity:.75}
.tool.soon h3{margin-top:14px;font-size:17.5px;font-weight:660;letter-spacing:-.02em;color:var(--ink-2)}
.tool.soon p{font-size:14.5px}
.tool.soon .tool-foot{padding-top:14px}
.cat{font:600 11px/1 var(--mono);letter-spacing:.08em;text-transform:uppercase;color:var(--faint)}
.next{padding:6px 9px;border-radius:999px;background:rgba(242,84,45,.08);box-shadow:inset 0 0 0 1px rgba(242,84,45,.22);color:var(--signal-ink);font:700 11px/1 var(--mono);letter-spacing:.09em;text-transform:uppercase}
html.is-dragging .tool[data-tool="transcribe"]{transform:translateY(-3px);box-shadow:0 0 0 2px var(--signal),0 26px 44px -26px rgba(242,84,45,.55)}
html.is-dragging .tool[data-tool="transcribe"] .drop-hint{border-color:var(--signal);background:rgba(242,84,45,.06);color:var(--signal-ink)}
.why-small{margin-top:16px;border-radius:16px;background:rgba(255,255,255,.55);box-shadow:inset 0 0 0 1px var(--line)}
.why-small summary{display:flex;align-items:center;gap:10px;padding:14px 16px;cursor:pointer;list-style:none;font-weight:620;font-size:15px}
.why-small summary::-webkit-details-marker{display:none}
.why-small summary::before{content:"+";display:grid;place-items:center;width:22px;height:22px;border-radius:7px;background:var(--ink);color:#fff;font:700 15px/1 var(--mono);transition:transform .2s var(--ease)}
.why-small[open] summary::before{transform:rotate(45deg)}
.why-small div{padding:0 16px 16px 48px;color:var(--mute);font-size:15px}
.why-small p{margin:0 0 8px}
.why-small a{color:var(--ink);text-underline-offset:3px;text-decoration-color:var(--signal)}
.empty{padding:34px 16px 18px;text-align:center;color:var(--mute)}
.empty b{display:block;margin-bottom:6px;font-size:18px;color:var(--ink);letter-spacing:-.015em}
.empty a{color:var(--ink);text-underline-offset:3px;text-decoration-color:var(--signal)}
.drawer-status{min-height:1px;margin:14px 2px 0;font:500 12.5px/1 var(--mono);color:var(--faint)}

/* Why local */
.why{display:grid;gap:12px;margin-top:36px}
.why-item{padding:24px;border-radius:22px;background:var(--card);box-shadow:0 0 0 1px var(--line)}
.why-big{font-size:46px;line-height:1;font-weight:790;letter-spacing:-.05em}
.why-big em{font-family:var(--serif);font-style:italic;font-weight:500;color:var(--signal);letter-spacing:-.02em}
.why-item h3{margin:14px 0 0;font-size:18px;letter-spacing:-.02em;font-weight:680}
.why-item p{margin:6px 0 0;color:var(--mute);font-size:15.5px;text-wrap:pretty}

/* Footer */
.foot{margin-top:24px;padding:56px 0 40px;border-top:1px solid var(--line)}
.foot-cta{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:24px}
.foot-slogan{margin:0;font-size:clamp(28px,4vw,44px);line-height:1.04;letter-spacing:-.04em;font-weight:760}
.foot-slogan em{color:var(--signal)}
.foot-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:18px;margin-top:44px;padding-top:22px;border-top:1px solid var(--line)}
.foot-links{display:flex;flex-wrap:wrap;gap:4px 18px}
.foot-links a{color:var(--mute);text-decoration:none;font-size:14.5px;font-weight:520}
.foot-links a:hover{color:var(--ink)}
.fine{margin:16px 0 0;font:500 12.5px/1.5 var(--mono);color:var(--faint)}

/* Modal */
.modal{position:fixed;inset:0;z-index:100;display:flex;align-items:flex-end;justify-content:center}
.scrim{position:absolute;inset:0;background:rgba(22,21,19,.42);-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px);opacity:0;transition:opacity .24s}
.sheet{position:relative;width:100%;max-width:560px;max-height:92vh;max-height:92dvh;overflow:auto;overscroll-behavior:contain;padding:10px 18px calc(22px + env(safe-area-inset-bottom));border-radius:26px 26px 0 0;background:var(--paper);box-shadow:0 -24px 60px -24px rgba(0,0,0,.4);transform:translateY(100%);transition:transform .32s var(--ease)}
.modal.is-open .scrim{opacity:1}
.modal.is-open .sheet{transform:none;opacity:1}
.grip{width:42px;height:5px;margin:4px auto 14px;border-radius:5px;background:var(--line-2)}
.sheet-head{display:flex;align-items:flex-start;gap:12px}
.sheet-head h2{margin:10px 0 0;font-size:27px;letter-spacing:-.035em}
.sheet-head p{margin:6px 0 0;color:var(--mute);font-size:15px}
.sheet-head .kicker{color:var(--signal)}
.x{flex:none;margin-left:auto;width:40px;height:40px;border:0;border-radius:12px;display:grid;place-items:center;background:var(--card);color:var(--ink);cursor:pointer;box-shadow:inset 0 0 0 1px var(--line-2)}
.x svg{width:18px;height:18px}
.x:hover{background:var(--tray)}
.url{display:flex;align-items:center;gap:8px;margin-top:18px;padding:6px 6px 6px 14px;border-radius:15px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line-2)}
.url .led{width:7px;height:7px}
.url code{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:650 14px/1.2 var(--mono)}
.copy{flex:none;height:36px;padding:0 13px;border:0;border-radius:10px;background:var(--ink);color:#fbf9f5;font:650 13.5px/1 var(--sans);cursor:pointer;transition:background .15s,transform .12s}
.copy:active{transform:scale(.96)}
.copy.copied{background:var(--led)!important;color:#fff!important}
.tabs{display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-top:18px;padding:4px;border-radius:15px;background:var(--tray)}
.tab{height:42px;border:0;border-radius:11px;background:transparent;color:var(--mute);font:650 15px/1 var(--sans);cursor:pointer;transition:background .15s,color .15s}
.tab[aria-selected="true"]{background:var(--card);color:var(--ink);box-shadow:0 0 0 1px var(--line),0 2px 6px -3px rgba(22,21,19,.2)}
.steps{display:grid;gap:8px;margin:10px 0 0;padding:0;list-style:none}
.step{display:flex;align-items:center;gap:12px;padding:12px;border-radius:15px;background:var(--card);box-shadow:0 0 0 1px var(--line)}
.step-n{flex:none;width:28px;height:28px;border-radius:50%;display:grid;place-items:center;background:var(--tray);font:700 13px/1 var(--mono);transition:background .2s,color .2s}
.step.done .step-n{background:var(--led);color:#fff}
.step-tx{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.step-tx b{font-size:15px;font-weight:650}
.step-tx span{font-size:13.5px;line-height:1.4;color:var(--mute)}
.step .btn{height:36px;padding:0 12px;font-size:13.5px;border-radius:10px}
.step .btn svg{width:14px;height:14px}
.sub{margin:22px 0 10px;font:650 11.5px/1 var(--mono);letter-spacing:.11em;text-transform:uppercase;color:var(--mute)}
.apps{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.app{display:flex;flex-direction:column;align-items:center;gap:8px;padding:14px 6px 12px;border-radius:15px;background:var(--card);text-decoration:none;font-size:14px;font-weight:650;box-shadow:0 0 0 1px var(--line);transition:transform .15s var(--ease),box-shadow .15s}
.app:hover{transform:translateY(-2px);box-shadow:0 0 0 1px var(--line-2),0 12px 22px -16px rgba(22,21,19,.4)}
.app-ic{width:36px;height:36px;border-radius:11px;display:grid;place-items:center;background:linear-gradient(180deg,#23221f,#131312);color:#f3efe7;font:700 12.5px/1 var(--mono);box-shadow:inset 0 1px 0 rgba(255,255,255,.1)}
.app small{font:500 11px/1 var(--mono);color:var(--faint)}
.cli{display:grid;grid-template-columns:minmax(0,1fr);gap:8px}
.cli-row{display:flex;align-items:center;gap:10px;padding:11px 10px 11px 14px;border-radius:15px;background:var(--gadget);color:#efece6;box-shadow:inset 0 1px 0 rgba(255,255,255,.06)}
.cli-tx{flex:1;min-width:0}
.cli-name{display:block;margin-bottom:6px;font:650 10.5px/1 var(--mono);letter-spacing:.1em;text-transform:uppercase;color:#a29d93}
.cli-row code{display:block;overflow-x:auto;white-space:nowrap;font:500 12.5px/1.4 var(--mono);scrollbar-width:none}
.cli-row code::-webkit-scrollbar{display:none}
.cli-row .copy{background:#2c2b27;color:#efece6;box-shadow:inset 0 1px 0 rgba(255,255,255,.08)}
.cli-row .copy:hover{background:#3a3833}
.sheet-fine{margin:18px 0 0;text-align:center;font-size:13.5px;color:var(--faint)}
.sheet-fine a{color:var(--mute);text-underline-offset:3px}

/* Drag veil + toast */
.drop-veil{position:fixed;inset:12px;z-index:90;display:none;place-items:center;border-radius:30px;border:2px dashed var(--signal);background:rgba(250,248,244,.9);-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px);pointer-events:none;text-align:center}
html.is-dragging .drop-veil{display:grid}
.drop-veil .tile{margin:0 auto 16px;width:64px;height:64px;border-radius:19px}
.drop-veil .tile svg{width:32px;height:32px}
.drop-veil b{display:block;font-size:24px;letter-spacing:-.03em}
.drop-veil span{display:block;margin-top:6px;color:var(--mute);font-size:15px}
.toast{position:fixed;left:50%;bottom:calc(22px + env(safe-area-inset-bottom));z-index:120;padding:12px 16px;border-radius:13px;background:var(--ink);color:#fbf9f5;font-size:14.5px;font-weight:550;box-shadow:0 14px 30px -14px rgba(0,0,0,.5);opacity:0;transform:translate(-50%,16px);transition:opacity .2s,transform .25s var(--ease);pointer-events:none;max-width:calc(100vw - 32px)}
.toast.show{opacity:1;transform:translate(-50%,0)}

@keyframes rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes play{0%{clip-path:inset(0 100% 0 0)}85%{clip-path:inset(0 0 0 0)}100%{clip-path:inset(0 0 0 0)}}
@keyframes pulse{0%,100%{box-shadow:0 0 0 3px rgba(28,133,82,.15)}50%{box-shadow:0 0 0 5px rgba(28,133,82,.06)}}
@keyframes dropY{0%{transform:translateY(-4px);opacity:0}30%{opacity:1}100%{transform:translateY(14px);opacity:0}}
@keyframes slideX{0%{transform:translateX(-4px);opacity:0}30%{opacity:1}100%{transform:translateX(18px);opacity:0}}
@keyframes wiggle{0%,100%{transform:none}30%{transform:rotate(-6deg)}60%{transform:rotate(4deg)}}

@media (max-width:559px){
  .nav .lnk{display:none}
  .long{display:none}.short{display:inline}
  .actions .btn{flex:1 1 auto}
  .why-big{font-size:40px}
  .beat{padding:20px}
  .beat-art{height:54px;margin:10px 0 12px}
  .beat-art svg,.beat-drawer svg{width:50px;height:50px}
}
@media (min-width:560px){
  .grid-soon{grid-template-columns:repeat(2,1fr)}
}
@media (min-width:640px){
  .modal{align-items:center;padding:24px}
  .sheet{padding:24px 26px 26px;border-radius:26px;opacity:0;transform:translateY(14px) scale(.98);transition:transform .26s var(--ease),opacity .2s;box-shadow:0 40px 80px -30px rgba(0,0,0,.45)}
  .grip{display:none}
  .tray{padding:40px 28px 28px}
  .toolbar{flex-direction:row;align-items:center;justify-content:space-between}
}
@media (min-width:760px){
  .grid-live{grid-template-columns:repeat(2,1fr);gap:18px}
  .why{grid-template-columns:repeat(3,1fr);gap:0;border-radius:22px;background:var(--card);box-shadow:0 0 0 1px var(--line)}
  .why-item{background:none;box-shadow:none;border-radius:0;padding:30px 28px}
  .why-item + .why-item{border-left:1px solid var(--line)}
}
@media (min-width:880px){
  .beats{grid-template-columns:repeat(3,1fr);gap:22px}
  .beat:not(:first-child)::before{left:-22px;top:50%;width:22px;height:0;border-left:0;border-top:2px dashed var(--line-2)}
  .beat:not(:first-child)::after{left:-22px;top:calc(50% - 3px);animation-name:slideX}
}
@media (min-width:960px){
  .hero{padding:84px 0 88px}
  .hero-grid{grid-template-columns:1.05fr .95fr;grid-template-areas:"head head" "body visual";column-gap:64px;row-gap:0}
  .hero-head{grid-area:head}
  .hero-body{grid-area:body;padding-top:6px}
  .hero-visual{grid-area:visual;margin-top:22px}
  .section{padding:96px 0}
  .grid-soon{grid-template-columns:repeat(3,1fr)}
}
@media (hover:none){.kbd{display:none}.search input{padding-right:16px}}
@media (prefers-reduced-motion:reduce){
  html{scroll-behavior:auto}
  *,*::before,*::after{animation-duration:.001ms!important;animation-delay:0s!important;animation-iteration-count:1!important;transition-duration:.001ms!important}
  .bars.fill{animation:none!important;clip-path:inset(0 42% 0 0)}
  .beat::after{display:none}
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

  /* Header hairline once you scroll */
  var topEl = byId("top");
  function onScroll() { if (topEl) topEl.classList.toggle("scrolled", (window.scrollY || 0) > 8); }
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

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

  /* Live MCP URL, CLI commands and desktop deep links */
  function b64(obj) { return btoa(JSON.stringify(obj)); }
  var copyMap = { mcp: mcpUrl };
  (cfg.cli || []).forEach(function (c) {
    copyMap[c.id] = String(c.template).split("{name}").join(NAME).split("{url}").join(mcpUrl);
  });
  all("[data-mcp-text]").forEach(function (el) { el.textContent = mcpUrl; });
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
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var ta = doc.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-1000px";
      ta.style.opacity = "0";
      doc.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = doc.execCommand("copy"); } catch (e) {}
      doc.body.removeChild(ta);
      if (ok) resolve(); else reject(new Error("copy failed"));
    });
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
  function focusables() {
    if (!sheet) return [];
    return all('a[href], button:not([disabled]), input, [tabindex]:not([tabindex="-1"])', sheet).filter(function (el) {
      return !closest(el, "[hidden]") && el.getClientRects().length > 0;
    });
  }
  function openModal() {
    if (!modal) return;
    clearTimeout(closeTimer);
    lastFocus = doc.activeElement;
    modal.hidden = false;
    root.classList.add("modal-open");
    void modal.offsetWidth;
    modal.classList.add("is-open");
    var first = sheet.querySelector("[data-autofocus]") || focusables()[0];
    if (first) { try { first.focus({ preventScroll: true }); } catch (e) { first.focus(); } }
  }
  function closeModal() {
    if (!modal || modal.hidden) return;
    modal.classList.remove("is-open");
    root.classList.remove("modal-open");
    closeTimer = setTimeout(function () { modal.hidden = true; }, reduce ? 0 : 280);
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus({ preventScroll: true }); } catch (e) {} }
    if (location.hash === "#add" && history.replaceState) history.replaceState(null, "", location.pathname + location.search);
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
    var copyBtn = closest(e.target, "[data-copy]");
    if (copyBtn) {
      e.preventDefault();
      var key = copyBtn.getAttribute("data-copy");
      var text = copyMap[key];
      if (!text) return;
      copyText(text).then(function () {
        flash(copyBtn);
        if (key === "mcp") all("[data-step-copy]").forEach(function (s) { s.classList.add("done"); });
      }, function () { toast("Copy did not work here. Select the text and copy it by hand."); });
      return;
    }
    if (closest(e.target, "[data-open-add]")) { e.preventDefault(); openModal(); return; }
    if (modal && !modal.hidden && closest(e.target, "[data-close]")) { e.preventDefault(); closeModal(); }
  });

  /* Drawer search and filters */
  var cards = all("[data-tool-card]");
  var search = byId("toolSearch");
  var pills = all("[data-filter]");
  var liveGroup = byId("liveGroup");
  var soonGroup = byId("soonGroup");
  var emptyEl = byId("drawerEmpty");
  var emptyQ = byId("emptyQuery");
  var emptyLink = byId("emptyLink");
  var statusEl = byId("drawerStatus");
  var state = { q: "", cat: "all" };
  function apply() {
    var q = state.q.trim().toLowerCase();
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
    if (emptyQ) emptyQ.textContent = state.q.trim() ? "\u201c" + state.q.trim() + "\u201d" : "that";
    if (emptyLink) emptyLink.href = (cfg.github || "https://github.com/r3dbars/tooldrawer") + "/issues/new?title=" + encodeURIComponent("Tool idea: " + (state.q.trim() || state.cat));
    if (statusEl) {
      var filtered = q || state.cat !== "all";
      statusEl.textContent = filtered && live + soon > 0 ? "Showing " + (live + soon) + " of " + cards.length + " tools" : "";
    }
  }
  if (search) {
    search.addEventListener("input", function () { state.q = search.value; apply(); });
    search.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && search.value) { e.stopPropagation(); search.value = ""; state.q = ""; apply(); }
    });
  }
  pills.forEach(function (p) {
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
    var drawer = byId("drawer");
    if (drawer) drawer.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    setTimeout(function () {
      if (!search) return;
      try { search.focus({ preventScroll: true }); } catch (e) { search.focus(); }
      search.select();
    }, reduce ? 0 : 380);
  }

  doc.addEventListener("keydown", function (e) {
    if (modal && !modal.hidden) {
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
     and /transcribe#handoff picks it up. Nothing is uploaded. */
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
      var req = indexedDB.open("tooldrawer-handoff", 1);
      req.onupgradeneeded = function () { req.result.createObjectStore("files"); };
      req.onerror = function () { reject(req.error); };
      req.onsuccess = function () {
        var db = req.result;
        try {
          var tx = db.transaction("files", "readwrite");
          tx.objectStore("files").put({ file: file, name: file.name, type: file.type, savedAt: Date.now() }, "audio");
          tx.oncomplete = function () { db.close(); resolve(); };
          tx.onerror = function () { db.close(); reject(tx.error); };
        } catch (err) { db.close(); reject(err); }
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
    var go = function () { location.href = "/transcribe#handoff"; };
    var timer = setTimeout(go, 1500);
    stash(file).then(function () { clearTimeout(timer); go(); }, function () { clearTimeout(timer); go(); });
  });
  window.addEventListener("blur", endDrag);

  if (location.hash === "#add") openModal();
})();`;

// ---------- Page ----------

export function renderLandingPage(origin) {
  const site = cleanOrigin(origin);
  const mcpUrl = `${site}/mcp`;
  const links = deepLinks(mcpUrl);
  const live = TOOLS_CATALOG.filter((t) => t.status === "live");
  const soon = TOOLS_CATALOG.filter((t) => t.status !== "live");
  const { first, lead, tail } = sloganParts(BRAND.slogan);
  const faviconHref = `data:image/svg+xml,${encodeURIComponent(BRAND.iconSvg)}`;

  const title = "ToolDrawer | Tiny local AI tools for Claude, ChatGPT, and your browser";
  const description =
    "Give Claude, ChatGPT, or your browser a drawer of tiny AI tools that run 100% on your own device. Read drafts aloud and transcribe audio privately. Free, zero uploads, zero sign-up.";

  const counts = { all: TOOLS_CATALOG.length };
  for (const c of CATEGORIES) counts[c] = TOOLS_CATALOG.filter((t) => t.category === c).length;

  const pills = [
    `<button type="button" class="pill-btn" data-filter="all" aria-pressed="true">All <span>${counts.all}</span></button>`,
    ...CATEGORIES.map(
      (c) =>
        `<button type="button" class="pill-btn" data-filter="${esc(c.toLowerCase())}" aria-pressed="false">${esc(c)} <span>${counts[c]}</span></button>`
    ),
  ].join("");

  const config = {
    mcpName: MCP_NAME,
    fallbackOrigin: FALLBACK_ORIGIN,
    github: GITHUB_URL,
    cli: CLI_COMMANDS.map(({ id, template }) => ({ id, template })),
  };

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: BRAND.name,
    url: `${site}/`,
    description,
    applicationCategory: "UtilitiesApplication",
    operatingSystem: "Any modern web browser",
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  };

  const cliRows = CLI_COMMANDS.map(
    (c) => `<div class="cli-row">
        <div class="cli-tx"><span class="cli-name">${esc(c.name)}</span><code data-cli-text="${esc(c.id)}">${esc(cliText(c.template, mcpUrl))}</code></div>
        <button type="button" class="copy" data-copy="${esc(c.id)}" aria-label="Copy the ${esc(c.name)} command"><span data-label>Copy</span></button>
      </div>`
  ).join("\n      ");

  const hostPanel = (key, name, settingsUrl, where) => `<div data-panel="${key}" role="tabpanel" aria-label="${esc(name)} setup"${key === "claude" ? "" : " hidden"}>
      <ol class="steps">
        <li class="step" data-step-copy>
          <span class="step-n">1</span>
          <div class="step-tx"><b>Copy the URL</b><span>The one just above. No account or key needed.</span></div>
          <button type="button" class="copy" data-copy="mcp"><span data-label>Copy</span></button>
        </li>
        <li class="step">
          <span class="step-n">2</span>
          <div class="step-tx"><b>Paste it in ${esc(name)}</b><span>${esc(where)}</span></div>
          <a class="btn btn-signal" href="${esc(settingsUrl)}" target="_blank" rel="noopener">Open ${OUT}</a>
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
<meta name="theme-color" content="#faf8f4">
<meta name="color-scheme" content="light">
<meta property="og:title" content="${esc(`${BRAND.name}: ${BRAND.slogan}`)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(site)}/">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(BRAND.name)}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${esc(`${BRAND.name}: ${BRAND.slogan}`)}">
<meta name="twitter:description" content="${esc(description)}">
<script type="application/ld+json">${safeJson(jsonLd)}</script>
<style>${CSS}</style>
</head>
<body>

<header class="top" id="top">
  <div class="wrap top-in">
    <a class="brand" href="/" aria-label="${esc(BRAND.name)} home">${BRAND.iconSvg}<span>${esc(BRAND.name)}</span></a>
    <nav class="nav" aria-label="Primary">
      <a class="lnk" href="/docs">Docs</a>
      <a class="lnk" href="/privacy">Privacy</a>
      <a class="btn btn-ink btn-sm" href="/docs" data-open-add>${PLUS}<span class="long">Add to Claude &amp; ChatGPT</span><span class="short">Add to your AI</span></a>
    </nav>
  </div>
</header>

<main>
  <section class="hero" aria-labelledby="heroTitle">
    <div class="wrap hero-grid">
      <div class="hero-head">
        <span class="pill"><span class="led pulse" aria-hidden="true"></span>Free &middot; On-device &middot; Zero uploads</span>
        <h1 id="heroTitle">${esc(first)} <span class="h1-b">${esc(lead)} <em>${esc(tail)}</em></span></h1>
      </div>
      <div class="hero-body">
        <p class="lead">Claude and ChatGPT are great at thinking. ToolDrawer hands them <b>tiny open models that run right on your laptop or phone</b>, so they can read your drafts aloud, transcribe private audio, and more, with zero uploads and zero sign-up.</p>
        <div class="actions">
          <a class="btn btn-signal" href="/voice">Try Voice ${ARROW}</a>
          <a class="btn btn-paper" href="/docs" data-open-add>Add to Claude / ChatGPT</a>
        </div>
        <p class="works"><span>Works in Claude, ChatGPT, Cursor, VS Code, or right here.</span><a href="#drawer">Peek in the drawer</a></p>
      </div>

      <div class="hero-visual" role="img" aria-label="Example: you ask Claude to read a draft out loud. Claude pulls open ToolDrawer, and Kokoro Voice plays it right on your device with zero bytes uploaded.">
        <div class="chat" aria-hidden="true">
          <div class="chat-bar"><span class="dots"><i></i><i></i><i></i></span><span class="chat-title">Your chat</span></div>
          <div class="msg me">Hey Claude, read this draft out loud in a warm voice.</div>
          <div class="msg ai"><span class="ai-mark">${SPARK}</span><div>Sure thing. Pulling open ToolDrawer.<br><span class="chip">read_aloud &middot; Kokoro Voice</span></div></div>
          <div class="gadget">
            <div class="g-top"><span>KOKORO VOICE</span><span class="g-led"><i></i>LOCAL</span></div>
            <div class="g-body">
              <span class="g-play">${PLAY}</span>
              <div class="wave"><div class="bars">${waveBars(34)}</div><div class="bars fill">${waveBars(34)}</div></div>
            </div>
            <div class="g-foot"><span>af_heart &middot; 1.0x</span><span><b>0 bytes</b> uploaded</span></div>
          </div>
        </div>
        <div class="note" aria-hidden="true">Runs on your laptop. Not on ours.</div>
      </div>
    </div>
  </section>

  <section class="section" id="how" aria-labelledby="howTitle">
    <div class="wrap">
      <p class="kicker">How it works</p>
      <h2 id="howTitle">A big brain in the cloud. <em>Small hands on your desk.</em></h2>
      <p class="sec-lead">Your AI does the thinking. When a job needs real hands, it reaches into the drawer and a tiny model does the work on your own device.</p>
      <div class="beats">
        <article class="beat">
          <span class="beat-n">01</span>
          <div class="beat-art">${ART_BRAIN}</div>
          <h3>The brain<small>Claude or ChatGPT</small></h3>
          <p>Great at writing, thinking, and planning. It figures out what you need.</p>
          <span class="bubble">&ldquo;Hey Claude, read this draft out loud.&rdquo;</span>
        </article>
        <article class="beat">
          <span class="beat-n">02</span>
          <div class="beat-art beat-drawer">${BRAND.iconSvg}</div>
          <h3>Pulls open the drawer<small>ToolDrawer picks the tool</small></h3>
          <p>It hands a small, local job to your device: a voice, a transcript, a cutout.</p>
          <span class="bubble">&ldquo;Does ToolDrawer have something to transcribe a voice memo?&rdquo;</span>
        </article>
        <article class="beat">
          <span class="beat-n">03</span>
          <div class="beat-art">${ART_DEVICE}</div>
          <h3>Runs on your device<small>The hands</small></h3>
          <p>A tiny open model caches once in your browser, runs fast for free, and hands the result straight back to chat.</p>
          <span class="zero"><span class="led" aria-hidden="true"></span>0 bytes uploaded</span>
        </article>
      </div>
    </div>
  </section>

  <section class="section" id="drawer" aria-labelledby="drawerTitle">
    <div class="wrap">
      <div class="drawer-head">
        <div>
          <p class="kicker">The drawer</p>
          <h2 id="drawerTitle">Pick a tool. <em>It runs right here.</em></h2>
        </div>
        <span class="count"><span class="led" aria-hidden="true"></span><b>${live.length} ready now</b><span class="sep">&middot;</span>${soon.length} in the workshop</span>
      </div>

      <div class="tray">
        <div class="toolbar">
          <label class="search">
            <span class="sr">Search tools</span>
            ${MAG}
            <input id="toolSearch" type="search" placeholder="Search tools..." autocomplete="off" spellcheck="false" enterkeyhint="search">
            <kbd class="kbd" data-kbd>&#8984;K</kbd>
          </label>
          <div class="pills" role="group" aria-label="Filter by category">${pills}</div>
        </div>
        <p class="drawer-status" id="drawerStatus" aria-live="polite"></p>

        <div id="liveGroup">
          <p class="group-label">Ready now</p>
          <div class="grid-live">
            ${live.map(liveCard).join("\n            ")}
          </div>
        </div>

        <div id="soonGroup">
          <p class="group-label">In the workshop</p>
          <div class="grid-soon">
            ${soon.map(soonCard).join("\n            ")}
          </div>
          <details class="why-small">
            <summary>Why small models?</summary>
            <div>
              <p>Most everyday jobs do not need a giant model in a data center. A 20 to 100 MB specialist can cut out a photo or clean up a recording in seconds, right on your device.</p>
              <p>That means it is free to run, works offline once cached, and your files never leave your hands. Want a tool sooner? <a href="${esc(GITHUB_URL)}/issues" rel="noopener">Tell us on GitHub</a>.</p>
            </div>
          </details>
        </div>

        <div class="empty" id="drawerEmpty" hidden>
          <b>Nothing in the drawer for <span id="emptyQuery">that</span> yet.</b>
          Want it? <a id="emptyLink" href="${esc(GITHUB_URL)}/issues/new" rel="noopener">Suggest a tool on GitHub</a>.
        </div>
      </div>
    </div>
  </section>

  <section class="section" id="why" aria-labelledby="whyTitle">
    <div class="wrap">
      <p class="kicker">Why local</p>
      <h2 id="whyTitle">Free because <em>your device does the work.</em></h2>
      <div class="why">
        <div class="why-item">
          <div class="why-big">0</div>
          <h3>Zero sign-up.</h3>
          <p>No account, no email, no API key. Open a tool and go.</p>
        </div>
        <div class="why-item">
          <div class="why-big">0 <em>bytes</em></div>
          <h3>Zero uploads.</h3>
          <p>Your words and audio stay on your device. We never see them.</p>
        </div>
        <div class="why-item">
          <div class="why-big">$0</div>
          <h3>Free forever, locally.</h3>
          <p>Local mode costs us nothing to run, so it costs you nothing too.</p>
        </div>
      </div>
    </div>
  </section>
</main>

<footer class="foot">
  <div class="wrap">
    <div class="foot-cta">
      <p class="foot-slogan">${esc(first)}<br>${esc(lead)} <em>${esc(tail)}</em></p>
      <a class="btn btn-ink" href="/docs" data-open-add>${PLUS}Add to Claude &amp; ChatGPT</a>
    </div>
    <div class="foot-row">
      <a class="brand" href="/" aria-label="${esc(BRAND.name)} home">${BRAND.iconSvg}<span>${esc(BRAND.name)}</span></a>
      <nav class="foot-links" aria-label="Footer">
        <a href="/voice">Voice</a>
        <a href="/transcribe">Transcribe</a>
        <a href="/docs">Docs</a>
        <a href="/privacy">Privacy</a>
        <a href="/terms">Terms</a>
        <a href="${esc(GITHUB_URL)}" rel="noopener">GitHub</a>
      </nav>
    </div>
    <p class="fine">${esc(BRAND.shortTagline)} Open source under MIT.</p>
  </div>
</footer>

<div class="modal" id="addModal" hidden>
  <div class="scrim" data-close></div>
  <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="addTitle">
    <div class="grip" aria-hidden="true"></div>
    <div class="sheet-head">
      <div>
        <p class="kicker">Connect once</p>
        <h2 id="addTitle">Add ToolDrawer everywhere</h2>
        <p>One URL gives your AI the whole drawer. New tools show up on their own.</p>
      </div>
      <button type="button" class="x" data-close aria-label="Close">${CLOSE}</button>
    </div>

    <div class="url">
      <span class="led" aria-hidden="true"></span>
      <code data-mcp-text>${esc(mcpUrl)}</code>
      <button type="button" class="copy" data-copy="mcp" data-autofocus><span data-label>Copy URL</span></button>
    </div>

    <div class="tabs" role="tablist" aria-label="Chat app">
      <button type="button" class="tab" role="tab" data-host="claude" aria-selected="true">Claude</button>
      <button type="button" class="tab" role="tab" data-host="chatgpt" aria-selected="false" tabindex="-1">ChatGPT</button>
    </div>
    ${hostPanel("claude", "Claude", CLAUDE_CONNECTORS_URL, "Settings, then Connectors, then Add custom connector. Paste and save.")}
    ${hostPanel("chatgpt", "ChatGPT", CHATGPT_CONNECTORS_URL, "Settings, then Connectors, then Create. Turn on Developer mode under Advanced if you do not see it.")}

    <p class="sub">Desktop apps &middot; 1 click</p>
    <div class="apps">
      <a class="app" data-deeplink="cursor" href="${esc(links.cursor)}"><span class="app-ic">Cu</span>Cursor<small>Install</small></a>
      <a class="app" data-deeplink="vscode" href="${esc(links.vscode)}"><span class="app-ic">VS</span>VS Code<small>Install</small></a>
      <a class="app" data-deeplink="lmstudio" href="${esc(links.lmstudio)}"><span class="app-ic">LM</span>LM Studio<small>Install</small></a>
    </div>

    <p class="sub">Command line &middot; copy and paste</p>
    <div class="cli">
      ${cliRows}
    </div>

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
