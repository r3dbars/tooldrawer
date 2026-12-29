// Safari refuses the sound of some camera videos but plays it once it stands
// alone. The code that takes it out loads after the browser's first refusal,
// from a chunk on the website and a pinned file in a chat card.
import { test, expect, localMedia } from "./fixture.mjs";
import { holding, movie, panel, website } from "./helpers/checked-file.mjs";
import { UNCHECKED } from "../../src/tools/check-text.js";

const RESCUE = holding("audioFallback");

// Refuses a whole MP4 or QuickTime file, as that browser does, and notes what the rest decodes to.
const refuseContainers = () => {
  const real = BaseAudioContext.prototype.decodeAudioData;
  globalThis.rescued = [];
  BaseAudioContext.prototype.decodeAudioData = async function (data, ...rest) {
    const head = new Uint8Array(data.slice(0, 8));
    if (String.fromCharCode(...head.subarray(4)) === "ftyp") throw new DOMException("Unable to decode audio data", "EncodingError");
    const adts = head[0] === 0xff && (head[1] & 0xf0) === 0xf0;
    const buffer = await real.call(this, data, ...rest);
    if (adts) globalThis.rescued.push({ seconds: buffer.duration, loudest: buffer.getChannelData(0).reduce((top, v) => Math.max(top, Math.abs(v)), 0) });
    return buffer;
  };
};

for (const [surface, open] of [["site", website], ["embedded", panel]]) for (const id of ["transcribe", "identify-speakers", "remove-music"])
  for (const blocked of [false, true]) test(`@${id} a camera video the browser refuses ${blocked ? "ends in a clear message without the rescue file" : "is still heard"} (${surface})`, { tag: "@" + surface }, async ({ page, request }) => {
    expect(RESCUE.length).toBeGreaterThan(1);
    let asked = 0;
    await page.addInitScript(refuseContainers);
    await page.route("**/*", route => {
      if (!RESCUE.includes(new URL(route.request().url()).pathname)) return localMedia(route, { examples: true }) ?? route.fallback();
      asked++;
      return blocked ? route.abort("blockedbyclient") : localMedia(route, { examples: true }) ?? route.fallback();
    });
    const root = await open(page, request, id);
    expect(asked, "nothing loads before it is needed").toBe(0);
    await root.locator(id === "transcribe" ? "#tx-file" : 'input[type="file"]').first().setInputFiles(movie);
    if (blocked) await expect(root.getByText(UNCHECKED).first()).toBeVisible({ timeout: 60_000 });
    else {
      const heard = () => Promise.all(page.frames().map(frame => frame.evaluate(() => globalThis.rescued ?? []).catch(() => []))).then(all => all.flat()[0]);
      await expect.poll(heard, { timeout: 30_000 }).toBeTruthy();
      const { seconds, loudest } = await heard();
      expect(seconds).toBeGreaterThan(0.2);
      expect(loudest).toBeGreaterThan(0.001);
      await expect(root.getByText(UNCHECKED)).toHaveCount(0);
    }
    expect(asked).toBeGreaterThan(0);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
