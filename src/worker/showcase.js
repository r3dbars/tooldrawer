import { tagline, wordmarkSvg } from "../brand.js";

const glyph = path => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" aria-hidden="true"><path d="${path}"/></svg>`;
const chevron = glyph("m9 6 6 6-6 6");
export const navigation = `
<header class="mast">
 <nav class="nav" aria-label="Primary">
  <a class="home-mark catalog-only" href="/" aria-label="ToolDrawer home"><span>${wordmarkSvg}</span></a>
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
  <span class="tagline">${tagline}</span>
  <canvas aria-hidden="true"></canvas>
 </h1>
</section>`;

export const shortcuts = `<div class="hosts" aria-label="Choose your app" role="group">
  <button type="button" data-setup="chatgpt" data-app="ChatGPT"><img src="/art/apps/openai.svg" alt="" width="26" height="26">ChatGPT${chevron}</button><button type="button" data-setup="claude" data-app="Claude"><img src="/art/apps/claude-color.svg" alt="" width="26" height="26">Claude${chevron}</button><button type="button" data-setup="code" data-app="Codex"><img src="/art/apps/codex-color.svg" alt="" width="26" height="26">Codex${chevron}</button>
  <button type="button" data-setup="agents" data-app="Other apps">Other apps ${chevron}</button>
</div>`;

export const welcome = `
<section class="welcome" aria-label="ToolDrawer home">
  <div class="wrap">
    <div>
      <div class="logo-space" aria-hidden="true">${wordmarkSvg}</div>
      <h1 tabindex="-1">${tagline}</h1>
    </div>
    <div class="open-drawer">
      <div class="drawer-art" role="group" aria-label="Play with the drawer">
        <canvas aria-hidden="true"></canvas>
        <button type="button" hidden aria-label="Animate flower"></button>
        <button type="button" hidden aria-label="Animate headphones"></button>
        <button type="button" hidden aria-label="Animate microphone"></button>
        <button type="button" hidden aria-label="Nudge drawer"></button>
      </div>
    </div>
  </div>
</section>`;
