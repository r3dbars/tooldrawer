// Pull the AAC sound track out of an MP4 or QuickTime file and return it as an
// ADTS stream that Web Audio can decode. WebKit's decodeAudioData refuses some
// camera videos (an iPhone .mov from the capture screen), but decodes the same
// AAC frames once they stand alone. Returns null for anything else.

const ADTS_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

function boxes(view, start, end) {
  const out = [];
  let at = start;
  while (at + 8 <= end) {
    let size = view.getUint32(at);
    const type = String.fromCharCode(view.getUint8(at + 4), view.getUint8(at + 5), view.getUint8(at + 6), view.getUint8(at + 7));
    let head = 8;
    if (size === 1) {
      if (at + 16 > end) break;
      size = Number(view.getBigUint64(at + 8));
      head = 16;
    } else if (size === 0) size = end - at;
    if (size < head || at + size > end) break;
    out.push({ type, start: at + head, end: at + size });
    at += size;
  }
  return out;
}

function child(view, box, type) {
  return boxes(view, box.start, box.end).find(b => b.type === type);
}

// The AudioSpecificConfig sits in the esds box, sometimes inside a QuickTime
// 'wave' box, after a sound description whose length depends on its version.
function audioConfig(bytes, start, end) {
  for (let i = start; i + 4 < end; i++) {
    if (bytes[i] !== 0x65 || bytes[i + 1] !== 0x73 || bytes[i + 2] !== 0x64 || bytes[i + 3] !== 0x73) continue;
    for (let j = i + 8; j + 2 < end; j++) {
      if (bytes[j] !== 0x05) continue;
      let k = j + 1, len = 0;
      for (let n = 0; n < 4 && k < end; n++, k++) {
        len = (len << 7) | (bytes[k] & 0x7f);
        if (!(bytes[k] & 0x80)) { k++; break; }
      }
      if (len < 2 || k + len > end) continue;
      let objectType = bytes[k] >> 3;
      let rate = ((bytes[k] & 7) << 1) | (bytes[k + 1] >> 7);
      let channels = (bytes[k + 1] >> 3) & 15;
      if (rate === 15 && len >= 5) {
        const hz = ((bytes[k + 1] & 0x7f) << 17) | (bytes[k + 2] << 9) | (bytes[k + 3] << 1) | (bytes[k + 4] >> 7);
        channels = (bytes[k + 4] >> 3) & 15;
        rate = ADTS_RATES.reduce((best, r, idx) => Math.abs(r - hz) < Math.abs(ADTS_RATES[best] - hz) ? idx : best, 0);
      }
      if (objectType === 31 || rate > 12 || !channels || channels > 7) return null;
      // ADTS carries AAC Main, LC, SSR or LTP. HE-AAC decodes from its LC core.
      if (objectType < 1 || objectType > 4) objectType = 2;
      return { objectType, rate, channels };
    }
    return null;
  }
  return null;
}

function soundTrack(view, bytes) {
  const moov = boxes(view, 0, bytes.length).find(b => b.type === "moov");
  if (!moov) return null;
  let video = false, unknown = false, sound = false;
  for (const trak of boxes(view, moov.start, moov.end).filter(b => b.type === "trak")) {
    const mdia = child(view, trak, "mdia");
    const hdlr = mdia && child(view, mdia, "hdlr");
    if (!hdlr || hdlr.start + 12 > hdlr.end) {
      unknown = true;
      continue;
    }
    const kind = String.fromCharCode(...bytes.subarray(hdlr.start + 8, hdlr.start + 12));
    if (kind === "vide") video = true;
    if (kind !== "soun") continue;
    sound = true;
    const minf = child(view, mdia, "minf");
    const stbl = minf && child(view, minf, "stbl");
    if (stbl) return stbl;
  }
  return video && !sound && !unknown ? NO_AUDIO_TRACK : null;
}

export const NO_AUDIO_TRACK = "This video has no audio track. Choose a video with sound or an audio file.";

// decodeAudioData detaches the buffer. Check the first box size before
// decoding so a rejected WAV or MP3 doesn't trigger another full file read.
// Zero means "to the end" and one introduces a 64-bit size.
export function mayBeMp4(buffer) {
  if (buffer.byteLength < 8) return false;
  const size = new DataView(buffer).getUint32(0);
  return size === 0 || size === 1 || (size >= 8 && size <= buffer.byteLength);
}

// Only used after the browser could not decode the original container. A
// missing audio track and a codec this browser cannot play need different help.
export function audioFallback(input) {
  const adts = readTrack(input);
  if (adts === NO_AUDIO_TRACK) throw new DOMException(NO_AUDIO_TRACK, "EncodingError");
  return adts;
}

export function mp4AudioToAdts(input) {
  const adts = readTrack(input);
  return adts === NO_AUDIO_TRACK ? null : adts;
}

function readTrack(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    const stbl = soundTrack(view, bytes);
    if (!stbl || stbl === NO_AUDIO_TRACK) return stbl;
    const stsd = child(view, stbl, "stsd"), stsz = child(view, stbl, "stsz"), stsc = child(view, stbl, "stsc");
    const stco = child(view, stbl, "stco"), co64 = child(view, stbl, "co64");
    if (!stsd || !stsz || !stsc || !(stco || co64)) return null;
    // Only AAC ('mp4a') sound descriptions.
    if (String.fromCharCode(...bytes.subarray(stsd.start + 12, stsd.start + 16)) !== "mp4a") return null;
    const config = audioConfig(bytes, stsd.start, stsd.end);
    if (!config) return null;

    const fixed = view.getUint32(stsz.start + 4), count = view.getUint32(stsz.start + 8);
    if (!count || count > 4_000_000) return null;
    const sizes = new Uint32Array(count);
    for (let i = 0; i < count; i++) sizes[i] = fixed || view.getUint32(stsz.start + 12 + i * 4);

    const chunks = stco || co64, chunkCount = view.getUint32(chunks.start + 4);
    const offsets = new Array(chunkCount);
    for (let i = 0; i < chunkCount; i++) {
      offsets[i] = stco ? view.getUint32(stco.start + 8 + i * 4) : Number(view.getBigUint64(co64.start + 8 + i * 8));
    }
    const runs = [];
    for (let i = 0, n = view.getUint32(stsc.start + 4); i < n; i++) {
      const at = stsc.start + 8 + i * 12;
      runs.push({ first: view.getUint32(at), perChunk: view.getUint32(at + 4) });
    }
    if (!runs.length) return null;

    let total = 0;
    for (const size of sizes) total += size + 7;
    const out = new Uint8Array(total);
    let sample = 0, w = 0;
    for (let c = 0; c < chunkCount && sample < count; c++) {
      let run = runs[0];
      for (const r of runs) if (r.first <= c + 1) run = r;
      let at = offsets[c];
      for (let s = 0; s < run.perChunk && sample < count; s++, sample++) {
        const size = sizes[sample], frame = size + 7;
        if (at + size > bytes.length || frame > 0x1fff) return null;
        out[w] = 0xff;
        out[w + 1] = 0xf1;
        out[w + 2] = ((config.objectType - 1) << 6) | (config.rate << 2) | (config.channels >> 2);
        out[w + 3] = ((config.channels & 3) << 6) | (frame >> 11);
        out[w + 4] = (frame >> 3) & 0xff;
        out[w + 5] = ((frame & 7) << 5) | 0x1f;
        out[w + 6] = 0xfc;
        out.set(bytes.subarray(at, at + size), w + 7);
        w += frame;
        at += size;
      }
    }
    return sample === count ? out.buffer : null;
  } catch {
    return null;
  }
}
