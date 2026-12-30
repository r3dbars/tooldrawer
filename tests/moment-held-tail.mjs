// Usage: node tests/moment-held-tail.mjs
// Run from the repository root in a heavy-job slot with QA_CHROME_PATH,
// FFmpeg and ffprobe. No server, model or external requests.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright";

import { readArgs } from "../scripts/args.mjs";

readArgs(null, import.meta);
const dir = mkdtempSync(join(tmpdir(), "moment-tail-"));
let browser;
try {
  const source = join(dir, "source.mp4");
  execFileSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=24:d=6",
    "-itsoffset", "3.25", "-f", "lavfi", "-i", "sine=frequency=735:sample_rate=48000:duration=2.75",
    "-vf", "select='eq(n,0)+eq(n,48)+eq(n,96)'", "-fps_mode", "vfr",
    "-c:v", "libx264", "-bf", "0", "-c:a", "aac", "-movflags", "+faststart", source,
  ]);
  const { outputFiles } = await build({
    entryPoints: ["src/tools/find-moments/media.js"], bundle: true, write: false, globalName: "media",
  });
  browser = await chromium.launch({
    executablePath: process.env.QA_CHROME_PATH,
    args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"],
  });
  const page = await browser.newPage({ serviceWorkers: "block" });
  await page.route("**/*", route => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: "text/html", body: "<html></html>" }) : route.abort());
  await page.goto("https://example.invalid/?td_probe=audit");
  await page.context().setOffline(true);
  await page.addScriptTag({ content: outputFiles[0].text });
  for (const [start, end] of [[1, 5], [0, 6]]) {
    const bytes = await page.evaluate(async ({ data, start, end }) => {
      const file = new File([Uint8Array.fromBase64(data)], "source.mp4", { type: "video/mp4" });
      const clip = await globalThis.media.trimMomentClip(file, start, end);
      return new Uint8Array(await clip.blob.arrayBuffer()).toBase64();
    }, { data: readFileSync(source).toString("base64"), start, end });
    const saved = join(dir, "saved.mp4");
    writeFileSync(saved, Buffer.from(bytes, "base64"));
    const { streams } = JSON.parse(execFileSync("ffprobe", [
      "-v", "error", "-show_entries", "stream=codec_type,start_time,duration", "-of", "json", saved,
    ]));
    for (const type of ["video", "audio"]) {
      const track = streams.find(t => t.codec_type === type);
      const until = Number(track.start_time) + Number(track.duration);
      assert.ok(Math.abs(until - (end - start)) < 0.04, type + " ended at " + until);
      if (type === "audio") assert.ok(Math.abs(Number(track.start_time) - (3.25 - start)) < 0.04);
    }
  }
} finally {
  await browser?.close();
  rmSync(dir, { recursive: true, force: true });
}
