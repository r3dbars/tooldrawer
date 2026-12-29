import { readFile } from "node:fs/promises";
import { test, expect } from "./fixture.mjs";

// The longest each may last, in seconds.
const KINDS = { press: 0.2, release: 0.1, tap: 0.2, select: 0.2, open: 0.2, close: 0.2, success: 0.62 };

test("@craft tones render finite sounds with short, quiet taps offline", async ({ page }) => {
  const source = await readFile(new URL("../../src/ui/tones.js", import.meta.url), "utf8");
  const results = await page.evaluate(
    async ({ source, kinds }) => {
      const url = "data:text/javascript;base64," + btoa(unescape(encodeURIComponent(source)));
      const { tone } = await import(url);
      const render = async (kind) => {
        const ctx = new OfflineAudioContext(1, 48000, 48000);
        const src = ctx.createBufferSource();
        src.buffer = tone(ctx, kind);
        src.connect(ctx.destination);
        src.start();
        const data = (await ctx.startRendering()).getChannelData(0);
        let peak = 0,
          last = -1,
          finite = true;
        for (let i = 0; i < data.length; i++) {
          const v = data[i];
          if (!Number.isFinite(v)) finite = false;
          const a = Math.abs(v);
          if (a > peak) peak = a;
          if (a > 1e-4) last = i;
        }
        return { kind, peak, finite, end: last / 48000 };
      };
      const out = [];
      for (const kind of kinds) out.push(await render(kind));
      return out;
    },
    { source, kinds: Object.keys(KINDS) },
  );

  for (const r of results) {
    expect(r.finite, r.kind).toBe(true);
    expect(r.peak, r.kind).toBeGreaterThan(0.002);
    expect(r.peak, r.kind).toBeLessThan(0.5);
    expect(r.end, r.kind).toBeLessThanOrEqual(KINDS[r.kind]);
  }
  const peak = Object.fromEntries(results.map((r) => [r.kind, r.peak]));
  expect(peak.success).toBeGreaterThan(peak.press);
  for (const kind of ["tap", "select", "open", "close"]) expect(peak[kind], kind).toBeLessThan(0.05);
});
