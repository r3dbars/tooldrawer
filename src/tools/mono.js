function mix2(mono, c1, len) {
  const end2 = len & ~1;
  let i = 0;
  for (; i < end2; i += 2) {
    mono[i] = Math.fround(0 + mono[i] * 0.5) + c1[i] * 0.5;
    mono[i + 1] = Math.fround(0 + mono[i + 1] * 0.5) + c1[i + 1] * 0.5;
  }
  if (i < len) {
    mono[i] = Math.fround(0 + mono[i] * 0.5) + c1[i] * 0.5;
  }
}

function mix4(mono, c1, c2, c3, len) {
  const end2 = len & ~1;
  let i = 0;
  for (; i < end2; i += 2) {
    let v0 = Math.fround(0 + mono[i] * 0.25), v1 = Math.fround(0 + mono[i + 1] * 0.25);
    v0 = Math.fround(v0 + c1[i] * 0.25); v1 = Math.fround(v1 + c1[i + 1] * 0.25);
    v0 = Math.fround(v0 + c2[i] * 0.25); v1 = Math.fround(v1 + c2[i + 1] * 0.25);
    mono[i] = v0 + c3[i] * 0.25; mono[i + 1] = v1 + c3[i + 1] * 0.25;
  }
  if (i < len) {
    let v = Math.fround(0 + mono[i] * 0.25);
    v = Math.fround(v + c1[i] * 0.25);
    v = Math.fround(v + c2[i] * 0.25);
    mono[i] = v + c3[i] * 0.25;
  }
}

function mix6(mono, c1, c2, c3, c4, c5, len) {
  const BLOCK = 2048;
  for (let start = 0; start < len; start += BLOCK) {
    const end = start + BLOCK < len ? start + BLOCK : len;
    const end2 = start + ((end - start) & ~1);
    let i = start;
    for (; i < end2; i += 2) {
      mono[i] = Math.fround(Math.fround(0 + mono[i] / 6) + c1[i] / 6) + c2[i] / 6;
      mono[i + 1] = Math.fround(Math.fround(0 + mono[i + 1] / 6) + c1[i + 1] / 6) + c2[i + 1] / 6;
    }
    if (i < end) mono[i] = Math.fround(Math.fround(0 + mono[i] / 6) + c1[i] / 6) + c2[i] / 6;
    i = start;
    for (; i < end2; i += 2) {
      mono[i] = Math.fround(Math.fround(mono[i] + c3[i] / 6) + c4[i] / 6) + c5[i] / 6;
      mono[i + 1] = Math.fround(Math.fround(mono[i + 1] + c3[i + 1] / 6) + c4[i + 1] / 6) + c5[i + 1] / 6;
    }
    if (i < end) mono[i] = Math.fround(Math.fround(mono[i] + c3[i] / 6) + c4[i] / 6) + c5[i] / 6;
  }
}

function mix8(mono, c1, c2, c3, c4, c5, c6, c7, len) {
  const BLOCK = 2048;
  for (let start = 0; start < len; start += BLOCK) {
    const end = start + BLOCK < len ? start + BLOCK : len;
    const end2 = start + ((end - start) & ~1);
    let i = start;
    for (; i < end2; i += 2) {
      mono[i] = Math.fround(Math.fround(Math.fround(0 + mono[i] * 0.125) + c1[i] * 0.125) + c2[i] * 0.125) + c3[i] * 0.125;
      mono[i + 1] = Math.fround(Math.fround(Math.fround(0 + mono[i + 1] * 0.125) + c1[i + 1] * 0.125) + c2[i + 1] * 0.125) + c3[i + 1] * 0.125;
    }
    if (i < end) mono[i] = Math.fround(Math.fround(Math.fround(0 + mono[i] * 0.125) + c1[i] * 0.125) + c2[i] * 0.125) + c3[i] * 0.125;
    i = start;
    for (; i < end2; i += 2) {
      mono[i] = Math.fround(Math.fround(Math.fround(mono[i] + c4[i] * 0.125) + c5[i] * 0.125) + c6[i] * 0.125) + c7[i] * 0.125;
      mono[i + 1] = Math.fround(Math.fround(Math.fround(mono[i + 1] + c4[i + 1] * 0.125) + c5[i + 1] * 0.125) + c6[i + 1] * 0.125) + c7[i + 1] * 0.125;
    }
    if (i < end) mono[i] = Math.fround(Math.fround(Math.fround(mono[i] + c4[i] * 0.125) + c5[i] * 0.125) + c6[i] * 0.125) + c7[i] * 0.125;
  }
}

function mixN(mono, decoded, channels, len) {
  const chans = new Array(channels);
  chans[0] = mono;
  for (let c = 1; c < channels; c++) chans[c] = decoded.getChannelData(c);
  const BLOCK = 4096;
  if ((channels & (channels - 1)) === 0) {
    const inv = 1 / channels;
    for (let start = 0; start < len; start += BLOCK) {
      const end = start + BLOCK < len ? start + BLOCK : len;
      const c1 = chans[1];
      for (let i = start; i < end; i++) {
        mono[i] = Math.fround(0 + mono[i] * inv) + c1[i] * inv;
      }
      for (let c = 2; c < channels; c++) {
        const ch = chans[c];
        for (let i = start; i < end; i++) mono[i] += ch[i] * inv;
      }
    }
  } else {
    for (let start = 0; start < len; start += BLOCK) {
      const end = start + BLOCK < len ? start + BLOCK : len;
      const c1 = chans[1];
      for (let i = start; i < end; i++) {
        mono[i] = Math.fround(0 + mono[i] / channels) + c1[i] / channels;
      }
      for (let c = 2; c < channels; c++) {
        const ch = chans[c];
        for (let i = start; i < end; i++) mono[i] += ch[i] / channels;
      }
    }
  }
}

// The caller owns this AudioBuffer. Include center and surround channels.
export function mixMono(decoded) {
  const channels = decoded.numberOfChannels;
  if (!decoded.length || !channels) throw new Error("No audio");
  // The decoded buffer is private. Mix into its first channel and keep the
  // original Float32 rounding after each addition, including the initial zero.
  const mono = decoded.getChannelData(0);
  if (channels === 1) return mono;
  const len = mono.length;
  if (channels === 2) {
    mix2(mono, decoded.getChannelData(1), len);
  } else if (channels === 4) {
    mix4(mono, decoded.getChannelData(1), decoded.getChannelData(2), decoded.getChannelData(3), len);
  } else if (channels === 6) {
    mix6(mono, decoded.getChannelData(1), decoded.getChannelData(2), decoded.getChannelData(3),
      decoded.getChannelData(4), decoded.getChannelData(5), len);
  } else if (channels === 8) {
    mix8(mono, decoded.getChannelData(1), decoded.getChannelData(2), decoded.getChannelData(3),
      decoded.getChannelData(4), decoded.getChannelData(5), decoded.getChannelData(6), decoded.getChannelData(7), len);
  } else {
    mixN(mono, decoded, channels, len);
  }
  return mono;
}
