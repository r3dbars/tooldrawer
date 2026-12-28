// Fill the buffer before assigning it. Firefox takes a copy on assignment
// and otherwise plays the initial silence, even after copyToChannel.
export function resampleMono(pcm, from, to) {
  const frames = Math.max(1, Math.round(pcm.length * to / from));
  const context = new OfflineAudioContext(1, frames, to);
  const buffer = context.createBuffer(1, pcm.length, from);
  buffer.copyToChannel(pcm, 0);
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  source.start();
  return context.startRendering();
}

// An invalid sample belongs to one channel. Discard it before adding
// channels so the other microphones are still heard at that instant.
export const finiteSample = value => Number.isFinite(value) ? value : 0;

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
    mono[i] = Math.fround(0 + finiteSample(mono[i]) / channels) + finiteSample(second[i]) / channels;
  }
  for (let c = 2; c < channels; c++) {
    const channel = decoded.getChannelData(c);
    for (let i = 0; i < mono.length; i++) mono[i] += finiteSample(channel[i]) / channels;
  }
  return mono;
}

export const MIX_STEP = 1 << 20;

// The same samples, mixed about a minute at a time so the page stays responsive.
export async function mixInSteps(decoded, pause) {
  const { length, numberOfChannels } = decoded, step = MIX_STEP;
  if (numberOfChannels === 1 || length <= step) return mixMono(decoded);
  for (let at = 0; at < length; at += step) {
    if (at) await pause();
    const end = Math.min(length, at + step);
    mixMono({ numberOfChannels, length: end - at, getChannelData: c => decoded.getChannelData(c).subarray(at, end) });
  }
  return decoded.getChannelData(0);
}
