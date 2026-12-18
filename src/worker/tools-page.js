import { iconLinks, shareImage, shareImageAlt, siteName } from "../brand.js";
import { websiteApps, websiteIcon } from "../website.js";
import { siteTools } from "./site-tools.js";
import * as build from "./html.generated.js";

const escape = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const featured = Object.keys(websiteApps);
const order = tool => featured.includes(tool.id) ? featured.indexOf(tool.id) : featured.length;
// Built on the first /tools render. The name sort uses ICU collation, whose
// first use costs several milliseconds of Worker startup on every isolate.
let parts;
function pageParts() {
  if (parts) return parts;
  const tools = siteTools.slice()
    .sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
  const cards = tools.map((t, idx) => {
    const name = t.name;
    const imgAttrs = idx >= 6 ? ' loading="lazy" decoding="async" fetchpriority="low"' : ' decoding="async"';
    return `<a class="tool" href="${escape(t.path)}" data-tool="${escape(t.id)}" data-category="${escape(t.category)}"><img width="62" height="62" src="${websiteIcon(t.id)}" alt=""${imgAttrs}><div><h2>${escape(name)}</h2><p>${escape(t.tagline)}</p></div><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" aria-hidden="true"><path d="M5 19 18 6M6 6h12v12"/></svg></a>`;
  }).join("");
  const categories = ["All", ...new Set(tools.map(t => t.category))];
  return parts = {
    cards,
    rankCode: String(build.DESIGN?.rank || "").replaceAll("</script", "<\\/script"),
    toolData: JSON.stringify(siteTools).replaceAll("<", "\\u003c"),
    filters: categories.map(category => `<button type="button" aria-pressed="${category === "All"}">${escape(category)}</button>`).join(""),
  };
}

export function renderToolsPage(origin) {
  const { cards, rankCode, toolData, filters } = pageParts();
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="preload" as="font" href="/fonts/inter.woff2" type="font/woff2" crossorigin fetchpriority="high">
<title>All tools | ToolDrawer</title>
<meta name="description" content="Browse free tools for audio, images, text and privacy. Pick a tool and open it in your browser.">
<link rel="canonical" href="${escape(origin)}/tools">
<meta property="og:image" content="${escape(origin)}${shareImage}">
<meta property="og:image:alt" content="${escape(shareImageAlt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${escape(origin)}${shareImage}">
${iconLinks}
<style>@font-face{font-family:Inter;src:url(/fonts/inter.woff2) format("woff2");font-weight:100 900;font-display:swap}*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;color:#432f62;background:#faf9ff;font:500 16px/1.42 Inter,system-ui,sans-serif;letter-spacing:-.025em}a{color:#501bd4;text-decoration:none}nav,main,footer{width:min(92%,1140px);margin:auto}header{background:#5421e2}nav,footer,.title,.filters{display:flex;align-items:center;justify-content:space-between;gap:16px}nav{min-height:76px}nav a{color:#fffaf0;display:flex;align-items:center;min-height:44px;font-weight:670}nav a:last-child{background:#ff632b;padding:12px 24px;border-radius:28px;box-shadow:0 3px #ab3509}.td-wordmark{width:184px;height:auto}h1,h2,p{margin:0}h1{font-size:clamp(46px,6vw,72px);line-height:1.1;color:#501bd4;font-weight:850;letter-spacing:-.048em}.title{margin:clamp(32px,5vw,72px) 0 30px}label{display:flex;align-items:center;width:min(390px,46%);padding:0 16px;gap:12px;background:#fff;border:1px solid #d3c8ec;border-radius:18px;color:#6133bb}input,button{font:inherit;letter-spacing:inherit;color:inherit}input{width:100%;min-width:0;height:54px;border:0;outline:none;background:transparent}input::placeholder{color:#736588}button{border:0;background:#eee9ff;color:#5421ce;min-height:44px;border-radius:24px;padding:8px 20px;font-weight:665;cursor:pointer}button[aria-pressed=true]{background:#5421e2;color:#fff}:where(a,button):focus-visible,label:focus-within{outline:3px solid #5421e2;outline-offset:4px}nav a:focus-visible{outline-color:#fff}.filters{justify-content:flex-start;flex-wrap:wrap;gap:8px;margin:0 0 26px}output{margin-left:auto;color:#736588;font-size:15px}.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}.tool{position:relative;display:flex;align-items:center;gap:18px;border:1px solid #e6def3;box-shadow:0 3px #ede7f8;border-radius:24px;background:#fff;padding:25px 24px;min-height:154px}.tool img{width:clamp(46px,4.8vw,62px);height:auto;flex:none}.tool svg{position:absolute;top:14px;right:14px;color:#8160d8}h2{font-size:21px;line-height:1.13;letter-spacing:-.045em;font-weight:790;padding-right:9px;text-wrap:balance}.tool p{margin-top:7px;font-size:15px;color:#5b4978;line-height:1.36;text-wrap:pretty}#empty{padding:50px 0;text-align:center}#empty button{margin-top:14px}footer{padding:36px 0 48px;font-weight:660}@media(hover:hover){.tool:hover{border-color:#ab8dff;box-shadow:0 5px #ded1ff;transform:translateY(-2px)}button[aria-pressed=false]:hover{background:#e2d9ff}}@media(prefers-reduced-motion:no-preference){.tool{transition:transform .2s,border-color .2s,box-shadow .2s}}@media(max-width:1000px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:690px){nav{min-height:64px}.td-wordmark{width:clamp(132px,37vw,165px)}nav a:last-child{font-size:14px;padding:9px 16px}.title{display:grid;grid-template-columns:1fr;gap:20px;margin:30px 0 14px}label{width:100%}input{height:48px}.filters{gap:5px;margin-bottom:18px;justify-content:space-between}button{font-size:14px;padding:6px clamp(8px,2.7vw,16px)}output{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}.grid{grid-template-columns:1fr;gap:12px}.tool{padding:19px 22px 19px 16px;min-height:114px;gap:16px;border-radius:20px}.tool img{width:clamp(45px,14vw,62px)}.tool svg{top:12px;right:10px;width:17px}h2{font-size:20px}}@media(max-width:370px){button{font-size:13px;padding:5px 7px}}</style>
</head>
<body id="top">
<header><nav aria-label="Primary"><a href="/" aria-label="ToolDrawer home">${siteName}</a><a href="/#add">Add to your AI</a></nav></header>
<main>
<div class="title"><h1>All tools</h1>
<label hidden><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
<input type="search" autocomplete="off" placeholder="Search tools" aria-label="Search tools" aria-controls="tools" spellcheck="false"></label></div>
<div class="filters" role="group" aria-label="Filter tools" hidden>${filters}<output aria-live="polite"></output></div>
<div id="tools" class="grid">${cards}</div>
<div id="empty" hidden><p>No matching tools.</p><button type="button">Show all tools</button></div>
</main>
<footer><a href="/">← Home</a><a href="/install">Install CLI</a><a href="#top">Back to top ↑</a></footer>
<script type="application/json" id="tool-data">${toolData}</script>
<script>
${rankCode}
const catalog = JSON.parse(document.getElementById('tool-data').textContent);
const input = document.querySelector('input');
const filters = document.querySelector('.filters');
const buttons = [...filters.querySelectorAll('button')];
const grid = document.getElementById('tools');
const cards = [...grid.querySelectorAll('.tool')];
const byId = new Map(cards.map(card => [card.dataset.tool, card]));
const empty = document.querySelector('#empty');
const emptyText = empty.querySelector('p');
function filter(active) {
  const selected = active || filters.querySelector('[aria-pressed=true]');
  for (const button of buttons) button.setAttribute('aria-pressed', String(button === selected));
  const all = selected === buttons[0];
  const query = input.value.trim();
  let order, suggested = false, limit = null;
  if (query) {
    const pool = catalog.filter(t => all || t.category === selected.textContent);
    const found = rank(pool, query, { suggest: true });
    // A job no tool can finish says so, then shows any related tool.
    limit = found.boundary || null;
    suggested = !!found.suggested;
    const shown = limit ? pool.filter(t => limit.instead.includes(t.id)) : found;
    order = shown.map(t => byId.get(t.id)).filter(Boolean);
  } else {
    order = cards.filter(card => all || card.dataset.category === selected.textContent);
  }
  const visible = new Set(order);
  for (const card of cards) card.hidden = !visible.has(card);
  grid.append(...visible, ...cards.filter(card => !visible.has(card)));
  empty.hidden = visible.size !== 0 && !limit;
  emptyText.textContent = limit ? limit.message : 'No matching tools.';
  filters.querySelector('output').textContent = limit ? limit.message : visible.size + (suggested ? ' suggested' : '') + (visible.size === 1 ? ' tool' : ' tools');
}
for (const button of buttons) button.onclick = () => filter(button);
input.oninput = () => filter();
empty.querySelector('button').onclick = () => { input.value = ''; filter(buttons[0]); input.focus(); };
window.addEventListener('pageshow', () => filter());
if (location.hash === '#find') {
  let query = '';
  try {
    const raw = sessionStorage.getItem('td:find');
    sessionStorage.removeItem('td:find');
    const entry = JSON.parse(raw);
    const age = Date.now() - entry?.time;
    if (age >= 0 && age < 30000 && typeof entry.query === 'string') query = entry.query;
  } catch {}
  history.replaceState(history.state, '', location.pathname + location.search);
  input.value = query.slice(0, 200);
}
input.parentElement.hidden = filters.hidden = false;
filter();
window.addEventListener('load', () => {
  for (const img of grid.querySelectorAll('img[loading="lazy"]')) img.loading = 'eager';
}, { once: true });
</script>
</body></html>`;
}
