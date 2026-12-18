// Clean and original share one interleaved preview. Compare the selected
// channel's full PCM against the corresponding mono download.
export function previewDigest(audio, version) {
  return audio.evaluate(async (player, channel) => {
    const wav = await (await fetch(player.currentSrc)).arrayBuffer();
    if (new DataView(wav).getUint16(22, true) !== 2) throw Error("Expected two preview channels");
    const both = new Int16Array(wav, 44);
    const mono = new Int16Array(both.length / 2);
    for (let i = 0; i < mono.length; i++) mono[i] = both[2 * i + channel];
    return [...new Uint8Array(await crypto.subtle.digest("SHA-256", mono))];
  }, version === "original" ? 1 : 0);
}
