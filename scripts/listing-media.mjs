// Listing gallery for MCP directories and the README: one screenshot of each
// website tool showing its result, from a local Worker with synthetic input.
//
//   npx wrangler dev --local --ip 127.0.0.1 --port 8962   # in another shell
//   QA_PORT=8962 node scripts/listing-media.mjs [tool ...]
//
// Writes public/listing/<tool>.png and .webp (1280 × 800, the panel on a quiet
// background) and <tool>-square.webp (800 × 800, the result up close). Raw
// panel captures stay in dist/listing-media/. Models download on first use.
// The social preview comes from scripts/render-brand.mjs.
import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const port = Number(process.env.QA_PORT || 8962);
const origin = "http://127.0.0.1:" + port;
const root = fileURLToPath(new URL("../", import.meta.url));
const raw = root + "dist/listing-media/";
const pub = root + "public/listing/";

// Fictional copy only. The same script drives the voiceover demo.
const BAKERY_SCRIPT = "Northwind Bakery has a new spring menu. Starting Monday, every sourdough loaf comes with a jar of honey butter. Order ahead on our website and pick it up warm.";
const CAPTIONS = [
  "0:00 Welcome back to the Northwind Bakery kitchen.",
  "0:04 Today we are shaping a country loaf from start to finish.",
  "0:09 First, dust the bench with a little rice flour so the dough never sticks.",
  "0:15 Fold the edges into the middle, then turn it over and drag it toward you.",
  "0:22 That tension on the surface is what gives you a tall loaf.",
  "0:27 Into the basket, seam side up, and into the fridge overnight.",
].join("\n");
const memo = raw + "harbor-street-memo.wav";

// Each shot runs the panel to its result. `focus` names the part the square
// crop centres on.
const SHOTS = {
  voice: {
    url: "/voice?voice=af_heart#text=" + encodeURIComponent(BAKERY_SCRIPT),
    async run(page) {
      await page.locator("#v-playBtn").click();
      // Stop mid-sentence so the followed word stays lit.
      // The first sentences stream before the WAV exists, so go by the key.
      await page.locator("#v-playBtn[aria-label=Pause]").waitFor({ timeout: 240_000 });
      await page.waitForTimeout(5200);
      await page.locator("#v-playBtn").click();
    },
    focus: ".wave",
  },
  transcribe: {
    url: "/transcribe",
    async run(page) {
      await page.locator("input[type=file]").first().setInputFiles(memo);
      await page.getByText("Transcript ready").first().waitFor({ timeout: 240_000 });
    },
    focus: "textarea, .transcript",
  },
  cutout: {
    url: "/cutout",
    async run(page) {
      await page.getByRole("button", { name: "Try a sample" }).click();
      await page.getByRole("button", { name: "Save transparent PNG" }).waitFor({ timeout: 240_000 });
    },
    focus: "canvas, img",
  },
  "clean-audio": {
    url: "/clean-audio",
    async run(page) {
      await page.getByRole("button", { name: "Try a sample" }).click();
      await page.getByRole("button", { name: "Save clean WAV" }).waitFor({ timeout: 240_000 });
    },
    focus: "canvas",
  },
  upscale: {
    url: "/upscale",
    async run(page) {
      await page.getByRole("button", { name: "Try a sample" }).click();
      await page.getByRole("button", { name: "Save PNG" }).waitFor({ timeout: 240_000 });
    },
    focus: "canvas, img",
  },
  youtube: {
    url: "/youtube",
    async run(page) {
      // Pasted captions need a link but never fetch it. Clear the placeholder
      // ID afterwards so no real video can show in the image.
      const link = page.getByPlaceholder(/youtu\.be/);
      await link.fill("https://youtu.be/xxxxxxxxxxx");
      await page.getByText("Paste a transcript").click();
      await page.getByLabel("Transcript text").fill(CAPTIONS);
      await page.getByRole("button", { name: "Use pasted transcript" }).click();
      await page.getByText("Pasted on this device").waitFor({ timeout: 60_000 });
      await link.evaluate(input => { input.value = ""; input.closest("form")?.querySelector("details[open]")?.removeAttribute("open"); });
    },
    focus: ".yt-view",
  },
};

const only = process.argv.slice(2);
mkdirSync(raw, { recursive: true });
mkdirSync(pub, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.QA_CHROME_PATH || undefined, channel: process.env.QA_CHROME_PATH ? undefined : "chrome", args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required"] });
try {
  if (!existsSync(memo) && (!only.length || only.includes("transcribe"))) {
    // Synthetic speech from the local Text to Speech, kept out of Git.
    const script = readFileSync(root + "docs/demos/files/voice-memo-script.txt", "utf8").split("\n").slice(2).join(" ").replace(/\s+/g, " ").trim();
    const page = await browser.newPage({ acceptDownloads: true });
    await page.goto(origin + "/voice?voice=am_michael#text=" + encodeURIComponent(script));
    const download = page.waitForEvent("download", { timeout: 300_000 });
    await page.locator("#v-wavBtn").click();
    await (await download).saveAs(memo);
    await page.close();
  }

  const captures = [];
  for (const [tool, shot] of Object.entries(SHOTS)) {
    if (only.length && !only.includes(tool)) continue;
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2, colorScheme: "light", reducedMotion: "reduce" });
    await page.goto(origin + shot.url);
    await page.locator("#app").waitFor();
    await shot.run(page);
    await page.waitForTimeout(800);
    await page.evaluate(() => { document.activeElement?.blur(); return document.fonts.ready; });
    const height = await page.locator("#app").evaluate(el => el.getBoundingClientRect().bottom + scrollY);
    await page.setViewportSize({ width: 1280, height: Math.ceil(height) + 40 });
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForTimeout(300);
    const app = await page.locator("#app").boundingBox();
    const focus = await page.locator("#app").locator(shot.focus).first().boundingBox().catch(() => null) || app;
    const path = raw + tool + ".png";
    await page.screenshot({ path, animations: "disabled", clip: app });
    captures.push({ tool, path, focus: { y: (focus.y + focus.height / 2 - app.y) / app.height } });
    console.log("captured " + tool);
    await page.close();
  }

  // Compose with canvas so every image shares one frame and scale.
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  for (const { tool, path, focus } of captures) {
    const data = readFileSync(path).toString("base64");
    const [wide, square] = await page.evaluate(async ({ data, focus }) => {
      const img = new Image();
      img.src = "data:image/png;base64," + data;
      await img.decode();
      const draw = (w, h, paint) => {
        const c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        const g = c.getContext("2d");
        g.imageSmoothingQuality = "high";
        paint(g);
        return c.toDataURL("image/png").split(",")[1];
      };
      // Panel as a white card on the site's quiet background.
      const wide = draw(1280, 800, g => {
        g.fillStyle = "#f3f2ee";
        g.fillRect(0, 0, 1280, 800);
        // 24 px of card around the panel, at least 28 px of background, never above 1×.
        const p = 24;
        const scale = Math.min((1280 - 2 * (p + 28)) / img.width, (800 - 2 * (p + 28)) / img.height, 0.5);
        const w = img.width * scale, h = img.height * scale;
        const x = (1280 - w) / 2, y = (800 - h) / 2;
        g.save();
        g.shadowColor = "rgba(30, 25, 15, 0.10)";
        g.shadowBlur = 40;
        g.shadowOffsetY = 12;
        g.fillStyle = "#fff";
        g.beginPath();
        g.roundRect(x - p, y - p, w + 2 * p, h + 2 * p, 20);
        g.fill();
        g.restore();
        g.strokeStyle = "rgba(0, 0, 0, 0.06)";
        g.stroke();
        g.drawImage(img, x, y, w, h);
      });
      // The result up close: a square as wide as the panel, centred on it.
      const side = Math.min(img.width, img.height);
      const top = Math.max(0, Math.min(img.height - side, focus.y * img.height - side / 2));
      const square = draw(800, 800, g => {
        g.fillStyle = "#fff";
        g.fillRect(0, 0, 800, 800);
        g.drawImage(img, (img.width - side) / 2, top, side, side, 0, 0, 800, 800);
      });
      return [wide, square];
    }, { data, focus });
    const png = pub + tool + ".png";
    writeFileSync(png, Buffer.from(wide, "base64"));
    const squarePng = raw + tool + "-square.png";
    writeFileSync(squarePng, Buffer.from(square, "base64"));
    execFileSync("cwebp", ["-quiet", "-q", "86", "-m", "6", png, "-o", pub + tool + ".webp"]);
    execFileSync("cwebp", ["-quiet", "-q", "86", "-m", "6", squarePng, "-o", pub + tool + "-square.webp"]);
    for (const file of [png, pub + tool + ".webp", pub + tool + "-square.webp"]) console.log(file.replace(root, ""), Math.round(statSync(file).size / 1024) + " KB");
  }
  await page.close();
} finally {
  await browser.close();
}
