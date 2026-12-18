// Run from the repository root with node scripts/render-brand.mjs.
// Use the shared vector artwork for the app icons and the static share card.
import { execFileSync } from "node:child_process";
import { chromium } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { appIconSvg, iconBackground, purple, cream, wordmarkSvg, tagline } from "../src/brand.js";

writeFileSync("public/favicon.svg", appIconSvg + "\n");
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  for (const [path, size, art] of [
    ["public/favicon.png", 96, appIconSvg],
    ["public/apple-touch-icon.png", 180, appIconSvg],
    ["plugin/assets/tooldrawer.png", 512, appIconSvg],
  ]) {
    const data = await page.evaluate(async ({ path, size, art, iconBackground }) => {
      const image = new Image();
      image.src = "data:image/svg+xml," + encodeURIComponent(art);
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (path.includes("apple-touch")) {
        ctx.fillStyle = iconBackground;
        ctx.fillRect(0, 0, size, size);
      }
      ctx.drawImage(image, 0, 0, size, size);
      return canvas.toDataURL().split(",")[1];
    }, { path, size, art, iconBackground });
    writeFileSync(path, Buffer.from(data, "base64"));
  }

  const font = readFileSync("public/fonts/inter.woff2").toString("base64");
  // Use the same drawing function as the website, frozen at the open pose.
  const script = execFileSync("bun", ["build", "src/ui/intro-drawer.js", "--target=browser", "--minify"]);
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    @font-face{font-family:Inter;src:url(data:font/woff2;base64,${font});font-weight:100 900}
    body{margin:0;text-align:center;color:${cream};background:${purple};overflow:hidden}
    .td-wordmark{display:block;width:800px;margin:62px auto 23px}
    p{margin:0;font:600 48px/1.15 Inter;letter-spacing:-.055em}
    canvas{position:absolute;left:50%;top:103px;transform:translateX(-50%);filter:drop-shadow(0 24px 18px #23006052)}
  </style>
  ${wordmarkSvg}
  <p>${tagline}</p>
  <canvas></canvas>`);
  await page.evaluate(async url => {
    const { createDrawer } = await import(url);
    const draw = createDrawer(document.querySelector("canvas").getContext("2d"), 855);
    draw({ size: 4.33, open: 1, stem: 0, compact: 0, time: 1334, waveTime: 1180, angle: 1, flat: 0 });
    await document.fonts.ready;
  }, "data:text/javascript;base64," + script.toString("base64"));
  await page.screenshot({ path: "public/art/minimal/share.jpg", type: "jpeg", quality: 85 });
} finally {
  await browser.close();
}
