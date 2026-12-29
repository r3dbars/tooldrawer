// Use the shared vector artwork for the app icons and the static share card.
// Run from the repository root with node scripts/render-brand.mjs and Chrome installed.
import { chromium } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { appIconSvg, appIconDarkSvg, iconBackground, wordmarkSvg } from "../src/brand.js";
import { websiteCatalog } from "../src/worker/site-tools.js";
import { readArgs } from "./args.mjs";

readArgs(null, import.meta);

function wrapPngAsIco(png, size) {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt8(size === 256 ? 0 : size, 6);
  header.writeUInt8(size === 256 ? 0 : size, 7);
  header.writeUInt8(0, 8);
  header.writeUInt8(0, 9);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, png]);
}

writeFileSync("public/favicon.svg", appIconSvg + "\n");
writeFileSync("public/icon-dark.svg", appIconDarkSvg + "\n");
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  const renderPng = async (size, art, fillBackground = false) => {
    const data = await page.evaluate(async ({ size, art, iconBackground, fillBackground }) => {
      const image = new Image();
      image.src = "data:image/svg+xml," + encodeURIComponent(art);
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (fillBackground) {
        ctx.fillStyle = iconBackground;
        ctx.fillRect(0, 0, size, size);
      }
      ctx.drawImage(image, 0, 0, size, size);
      return canvas.toDataURL().split(",")[1];
    }, { size, art, iconBackground, fillBackground });
    return Buffer.from(data, "base64");
  };

  for (const [path, size, art, fillBackground] of [
    ["public/favicon.png", 96, appIconSvg, false],
    ["public/apple-touch-icon.png", 180, appIconSvg, true],
    ["plugin/assets/tooldrawer.png", 512, appIconSvg, false],
    ["public/icon-512.png", 512, appIconSvg, false],
    ["public/icon-dark-512.png", 512, appIconDarkSvg, false],
    // Directory listings that want a 400 × 400 icon.
    ["public/listing/icon-400.png", 400, appIconSvg, false],
  ]) {
    writeFileSync(path, await renderPng(size, art, fillBackground));
  }
  writeFileSync("public/favicon.ico", wrapPngAsIco(await renderPng(32, appIconSvg, false), 32));

  const font = readFileSync("public/fonts/inter.woff2").toString("base64");
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    @font-face{font-family:Inter;src:url(data:font/woff2;base64,${font});font-weight:100 900}
    body{margin:0;height:630px;box-sizing:border-box;padding:150px 54px 0;color:#f7f7f8;background:${iconBackground};overflow:hidden;font-family:Inter;-webkit-font-smoothing:antialiased}
    .td-wordmark{display:block;width:1092px;height:auto}
    div{display:flex;justify-content:space-between;align-items:flex-start;margin-top:74px}
    b{width:440px;font-size:46px;line-height:1.06;font-weight:560;letter-spacing:-.045em}
    p{width:470px;margin:4px 0 0;font-size:23px;line-height:1.45;letter-spacing:-.015em;color:#9092a0}
    span{color:#f7f7f8}
  </style>
  ${wordmarkSvg}
  <div><b>AI tools for the computer you already own.</b><p><span>Turn a script into a voiceover. Type up a recording. Cut out a photo.</span> Free, with no account. Your files stay on your device.</p></div>`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "public/art/minimal/share.jpg", type: "jpeg", quality: 80 });

  // Each tool's link preview: its pixel icon, large, on the page's black.
  mkdirSync("public/art/share", { recursive: true });
  // Only published tools: a file here is public.
  for (const { id } of websiteCatalog) {
    const svg = readFileSync(`public/art/tools/${id}.svg`, "utf8").replace(/ width="\d+" height="\d+"/, ' width="504" height="504"');
    await page.setContent(`<body style="margin:0;height:630px;display:grid;place-items:center;background:${iconBackground}">${svg}`);
    await page.screenshot({ path: `public/art/share/${id}.png` });
  }
} finally {
  await browser.close();
}
