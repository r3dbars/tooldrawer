import { readFile } from "node:fs/promises";
import { test, expect } from "./fixture.mjs";

const KINDS = ["tap", "select", "open", "close", "success"];

test("@craft tones render short, finite, quiet clicks offline", async ({ page }) => {
  const source = await readFile(new URL("../../src/ui/craft/tones.js", import.meta.url), "utf8");
  const results = await page.evaluate(
    async ({ source, kinds }) => {
      const url = "data:text/javascript;base64," + btoa(unescape(encodeURIComponent(source)));
      const { playTone } = await import(url);
      const render = async (kind, running = true) => {
        const ctx = new OfflineAudioContext(1, 48000 * 0.4, 48000);
        // Offline contexts report "suspended" until rendering starts.
        if (running) Object.defineProperty(ctx, "state", { value: "running" });
        playTone(ctx, kind);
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
        return { kind, running, peak, finite, end: last / 48000 };
      };
      const out = [];
      for (const kind of kinds) out.push(await render(kind));
      out.push(await render("tap", false), await render("missing"));
      return out;
    },
    { source, kinds: KINDS },
  );

  for (const r of results.slice(0, KINDS.length)) {
    expect(r.finite, r.kind).toBe(true);
    expect(r.peak, r.kind).toBeGreaterThan(0.002);
    expect(r.peak, r.kind).toBeLessThan(0.5);
    expect(r.end, r.kind).toBeLessThan(0.2);
  }
  for (const r of results.slice(KINDS.length)) {
    expect(r.finite).toBe(true);
    expect(r.peak, `${r.kind} running=${r.running}`).toBe(0);
  }
});
