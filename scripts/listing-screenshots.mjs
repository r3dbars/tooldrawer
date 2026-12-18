// Directory carousel screenshots from a local Worker with synthetic input.
// Claude wants 3-5 PNGs at least 1000 px wide, cropped to the app, without the
// prompt. ChatGPT's directory no longer shows screenshots.
//
//   npm run dev -- --local --ip 127.0.0.1 --port 4715   # in another shell
//   QA_PORT=4715 node scripts/listing-screenshots.mjs [tool ...]
//
// Writes dist/listing/<n>-<tool>.png and prints the paired prompt for each.
// Models download on first use, so the first run takes a few minutes.
import { chromium } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const port = Number(process.env.QA_PORT || 8937);
const origin = "http://127.0.0.1:" + port;
const files = fileURLToPath(new URL("../docs/demos/files/", import.meta.url));
const out = fileURLToPath(new URL("../dist/listing/", import.meta.url));

// Same order and prompts as docs/demos/listing-copy.md. The voice memo is
// synthetic speech made by the local Text to Speech, kept out of Git.
const memo = out + "harbor-street-memo.wav";
const SHOTS = [
  { tool: "transcribe", prompt: "Open ToolDrawer to transcribe a voice memo.", file: memo, ready: /Transcript ready/ },
  { tool: "redact", prompt: "Open ToolDrawer to hide contact details in a PDF before I share it.", file: files + "tenant-letter.pdf", ready: /\d+ masks/,
    // Suggestions cover email addresses and phone numbers. Mask the name, address and account number by hand.
    mask: ["Riley", "Brooks", "Unit", "4B", "42", "Example", "Street", "4471-2290-18"] },
  { tool: "compare", prompt: "Compare two versions of an estimate in ToolDrawer.", file: files + "estimate-v1.txt", revision: files + "estimate-v2.txt",
    ready: /changes to review/, from: /changes to review/ },
  { tool: "spreadsheet", prompt: "Open ToolDrawer to turn receipts into a CSV.", sample: true, ready: /rows · \d+ columns/ },
  { tool: "extract", prompt: "Open ToolDrawer to extract text from a scan.", sample: true, ready: /Review the extracted text/ },
];

const only = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.QA_CHROME_PATH || undefined, channel: process.env.QA_CHROME_PATH ? undefined : "chrome", args: ["--mute-audio"] });
try {
  if (!existsSync(memo) && (!only.length || only.includes("transcribe"))) {
    const script = readFileSync(files + "voice-memo-script.txt", "utf8").split("\n").slice(2).join(" ").replace(/\s+/g, " ").trim();
    const page = await browser.newPage({ acceptDownloads: true });
    await page.goto(origin + "/voice?voice=am_michael#text=" + encodeURIComponent(script));
    const download = page.waitForEvent("download", { timeout: 300_000 });
    await page.getByRole("button", { name: /^Save/ }).first().click();
    await (await download).saveAs(memo);
    await page.close();
  }
  for (const [i, shot] of SHOTS.entries()) {
    if (only.length && !only.includes(shot.tool)) continue;
    // 720 CSS px at 2x gives a 1440 px wide PNG of the panel alone.
    const page = await browser.newPage({ viewport: { width: 800, height: 1000 }, deviceScaleFactor: 2, reducedMotion: "reduce", colorScheme: "light" });
    await page.goto(origin + "/" + shot.tool);
    await page.locator("#app").waitFor();
    if (shot.sample) await page.getByRole("button", { name: /sample/i }).first().click();
    if (shot.file) await page.locator("input[type=file]").first().setInputFiles(shot.file);
    if (shot.revision) {
      const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Choose a revision" }).click()]);
      await chooser.setFiles(shot.revision);
      await page.getByRole("button", { name: "Compare versions" }).click();
    }
    await page.getByText(shot.ready).first().waitFor({ timeout: 240_000 });
    if (shot.mask) {
      const select = page.getByLabel("Detected word");
      const labels = await select.evaluate((el, words) => [...el.options].map(o => o.text)
        .filter(text => words.includes(text.replace(/^\d+\. /, "").replace(/[,.:]$/, ""))), shot.mask);
      for (const label of labels) {
        await select.selectOption({ label });
        await page.getByLabel("Mask this word").check();
      }
    }
    await page.waitForTimeout(800);
    await page.evaluate(() => document.fonts.ready);
    const path = out + (i + 1) + "-" + shot.tool + ".png";
    // Fit the whole panel in the viewport first so the measurements hold.
    const height = await page.locator("#app").evaluate(el => el.getBoundingClientRect().bottom + scrollY);
    await page.setViewportSize({ width: 800, height: Math.ceil(height) + 40 });
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForTimeout(300);
    const app = await page.locator("#app").boundingBox();
    // Long panels start at the result so the carousel stays legible.
    const top = shot.from ? (await page.getByText(shot.from).first().boundingBox()).y - 24 : app.y;
    await page.screenshot({ path, animations: "disabled", fullPage: true, clip: { x: app.x, y: top, width: app.width, height: app.y + app.height - top } });
    console.log(path + "\n  Prompt: " + shot.prompt);
    await page.close();
  }
} finally {
  await browser.close();
}
