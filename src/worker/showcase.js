import { iconSvg, wordmarkSvg } from "../brand.js";

const hosts = [
  ["ChatGPT", "openai", "chatgpt"],
  ["Claude", "claude-color", "claude"],
  ["Codex", "codex-color", "code"],
];
const glyph = path => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" aria-hidden="true"><path d="${path}"/></svg>`;
export const navigation = `
<header class="mast">
 <nav class="nav" aria-label="Primary">
  <a class="home-mark" href="/" aria-label="ToolDrawer home">${iconSvg}<span class="catalog-only">${wordmarkSvg}</span></a>
  <span class="demo-label">Demo</span>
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
  <span class="tagline">Give your AI a tool drawer.</span>
  <canvas aria-hidden="true"></canvas>
 </h1>
</section>`;

export const shortcuts = `<div class="hosts" aria-label="Choose your app" role="group">
  ${hosts.map(([name, icon, host]) => `<button type="button" data-setup="${host}" data-app="${name}"><img src="/art/apps/${icon}.svg" alt="" width="26" height="26">${name}${glyph("m9 6 6 6-6 6")}</button>`).join("")}
  <button type="button" data-setup="agents" data-app="Other apps">Other apps ${glyph("m9 6 6 6-6 6")}</button>
</div>`;
