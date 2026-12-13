import { iconSvg, wordmarkSvg } from "../brand.js";

const hosts = [
  ["ChatGPT", "openai", "chatgpt"],
  ["Claude", "claude-color", "claude"],
  ["Codex", "codex-color", "code"],
  ["Grok Bot", "grok", "agents"],
];
const glyph = path => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" aria-hidden="true"><path d="${path}"/></svg>`;
export const navigation = `
<header class="mast">
 <nav class="nav" aria-label="Primary">
  <a class="home-mark" href="/" aria-label="ToolDrawer home">${iconSvg}<span class="catalog-only">${wordmarkSvg}</span></a>
  <a class="catalog-only tour" href="#story" aria-label="Take a tour">Tour</a>
  <button id="sound" type="button" aria-label="Sound effects" title="Turn on sound effects" aria-pressed="false">
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9h4l5-4v14l-5-4H2z"/><path class="muted" d="m16 10 5 5m0-5-5 5"/><path class="audible" d="M15 9q3 3 0 6m3-9q6 6 0 12"/></svg>
  </button>
  <a class="skip" href="#drawer">Skip tour</a>
  <a class="btn catalog-only" href="/docs" data-open-add aria-haspopup="dialog">Add to your AI ${glyph("M12 5v14M5 12h14")}</a>
 </nav>
</header>`;

export const hero = `
<section class="hero" aria-label="ToolDrawer">
 <h1 class="word" aria-label="ToolDrawer">
  ${wordmarkSvg}
  <canvas aria-hidden="true"></canvas>
 </h1>
</section>`;

export const shortcuts = `<div class="hosts" aria-label="Setup shortcuts" role="group">
    ${hosts.map(([name, icon, host]) => `<a data-open-add data-setup="${host}" data-app="${name}" aria-haspopup="dialog" aria-label="Add to ${name}${host==="agents"?" (experimental)":""}" href="/docs"><img src="/art/apps/${icon}.svg" alt="" width="20" height="20">${name}</a>`).join("")}
    <a class="more-agents" data-open-add data-setup="agents" aria-haspopup="dialog" aria-label="More agents" href="/docs">•••</a>
  </div>`;
