import { test, expect, download, wav } from "./fixture.mjs";

// Mix deterministic hiss into speech with a known pause. Check both tracks
// exported by the real app so a gain reduction cannot pass as denoising.
test("@craft @clean-audio the saved WAV reduces noise in a pause while preserving speech", async ({
  page,
}) => {
  await page.goto("/clean-audio");
  const studio = page.locator("main[data-panel='clean-audio']");
  const get = (name) => studio.getByRole("button", { name, exact: true });
  await studio.locator("input[type=file]").evaluate(async (input) => {
    const ctx = new OfflineAudioContext(1, 1, 48000);
    const clip = await ctx.decodeAudioData(await (await fetch("/examples/podcast.mp3")).arrayBuffer());
    const pcm = clip.getChannelData(0);
    let seed = 37;
    for (let i = 0; i < pcm.length; i++) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      pcm[i] += 0.045 * (seed / 2147483648 - 1);
    }
    const samples = new Int16Array(pcm.length);
    for (let i = 0; i < pcm.length; i++) samples[i] = Math.round(32767 * pcm[i]);
    const header = new Uint32Array([
      0x46464952,
      samples.byteLength + 36,
      0x45564157,
      0x20746d66,
      16,
      0x10001,
      48000,
      96000,
      0x100002,
      0x61746164,
      samples.byteLength,
    ]);
    const files = new DataTransfer();
    files.items.add(new File([header, samples], "noisy-podcast.wav", { type: "audio/wav" }));
    input.files = files.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(get("Save clean WAV")).toBeEnabled({ timeout: 60000 });
  const after = await download(page, get("Save clean WAV"), /^clean\.wav$/);
  await get("Original").click();
  const before = await download(page, get("Save original WAV"), /^original\.wav$/);
  expect(wav(after)).toEqual(wav(before));
  const rms = (bytes, start, end) => {
    let sum = 0;
    for (let i = start * 48; i < end * 48; i++) sum += bytes.readInt16LE(44 + i * 2) ** 2;
    return Math.sqrt(sum / ((end - start) * 48));
  };
  const gain = (a, b) => rms(after, a, b) / rms(before, a, b);
  const pause = gain(2480, 2820);
  for (const speech of [gain(250, 2100), gain(3130, 4400)]) {
    expect(speech).toBeGreaterThan(0.5);
    expect(pause).toBeLessThan(speech / 2);
  }
});
