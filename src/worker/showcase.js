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
  <div class="catalog-only catalog-links">
    <a href="#drawer">Tools</a>
    <a href="#faq">Q&amp;A</a>
    <a class="tour" href="#story" aria-label="Take a tour">${glyph("M3.5 4v6h6 M3.7 10a8.6 8.6 0 1 1 1.8 7.5")} Tour</a>
  </div>
  <button id="sound" type="button" aria-label="Sound effects" title="Turn on sound effects" aria-pressed="false">
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9h4l5-4v14l-5-4H2z"/><path class="muted" d="m16 10 5 5m0-5-5 5"/><path class="audible" d="M15 9q3 3 0 6m3-9q6 6 0 12"/></svg>
  </button>
  <a class="skip" href="#drawer">Skip tour</a>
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

export const welcome = `
<section class="welcome" aria-label="ToolDrawer home">
  <div class="wrap">
    <div>
      <div class="logo-space" aria-hidden="true">${wordmarkSvg}</div>
      <h1 tabindex="-1">Give your AI a tool drawer.</h1>
    </div>
    <div class="open-drawer">
      <div class="drawer-art" role="group" aria-label="Play with the drawer">
        <canvas aria-hidden="true"></canvas>
        <button type="button" aria-label="Animate photo"></button>
        <button type="button" aria-label="Animate waveform"></button>
        <button type="button" aria-label="Animate spreadsheet"></button>
        <button type="button" aria-label="Nudge drawer"></button>
      </div>
    </div>
  </div>
</section>`;
