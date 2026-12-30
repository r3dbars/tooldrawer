import { expect } from "./fixture.mjs";

// Once Original has been chosen, clean and original share one interleaved
// preview. Compare the selected channel's full PCM against the corresponding
// mono download. Before that, the preview is the cleaned WAV alone.
export function previewDigest(audio, version) {
  return audio.evaluate(async (player, channel) => {
    const wav = await (await fetch(player.currentSrc)).arrayBuffer();
    const channels = new DataView(wav).getUint16(22, true);
    if (channels === 1 && channel === 0) return [...new Uint8Array(await crypto.subtle.digest("SHA-256", wav.slice(44)))];
    if (channels !== 2) throw Error("Expected two preview channels");
    const both = new Int16Array(wav, 44);
    const mono = new Int16Array(both.length / 2);
    for (let i = 0; i < mono.length; i++) mono[i] = both[2 * i + channel];
    return [...new Uint8Array(await crypto.subtle.digest("SHA-256", mono))];
  }, version === "original" ? 1 : 0);
}

// The original has no Save of its own. Choose Original first: this reads the
// recording that then plays, as one WAV without the cleaned channel beside it.
// The key is pressed before the shared preview is in the player, and the address
// of the cleaned WAV is released on the way. Only the shared preview counts.
export async function originalWav(audio) {
  let base64;
  await expect.poll(async () => base64 = await audio.evaluate(async player => {
    if (player.currentSrc !== player.src || player.readyState < 2) return null;
    const wav = await fetch(player.src).then(r => r.arrayBuffer(), () => null);
    if (!wav) return null;
    const view = new DataView(wav);
    if (view.getUint16(22, true) !== 2) return null;
    const both = new Int16Array(wav, 44), out = new Int16Array(22 + both.length / 2);
    out.set(new Int16Array(wav, 0, 22));
    for (let i = 22; i < out.length; i++) out[i] = both[2 * (i - 22) + 1];
    const head = new DataView(out.buffer);
    head.setUint32(4, out.byteLength - 8, true);
    head.setUint16(22, 1, true);
    head.setUint32(28, view.getUint32(24, true) * 2, true);
    head.setUint16(32, 2, true);
    head.setUint32(40, out.byteLength - 44, true);
    return new Uint8Array(out.buffer).toBase64();
  }), "the player holds both versions").not.toBeNull();
  return Buffer.from(base64, "base64");
}
