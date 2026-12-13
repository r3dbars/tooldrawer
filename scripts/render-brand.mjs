// Run from the repository root with node scripts/render-brand.mjs.
// Export from the same vector artwork and hero markup used on the site.
import { chromium } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { iconSvg, purple } from "../src/brand.js";
import { hero } from "../src/worker/showcase.js";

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
  const markup = hero.replace(/src="(\/art\/apps\/[^"]+\.svg)"/g, (_, path) =>
    'src="data:image/svg+xml;base64,' + readFileSync("public" + path).toString("base64") + '"');
  await page.setContent(`<!doctype html><style>
    @font-face{font-family:Inter;src:url(data:font/woff2;base64,${font});font-weight:100 900}
    *{box-sizing:border-box}a,button{color:inherit;font:inherit}body{margin:0;--sans:Inter;font-family:Inter}
    ${readFileSync("src/ui/minimal.css", "utf8")}
    .hero{display:grid;place-items:center;min-height:630px;padding:0;background:radial-gradient(ellipse at 46% 22%,#7042fb,${purple} 58%,#4413bb)}
    .showroom{width:820px;max-width:none}
    .hero .actions,.hero .sample-error{display:none}
    .hero .tagline{font-size:26px}
    .bench{margin-top:32px}
  </style>${markup}`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "public/art/minimal/share.png" });
} finally {
  await browser.close();
}
