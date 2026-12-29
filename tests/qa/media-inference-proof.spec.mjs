import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { parsePcmWavBuffer } from "../../src/tools/remove-music/core.js";
import { test, expect, download } from "./fixture.mjs";
import { intercepted } from "./capture-metrics.mjs";
import { openPanel, savedModels, withModels } from "./helpers/media-inference.mjs";
import { momentsFromList } from "../../scripts/parity/moments-list.mjs";

test.use({ serviceWorkers: "block", trace: "off" });

function checkExport(id, bytes, input) {
  if (id === "remove-music") {
    const src = parsePcmWavBuffer(readFileSync(input)), out = parsePcmWavBuffer(bytes);
    expect(out).toMatchObject({ channels: 2, bits: 16, sampleRate: 44100 });
    expect(out.frames / out.sampleRate).toBeCloseTo(src.frames / src.sampleRate, 3);
    let energy = 0;
    for (let i = out.dataStart; i < bytes.length; i += 2) energy += bytes.readInt16LE(i) ** 2;
    const rms = Math.sqrt(energy / (out.frames * 2)) / 32768;
    expect(rms).toBeCloseTo(0.1414, 2);
    return { frames: out.frames, rms };
  }
  const moments = id === "find-moments";
  const data = moments ? { moments: momentsFromList(bytes), durationSec: 4.75 } : JSON.parse(bytes);
  const intervals = moments ? data.moments : data.turns;
  expect(intervals.length).toBeGreaterThan(0);
  for (const item of intervals) {
    expect(item.start).toBeGreaterThanOrEqual(0);
    expect(item.end).toBeGreaterThan(item.start);
    expect(item.end).toBeLessThanOrEqual(data.durationSec + 0.01);
    if (moments) {
      expect(item.peakSec).toBeGreaterThanOrEqual(item.start);
      expect(item.peakSec).toBeLessThanOrEqual(item.end);
    } else expect(data.speakers.map(s => s.id)).toContain(item.speakerId);
  }
  if (moments) {
    expect(intervals.map(i => i.peakSec)).toEqual([3.5, 0.5]);
  } else {
    expect(data.durationSec).toBeCloseTo(11, 2);
    expect(intervals).toHaveLength(3);
    expect(data.speakers[0].speakingSec).toBeCloseTo(8.51, 1);
    expect(data.speakerCount).toBe(1);
    expect(data.speakers).toHaveLength(1);
  }
  return { intervals: intervals.length, duration: data.durationSec };
}

for (const [id, model, sample] of [
  ["find-moments", "tinyclip", "story.mp4"],
  ["identify-speakers", "nemotron_diarize", "jfk.wav"],
  ["remove-music", "scnet", "jfk.wav"],
]) for (const panel of [false, true]) {
  const surface = panel ? "embedded /mcp panel" : "website";
  const tag = ["@required", "@" + id, panel ? "@embedded" : "@site"];
  test(`${id} runs real inference and exports on the ${surface}`, { tag }, async ({ page, request, baseURL }) => {
    expect(new URL(baseURL).hostname).toBe("127.0.0.1");
    const files = await savedModels(id);
    const events = [];
    const worker = id.split("-").pop() + "-worker.js";
    const runtime = name => response => response.ok() &&
      new URL(response.url()).pathname === "/edit-video-runtime/" + name;
    await page.route(/\/api\/(?:panel-)?events$/, route => {
      const req = route.request();
      if (req.method() === "POST") {
        intercepted.add(req);
        const body = req.postDataJSON();
        events.push(...(body.events ?? body).filter(e => e.tool === id));
      }
      return route.fulfill({ status: 202, headers: {
        "access-control-allow-origin": "*", "access-control-allow-methods": "POST",
        "access-control-allow-headers": "content-type",
      } });
    });
    await withModels(page, baseURL, files, async () => {
      const target = panel ? await openPanel(page, request, id) : page;
      if (!panel) await page.goto("/" + id);
      const root = target.locator(`main[data-panel="${id}"]`);
      const input = "public/examples/" + sample;
      // Some workers terminate as soon as the result is ready. Read the
      // actual module while its debugger session is still available.
      const [actual] = await Promise.all([
        page.waitForResponse(runtime(worker)).then(response => response.body()),
        page.waitForResponse(runtime("ort-wasm-simd-threaded.wasm")),
        root.locator("input[type=file]").first().setInputFiles(input),
      ]);
      expect(actual.equals(readFileSync("public/edit-video-runtime/" + worker))).toBe(true);
      const wav = id === "remove-music";
      const save = root.getByRole("button", { name: wav ? "Save voice WAV" : id === "find-moments" ? "Save list" : "Save JSON", exact: true });
      await expect(save).toBeVisible({ timeout: 140_000 });
      let bytes;
      if (panel) {
        await save.click();
        await target.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
        const resource = await (await page.waitForFunction(() => window.received)).jsonValue();
        bytes = wav ? Buffer.from(resource.blob, "base64") : Buffer.from(resource.text);
      } else bytes = await download(page, save, wav ? /\.wav$/ : /\.(?:json|csv)$/);
      const output = checkExport(id, bytes, input);
      await expect.poll(() => events.some(e => e.event === "run_finished")).toBe(true);
      expect(events.find(e => e.event === "run_finished").action).toBe("step_complete");
      console.log(id, surface, model, output, createHash("sha256").update(bytes).digest("hex"));
    });
  });
}
