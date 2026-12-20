// Source artwork lives in art/tools. Only the finished WebPs ship to clients.
// Run with node scripts/render-tool-icons.mjs [--check] [tool IDs] and Chrome installed.
import { chromium } from "playwright";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { tilePurple as plum, tileCream as cream, tileOrange as orange } from "../src/brand.js";

const purpleTiles = new Set([
  "voice", "youtube", "redact", "extract", "caption", "audiobook", "trace",
  "client-check", "dumpling", "upscale", "find-source", "clip-proof", "blur-faces",
  "compare-estimates", "product-photos", "bleep", "feedback", "edit-audio", "find-screenshot",
  "listening-queue", "attention", "grab", "takes", "depth-pop",
]);

function ramp(id, colors) {
  return `<linearGradient id="${id}" x1="0" x2=".42" y2="1">${colors.map((c,i) =>
    `<stop offset="${i/(colors.length-1)}" stop-color="${c}"/>`).join("")}</linearGradient>`;
}
function icon(id, glyph) {
  const purple = purpleTiles.has(id);
  const tile = purple ? plum : cream;
  const main = purple ? cream : plum;
  const edge = purple ? ["#b299ff", "#7149fb", "#6b3bfa"] : ["#fff", "#fff8ed", "#efe1d1"];
  const side = purple ? ["#6131f8", "#4419b8", "#361098"] : ["#e7dace", "#dcccbf", "#cfbcaf"];
  // The flat base colour and top rim echo the little tiles behind the drawer lip.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="480" viewBox="0 0 120 120">
    <defs>
      ${ramp("base", tile)}
      ${ramp("main", main)}
      ${ramp("accent", orange)}
      ${ramp("soft", purple ? ["#e4ddff", "#b5a1ff"] : ["#b5a1ff", "#946eff"])}
      ${ramp("rim", edge)}
      ${ramp("side", side)}
      <filter id="relief" color-interpolation-filters="sRGB" x="-20%" y="-20%" width="140%" height="150%">
        <feDropShadow dx=".25" dy="2.3" stdDeviation="1.4" flood-color="#2f0b5f" flood-opacity=".23"/>
        <feDropShadow dx="0" dy=".7" stdDeviation=".25" flood-color="#260750" flood-opacity=".14"/>
      </filter>
    </defs>
    <rect x="5" y="7" width="110" height="110" rx="28" fill="url(#side)"/>
    <rect x="5" y="3" width="110" height="110" rx="28" fill="url(#rim)" stroke="${purple?"#5e33db":"#d8c8c2"}" stroke-width=".8"/>
    <rect x="7" y="5" width="106" height="106" rx="26" fill="url(#base)"/>
    <path d="M14 20Q21 5.5 36 5.5H84Q99 5.5 106 20" fill="none" stroke="#fff" opacity=".36" stroke-width="1.2"/>
    <g filter="url(#relief)" stroke-linecap="round" stroke-linejoin="round">${glyph}</g>
  </svg>`;
}
const tools = TOOLS_CATALOG.filter(t => t.status === "live").map(t => t.id);
const check = process.argv.includes("--check");
const wanted = process.argv.slice(2).filter(arg => arg !== "--check");
const ids = wanted.length ? wanted : tools;
if (!check) mkdirSync(new URL("../public/art/grid/", import.meta.url), { recursive: true });
const browser = await chromium.launch({channel:"chrome"});
try {
  const page = await browser.newPage();
  for (const id of ids) {
    if (!tools.includes(id)) throw Error("Unknown tool " + id);
    const glyph = readFileSync(new URL("../art/tools/" + id + ".svgfrag", import.meta.url), "utf8");
    const sizes = await page.evaluate(async svg => {
      const img = new Image();
      img.src = "data:image/svg+xml," + encodeURIComponent(svg);
      await img.decode();
      const canvas = document.createElement("canvas");
      function render(size, quality) {
        canvas.width = canvas.height = size;
        canvas.getContext("2d").drawImage(img, 0, 0, size, size);
        return canvas.toDataURL("image/webp", quality).split(",")[1];
      }
      // Phone cards show 68px tiles, even on a 3x display.
      return { "": render(360, .96), "grid/": render(204, .94) };
    }, icon(id, glyph));
    for (const [folder, data] of Object.entries(sizes)) {
      const target = new URL("../public/art/" + folder + id + ".webp", import.meta.url);
      const image = Buffer.from(data, "base64");
      if (!check) writeFileSync(target, image);
      else if (!image.equals(readFileSync(target))) {
        console.error("Rebuild the icon for " + folder + id);
        process.exitCode = 1;
      }
    }
  }
} finally {
  await browser.close();
}
