import { missingMp4Audio } from "./edit-video/cut-short.js";

const tag = (bytes, at = 0) => String.fromCharCode(...bytes.subarray(at, at + 4));
const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

// Decoders can read a partial copy without failing, so look for proof in
// the file first. A stated length alone proves nothing: trimming an MP3 or FLAC
// without re-encoding can leave the old length in a file that is whole. Those
// two are refused only if they also stop inside a frame, as a copy that stopped
// does. Returns what the file is, or null for a whole file and for one that
// can't be told apart from a whole one.
export async function incompleteAudio(read, size) {
  const head = await read(0, 16), form = tag(head), type = tag(head, 8);
  if (form === "RIFF") return null; // WAV frames are checked by the PCM reader.
  if (await missingMp4Audio(head, size, read)) return "file";
  if ((form === "RF64" || form === "BW64") && type === "WAVE") return await chunksCut(read, size, RF64) ? "WAV file" : null;
  if (form === "FORM" && /^AIF[FC]$/.test(type)) return await chunksCut(read, size, AIFF) ? "AIFF file" : null;
  if (W64_RIFF.every((byte, i) => head[i] === byte)) return await chunksCut(read, size, W64) ? "W64 file" : null;
  if (form === "OggS") return await oggCut(read, size) ? "Ogg file" : null;
  // Tags can come before the sound in MP3 and FLAC.
  if (!form.startsWith("ID3") && form !== "fLaC" && head[0] !== 0xff) return null;
  let start = 0;
  if (form.startsWith("ID3")) {
    if (head.length < 10 || head.subarray(6, 10).some(byte => byte > 127)) return null;
    start = 10 + ((head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9]) + (head[5] & 0x10 ? 10 : 0);
  }
  if (tag(await read(start, 4)) === "fLaC") return await flacCut(read, size, start + 4) ? "FLAC file" : null;
  return await mp3Cut(read, size, start) ? "MP3 file" : null;
}

// Formats made of chunks that state their size. `stated` is the size of a
// chunk's contents, and 0 or a huge size means the program that wrote it never
// knew. In an AIFF anything near 2 GB or above counts as unknown, which at worst
// misses a cut.
const W64_RIFF = [0x72, 0x69, 0x66, 0x66, 0x2e, 0x91, 0xcf, 0x11, 0xa5, 0xd6, 0x28, 0xdb, 0x04, 0xc1, 0, 0];
const RF64 = { first: 12, head: 8, align: 2, sound: "data", stated: (head) => view(head).getUint32(4, true), unknown: 2 ** 53 };
const AIFF = { first: 12, head: 8, align: 2, sound: "SSND", stated: (head) => view(head).getUint32(4), unknown: 0x7eff0000 };
const W64 = { first: 40, head: 24, align: 8, sound: "data", stated: (head) => Number(view(head).getBigUint64(16, true)) - 24, unknown: 2 ** 53 };
// Room for a program that counts a header in the size. A few milliseconds.
const CHUNK_SLACK = 1024;

async function chunksCut(read, size, { first, head: headBytes, align, sound, stated, unknown }) {
  let long = 0;
  for (let offset = first; offset + headBytes <= size; ) {
    const head = await read(offset, headBytes), id = tag(head), start = offset + headBytes;
    if (head.length < headBytes) return false;
    let length = stated(head);
    // RF64 keeps a size over 4 GB in an earlier chunk.
    if (id === "ds64" && length >= 16) {
      const sizes = await read(start, 16);
      if (sizes.length === 16) long = Number(view(sizes).getBigUint64(8, true));
    }
    if (id === sound) {
      if (length === 0xffffffff && headBytes === 8) length = long;
      return length > 0 && length < unknown && start + length > size + CHUNK_SLACK;
    }
    if (length < 0) return false;
    offset = start + Math.ceil(length / align) * align;
  }
  return false;
}

// Ogg states no length, but each page states its own, and a page is never more
// than 65,307 bytes. A whole file ends where its last page does.
async function oggCut(read, size) {
  // Keep one preceding page so an "OggS" inside a packet is skipped.
  const tail = await read(Math.max(0, size - 131072), 131072);
  const nextPage = from => {
    for (let i = tail.indexOf(0x4f, from); i !== -1; i = tail.indexOf(0x4f, i + 1)) {
      if (tail[i + 1] === 0x67 && tail[i + 2] === 0x67 && tail[i + 3] === 0x53) return i;
    }
    return -1;
  };
  let at = nextPage(0);
  while (at >= 0) {
    if ((tail[at + 4] ?? 0) !== 0 || (tail[at + 5] & 0xf8)) {
      at = nextPage(at + 4);
      continue;
    }
    if (at + 27 > tail.length) return true;
    const count = tail[at + 26], table = tail.subarray(at + 27, at + 27 + count);
    const end = at + 27 + count + table.reduce((sum, bytes) => sum + bytes, 0);
    if (end >= tail.length) return end > tail.length;
    at = nextPage(end);
  }
  return false;
}

const MP3_RATES = [[44100, 48000, 32000], [22050, 24000, 16000], [11025, 12000, 8000]];
const MP3_KBPS = [
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
];
const MP3_MAX_FRAME = 1441;

function mp3Frame(bytes, at) {
  if (at + 4 > bytes.length || bytes[at] !== 0xff || (bytes[at + 1] & 0xe6) !== 0xe2) return null;
  const version = [2, null, 1, 0][(bytes[at + 1] >> 3) & 3], rate = MP3_RATES[version]?.[(bytes[at + 2] >> 2) & 3];
  const kbps = MP3_KBPS[version ? 1 : 0][bytes[at + 2] >> 4];
  if (!rate || !kbps) return null;
  const length = Math.floor(((version ? 72000 : 144000) * kbps) / rate) + ((bytes[at + 2] >> 1) & 1);
  return { version, rate, length, mono: bytes[at + 3] >> 6 === 3 };
}

// Most encoders put the size of the whole recording in the first MP3 frame.
async function mp3Cut(read, size, start) {
  const head = await read(start, 64), first = mp3Frame(head, 0);
  if (!first) return false;
  const info = 4 + (first.version ? (first.mono ? 9 : 17) : (first.mono ? 17 : 32));
  if (head.length < info + 16 || !/^(Xing|Info)$/.test(tag(head, info))) return false;
  const flags = view(head).getUint32(info + 4);
  // The size comes after the frame count, if there is one.
  if (!(flags & 2)) return false;
  const stated = start + view(head).getUint32(info + (flags & 1 ? 12 : 8));
  if (stated <= size) return false;
  // Require at least three consecutive frames at the original sample rate.
  const from = Math.max(start, size - 8 * MP3_MAX_FRAME), tail = await read(from, size - from);
  for (let i = 0; i < tail.length; i++) {
    let at = i, frames = 0;
    for (let frame; (frame = mp3Frame(tail, at)) && frame.version === first.version && frame.rate === first.rate; frames++) at += frame.length;
    if (frames < 3) continue;
    // The file stops inside a frame that it says it has, or inside the few
    // bytes that begin one.
    return at > tail.length ? from + at <= stated : at < tail.length && at + 4 > tail.length;
  }
  return false;
}

// The remainder of `bytes` for a CRC of `width` bits, as FLAC computes it.
function crc(bytes, width, poly) {
  const top = 1 << (width - 1), mask = (1 << width) - 1;
  let sum = 0;
  for (const byte of bytes) {
    sum ^= byte << (width - 8);
    for (let bit = 0; bit < 8; bit++) sum = (sum & top ? (sum << 1) ^ poly : sum << 1) & mask;
  }
  return sum;
}

// A FLAC file states its number of samples first, and each frame says where it
// belongs and ends with a checksum.
async function flacCut(read, size, start) {
  const info = await read(start, 38);
  if (info.length < 38 || (info[0] & 0x7f) !== 0) return false;
  const blockSize = view(info).getUint16(6), maxFrame = view(info).getUint32(10) & 0xffffff, channels = ((info[16] >> 1) & 7) + 1;
  const total = (info[17] & 15) * 2 ** 32 + view(info).getUint32(18);
  if (!total) return false;
  const from = Math.max(start + 38, size - (maxFrame || blockSize * channels * 4) - 64);
  const tail = await read(from, Math.max(0, size - from));
  for (let at = tail.length - 6; at >= 0; at--) {
    const end = flacFrameEnd(tail, at, blockSize, channels);
    if (end !== null) return end < total && crc(tail.subarray(at), 16, 0x8005) !== 0;
  }
  return false;
}

// The sample after the frame whose header is at `at`, or null if none is.
function flacFrameEnd(bytes, at, blockSize, channels) {
  if (bytes[at] !== 0xff || (bytes[at + 1] & 0xfe) !== 0xf8 || bytes[at + 3] & 1) return null;
  const block = bytes[at + 2] >> 4, rate = bytes[at + 2] & 15, layout = bytes[at + 3] >> 4;
  if (!block || rate === 15 || layout > 10 || (layout < 8 ? layout + 1 : 2) !== channels) return null;
  // The frame or sample number is written the way UTF-8 writes a character.
  let next = at + 4, number = bytes[next++];
  if (number >= 0x80) {
    const more = Math.clz32(~(number << 24)) - 1;
    if (more < 1 || more > 6) return null;
    number &= 0x3f >> more;
    for (let i = 0; i < more; i++) {
      if ((bytes[next] & 0xc0) !== 0x80) return null;
      number = number * 64 + (bytes[next++] & 0x3f);
    }
  }
  const sizeAt = next;
  next += (block === 6 ? 1 : block === 7 ? 2 : 0) + (rate === 12 ? 1 : rate > 12 ? 2 : 0);
  if (next >= bytes.length || crc(bytes.subarray(at, next), 8, 0x07) !== bytes[next]) return null;
  const samples = block === 1 ? 192 : block < 6 ? 576 << (block - 2) : block === 6 ? bytes[sizeAt] + 1
    : block === 7 ? view(bytes).getUint16(sizeAt) + 1 : 256 << (block - 8);
  return (bytes[at + 1] & 1 ? number : number * blockSize) + samples;
}
