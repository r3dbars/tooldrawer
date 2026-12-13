// Run from the repository root with node scripts/render-brand.mjs.
// Use the shared vector artwork for the app icons and the static share card.
import { chromium } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { iconSvg, purple, wordmarkSvg } from "../src/brand.js";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  for (const [path, size, art] of [
    ["public/favicon.png", 96, iconSvg],
    ["public/apple-touch-icon.png", 180, iconSvg],
    ["plugin/assets/tooldrawer.png", 512, iconSvg],
  ]) {
    const data = await page.evaluate(async ({ path, size, art, purple }) => {
      const image = new Image();
      image.src = "data:image/svg+xml," + encodeURIComponent(art);
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (path.includes("apple-touch")) {
        ctx.fillStyle = purple;
        ctx.fillRect(0, 0, size, size);
      }
      ctx.drawImage(image, 0, 0, size, size);
      return canvas.toDataURL().split(",")[1];
    }, { path, size, art, purple });
    writeFileSync(path, Buffer.from(data, "base64"));
  }

  const font = readFileSync("public/fonts/inter.woff2").toString("base64");
  // Keep the social preview independent of the animation’s timing and layout.
  const apps = [["ChatGPT","openai"], ["Claude","claude-color"], ["Codex","codex-color"], ["Grok Bot","grok"]];
  const logos = apps.map(([label, file]) => {
    const data = readFileSync(`public/art/apps/${file}.svg`).toString("base64");
    return `<span><img src="data:image/svg+xml;base64,${data}" width="20" height="20">${label}</span>`;
  });
  const bars = [4,4,4,4,59,67,55,99,100,47,13,24,51,76,60,23,15,25,43,63,66,54,49,56,30,43,46,22,38,70,64,49,39,30,22,15,12,4,4,4,4,4,4,4,4,4,4,4];
  const glyph = path => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="${path}"/></svg>`;
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    @font-face{font-family:Inter;src:url(data:font/woff2;base64,${font});font-weight:100 900}
    body{margin:0;text-align:center;color:#fffaf0;font-family:Inter;background:radial-gradient(ellipse at 46% 22%,#7042fb,${purple} 58%,#4413bb);height:630px}
    .td-wordmark{display:block;width:820px;margin:auto;padding-top:88px}
    p{font:560 26px/1.25 Inter;max-width:24em;letter-spacing:-.045em;text-wrap:balance;margin:36px auto 20px}
    nav,span,header,footer,.wave{display:flex;align-items:center;gap:7px}
    nav{justify-content:center;gap:18px;font-size:15px;font-weight:570;letter-spacing:-.03em;height:44px}
    nav img{filter:brightness(0) invert(1)}
    nav span:nth-child(3) img{filter:none}
    nav b{width:44px;letter-spacing:2px}
    article{margin:36px auto 0;width:558px;background:#fffaf2;color:#231b35;border-radius:34px;padding:24px 28px 30px;box-shadow:0 3px #d9cfe9}
    header{font:820 31px/1 Inter;letter-spacing:-.06em;gap:8px}
    header svg{color:#6027ec;width:26px}
    header svg:last-child{width:23px;margin:0 10px 0 17px}
    header span{margin-left:auto;background:#efe9ff;border-radius:24px;padding:3px;font:690 15px/1 Inter;letter-spacing:-.025em;color:#5023cd;gap:2px}
    header b{width:74px;line-height:44px;border-radius:22px}
    header b:first-child{color:white;background:#5924e6}
    footer{gap:14px;margin-top:16px;text-align:left;font:610 19px/1.2 Inter;letter-spacing:-.045em}
    footer svg{width:30px;padding:20px;border-radius:50%;color:white;background:#fb5219}
    .wave{height:45px;gap:3px;color:#6027ed}
    i{width:4px;background:currentColor;border-radius:4px;min-height:3px}
    time{margin-left:10px;font:650 16px Inter;color:#231b35}
    footer b{margin-left:auto;background:#eee7ff;color:#5324cb;border-radius:14px;width:76px;text-align:center;font:720 16px/48px Inter}
  </style>
  ${wordmarkSvg}
  <p>Make voiceovers, cut out photos and turn receipts into spreadsheets. Right in chat.</p>
  <nav>${logos.join("")}<b>•••</b></nav>
  <article>
    <header>${glyph("M8.7 5.5a3.3 3.3 0 0 1 6.6 0v5a3.3 3.3 0 0 1-6.6 0zM5 10a7 7 0 0 0 14 0M12 17v4M9 21h6")} Voice
      <span><b>Nova</b><b>Heart</b></span>
      ${glyph("M12 3v11m-4.5-4 4.5 4.5 4.5-4.5M4 15v3q0 2 2 2h12q2 0 2-2v-3")}
    </header>
    <footer>
      <svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 4.8a1.5 1.5 0 0 1 2.3-1.3l12 7.2a1.5 1.5 0 0 1 0 2.6l-12 7.2A1.5 1.5 0 0 1 6 19.2Z"/></svg>
      <div>The red kite sailed over the dunes.
        <div class="wave">${bars.map(h => `<i style="height:${h}%"></i>`).join("")}<time>0:03</time></div>
      </div>
      <b>1× ⌄</b>
    </footer>
  </article>`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "public/art/minimal/share.png" });
} finally {
  await browser.close();
}
