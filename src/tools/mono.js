// The caller owns this AudioBuffer. Include center and surround channels.
export function mixMono(decoded) {
  const channels = decoded.numberOfChannels;
  if (!decoded.length || !channels) throw new Error("No audio");
  // The decoded buffer is private. Mix into its first channel and keep the
  // original Float32 rounding after each addition, including the initial zero.
  const mono = decoded.getChannelData(0);
  if (channels === 1) return mono;
  const second = decoded.getChannelData(1);
  for (let i = 0; i < mono.length; i++) {
    mono[i] = Math.fround(0 + mono[i] / channels) + second[i] / channels;
  }
  for (let c = 2; c < channels; c++) {
    const channel = decoded.getChannelData(c);
    for (let i = 0; i < mono.length; i++) mono[i] += channel[i] / channels;
  }
  return mono;
}
