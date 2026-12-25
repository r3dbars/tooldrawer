import { DEFAULTS, parseWav } from "./voice-wav.mjs";
import { createHash, randomInt } from "node:crypto";
import { crc32, inflateSync } from "node:zlib";
import { HOSTED_MCP_URL, LIBRARY_PROMPT, firstRun } from "../src/connectors.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";

export const clients = { claude: "Claude", chatgpt: "ChatGPT", grokbot: "Grok Bot" };
export const surfaces = ["web", "mac", "windows", "iphone"];
// The mark on the address keeps a tester's calls out of the usage numbers.
export const AUDIT_MCP_URL = HOSTED_MCP_URL + "?td_probe=audit";
export const METHOD = "manual-v5";
export const live = TOOLS_CATALOG.filter(t => t.status === "live");

// Each observation is scoped to one tool, including tools with the same file format.
export const tasks = {
  voice: ["WAV", "Press Play. Did you hear the exact phrase and number?", "plays the same phrase and number"],
  transcribe: ["TXT", "Does the sample transcript follow the recording?", "contains the complete copied transcript"],
  cutout: ["PNG", "Is the subject intact against light and dark backgrounds?", "has transparent space around the subject"],
  "clean-audio": ["WAV", "Compare noisy speech with Cleaned. Is noise lower with clear speech?", "plays the cleaned take through the last word"],
  upscale: ["PNG", "Enlarge a small image. Is detail sharper without tile seams?", "has the chosen larger dimensions and detail"],
  "edit-video": ["video", "Remove a filler and shorten a pause. Does playback skip both cuts?", "plays both cuts in sync through the end"],
  "add-captions": ["video", "Correct a caption and change style. Does the preview show both?", "shows both changes and the last caption in sync"],
  "reframe-video": ["video", "Reframe a wide clip. Does the crop follow the moving subject?", "is vertical 9:16 with the subject visible throughout"],
  "find-moments": ["PNG", "Search for a known scene. Does the selected timestamp seek to it?", "shows that scene from Save frame"],
  "identify-speakers": ["JSON", "Check a two-person recording. Do speaker changes match playback?", "has both speaker labels and matching turn times"],
  "remove-music": ["WAV", "Compare Original and Voice on mixed speech. Is the backing quieter?", "plays the voice stem with speech intact, not the original or music"],
};

const transcript = text => text.toLowerCase().replace(/[^a-z]+/g, " ").trim().replace(/^(and so |and |so )/, "");
const expected = "my fellow americans ask not what your country can do for you ask what you can do for your country";

const UTF8 = new TextDecoder("utf-8", { fatal: true });
const TXT_ALLOWED = /^[A-Za-z \t\r\n\u00a0.,;:!?'"\-—–…()/\u2018\u2019\u201c\u201d]+$/;
const MAX_TXT_BYTES = 512;
const MAX_JSON_BYTES = 16 * 1024 * 1024;
const IS_LE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const AUDIBLE_AMP = 32768 * 10 ** (DEFAULTS.audible_db / 20);
const FLOOR_AMP = 32768 * 10 ** (DEFAULTS.floor_db / 20);
const MIN_WAV_SECONDS = 0.05;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_DEPTHS = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
const PNG_SAMPLES = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const ADAM7 = [[0, 8, 0, 8], [4, 8, 0, 8], [0, 4, 4, 8], [2, 4, 0, 4], [0, 2, 2, 4], [1, 2, 0, 2], [0, 1, 1, 2]];
const MAX_PNG_DIM = 16384;
const MAX_PNG_RAW = 136 * 1024 * 1024;
const ZERO_PAGE = 256;
const NON_VIDEO_BRANDS = new Set(["M4A ", "M4B ", "M4P ", "heic", "heix", "mif1", "avif"]);
const VIDEO_FOURCCS = new Set([
  "avc1", "avc2", "avc3", "avc4", "hvc1", "hev1", "dvh1", "dvhe", "vp08", "vp09", "av01",
  "mp4v", "s263", "h263", "mp2v", "mpeg", "apch", "apcn", "apcs", "apco", "ap4h", "ap4x",
  "mjpa", "mjpb", "jpeg", "dmb1", "png ", "rle ", "raw ", "2vuy", "v210", "icod",
  "dvc ", "dvcp", "dvhp", "dvhq", "svq1", "svq3", "rpza",
]);
const SEGMENT_CHILDREN = new Set([0x114d9b74, 0x1549a966, 0x1654ae6b, 0x1f43b675, 0x1c53bb6b, 0x1254c367, 0x1043a770, 0x1941a469]);
const INVALID_EBML_IDS = new Set([0x80, 0xff, 0x4000, 0x7fff, 0x200000, 0x3fffff, 0x10000000, 0x1fffffff]);

const readU24 = (buf, at) => (buf[at] << 16) | (buf[at + 1] << 8) | buf[at + 2];
function readU64(buf, at) {
  const big = buf.readBigUInt64BE(at);
  return big <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(big) : null;
}
function toBuffer(bytes) {
  if (Buffer.isBuffer(bytes)) return bytes;
  if (bytes instanceof Uint8Array) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return null;
}
function decodeUtf8(buf) {
  try { return UTF8.decode(buf); } catch { return null; }
}
function printableAscii(buf, start, end) {
  for (let i = start; i < end; i++) if (buf[i] < 0x20 || buf[i] > 0x7e) return false;
  return true;
}
function boxTypeOk(buf, start) {
  for (let i = 0; i < 4; i++) {
    const b = buf[start + i];
    if ((b < 0x20 || b > 0x7e) && !(i === 0 && b === 0xa9)) return false;
  }
  return true;
}
function hasNonZeroSlice(buf, start, end) {
  let i = start;
  const end4 = end - 3;
  for (; i < end4; i += 4) if ((buf[i] | buf[i + 1] | buf[i + 2] | buf[i + 3]) !== 0) return true;
  for (; i < end; i++) if (buf[i] !== 0) return true;
  return false;
}

// Normal exports find signal immediately. If overlapping ranges would scan
// more than one file, index nonzero pages once (4 bytes per 256 input bytes).
function createZeroScanner(buf) {
  let budget = buf.length, prefix;
  return (start, end) => {
    if ((budget -= end - start) >= 0 || end - start < ZERO_PAGE * 2) return hasNonZeroSlice(buf, start, end);
    if (!prefix) {
      prefix = new Uint32Array(Math.floor(buf.length / ZERO_PAGE) + 1);
      for (let i = 1; i < prefix.length; i++) {
        prefix[i] = prefix[i - 1] + Number(hasNonZeroSlice(buf, (i - 1) * ZERO_PAGE, i * ZERO_PAGE));
      }
    }
    const first = Math.ceil(start / ZERO_PAGE), last = Math.floor(end / ZERO_PAGE);
    return prefix[first] !== prefix[last] || hasNonZeroSlice(buf, start, first * ZERO_PAGE) ||
      hasNonZeroSlice(buf, last * ZERO_PAGE, end);
  };
}

function scanPcmChunk(pcm, len, channels, st) {
  const clipRun = st.clipRun;
  if (channels === 1) {
    let { minL: min, maxL: max, runL: run, loud } = st;
    for (let i = 0; i < len; i++) {
      const s = pcm[i];
      if (s < min) min = s;
      if (s > max) max = s;
      const a = s < 0 ? -s : s;
      if (a >= FLOOR_AMP) loud++;
      if (a >= 32767) { if (++run >= clipRun) return false; } else run = 0;
    }
    st.minL = min; st.maxL = max; st.runL = run; st.loud = loud;
    return true;
  }
  let { minL, maxL, minR, maxR, runL, runR, loud } = st;
  for (let i = 0; i + 1 < len; i += 2) {
    const l = pcm[i], r = pcm[i + 1];
    if (l < minL) minL = l;
    if (l > maxL) maxL = l;
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    const al = l < 0 ? -l : l, ar = r < 0 ? -r : r;
    if (al >= FLOOR_AMP || ar >= FLOOR_AMP) loud++;
    if (al >= 32767) { if (++runL >= clipRun) return false; } else runL = 0;
    if (ar >= 32767) { if (++runR >= clipRun) return false; } else runR = 0;
  }
  st.minL = minL; st.maxL = maxL; st.minR = minR; st.maxR = maxR; st.runL = runL; st.runR = runR; st.loud = loud;
  return true;
}

function scanPcm16(id, buf, start, end, channels, sampleRate) {
  const sampleCount = (end - start) / 2;
  // Cleanup quantizes at 48 kHz. Allow a transient shorter than the
  // equivalent full-scale run at the speech tool's 24 kHz.
  const clipRun = id === "clean-audio" ? Math.max(DEFAULTS.clip_run, Math.ceil(DEFAULTS.clip_run * sampleRate / 24000)) : DEFAULTS.clip_run;
  const st = { clipRun, minL: 32767, maxL: -32768, minR: 32767, maxR: -32768, runL: 0, runR: 0, loud: 0 };
  if (IS_LE && ((buf.byteOffset + start) & 1) === 0) {
    if (!scanPcmChunk(new Int16Array(buf.buffer, buf.byteOffset + start, sampleCount), sampleCount, channels, st)) return false;
  } else {
    const chunk = new Int16Array(4096);
    for (let base = 0; base < sampleCount; base += 4096) {
      const n = Math.min(4096, sampleCount - base);
      for (let i = 0; i < n; i++) chunk[i] = buf.readInt16LE(start + (base + i) * 2);
      if (!scanPcmChunk(chunk, n, channels, st)) return false;
    }
  }
  const minLoudFrames = Math.max(8, Math.round(sampleRate * 0.005));
  if (st.loud < minLoudFrames) return false;
  const peakL = -st.minL > st.maxL ? -st.minL : st.maxL;
  if (channels === 1) return peakL >= AUDIBLE_AMP && st.maxL - st.minL >= AUDIBLE_AMP;
  const peakR = -st.minR > st.maxR ? -st.minR : st.maxR;
  return Math.max(peakL, peakR) >= AUDIBLE_AMP && Math.max(st.maxL - st.minL, st.maxR - st.minR) >= AUDIBLE_AMP;
}

function validWav(id, buf) {
  const wav = parseWav(buf);
  const channels = id === "remove-music" ? 2 : 1;
  if (wav.problems.length || !(wav.duration_s >= MIN_WAV_SECONDS) || !wav.fmt || !wav.data) return;
  if (wav.fmt.format !== 1 || wav.fmt.bits !== 16 || wav.fmt.channels !== channels) return;
  if (wav.fmt.sample_rate < 8000 || wav.fmt.sample_rate > 192000) return;
  let offset = 12, fmts = 0, datas = 0;
  while (offset + 8 <= buf.length) {
    if (!printableAscii(buf, offset, offset + 4)) return;
    const tag = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const next = offset + 8 + size + (size & 1);
    if (next > buf.length) return;
    if (tag === "fmt ") {
      fmts++;
      // parseWav reads only the first word of an extensible subtype.
      if (buf.readUInt16LE(offset + 8) === 0xfffe && (size < 40 ||
          buf.readUInt16LE(offset + 24) < 22 || buf.readUInt16LE(offset + 24) + 18 > size ||
          buf.toString("hex", offset + 32, offset + 48) !== "0100000000001000800000aa00389b71")) return;
    }
    else if (tag === "data") {
      if (fmts !== 1) return;
      datas++;
    }
    offset = next;
  }
  if (offset !== buf.length || fmts !== 1 || datas !== 1) return;
  if (!scanPcm16(id, buf, wav.data.start, wav.data.end, channels, wav.fmt.sample_rate)) return;
  return wav.duration_s;
}

function validTxt(buf) {
  if (!buf.length || buf.length > MAX_TXT_BYTES) return false;
  const text = decodeUtf8(buf);
  return text !== null && TXT_ALLOWED.test(text) && transcript(text) === expected;
}

function validSpeakersJson(buf) {
  if (!buf.length || buf.length > MAX_JSON_BYTES) return false;
  const text = decodeUtf8(buf);
  if (text === null) return false;
  let data;
  try { data = JSON.parse(text); } catch { return false; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  if (data.speakerCount !== 2 || !Array.isArray(data.turns) || data.turns.length < 2) return false;
  const bySpeaker = new Map(), turnIds = new Set();
  let maxEnd = 0, prevStart = -1;
  for (const t of data.turns) {
    if (!t || typeof t !== "object" || Array.isArray(t)) return false;
    if (!Number.isFinite(t.start) || t.start < 0 || !Number.isFinite(t.end) || t.end <= t.start || t.start < prevStart) return false;
    prevStart = t.start;
    if (t.id !== undefined) {
      if (typeof t.id !== "string" || !t.id.trim() || turnIds.has(t.id)) return false;
      turnIds.add(t.id);
    }
    if (t.durationSec !== undefined && (!Number.isFinite(t.durationSec) || t.durationSec <= 0 ||
        Math.abs(t.durationSec - (t.end - t.start)) > 0.05)) return false;
    if (t.speaker !== undefined && (typeof t.speaker !== "string" || !t.speaker.trim())) return false;
    if (t.end > maxEnd) maxEnd = t.end;
    if (t.speakerId === null && data.transcriptAligned === true && t.speaker === "Unknown") continue;
    if (typeof t.speakerId !== "string" || !t.speakerId.trim()) return false;
    let stat = bySpeaker.get(t.speakerId);
    if (!stat) bySpeaker.set(t.speakerId, stat = { count: 0, speakingSec: 0 });
    stat.count++;
    stat.speakingSec += t.end - t.start;
    if (t.speaker !== undefined) {
      if (stat.label !== undefined && t.speaker !== stat.label) return false;
      stat.label = t.speaker;
    }
  }
  if (bySpeaker.size !== 2) return false;
  if (data.durationSec !== undefined && (!Number.isFinite(data.durationSec) || data.durationSec <= 0 ||
      (data.transcriptAligned !== true && maxEnd > data.durationSec + 0.1))) return false;
  if (data.speakers !== undefined) {
    if (!Array.isArray(data.speakers) || data.speakers.length !== 2) return false;
    const listed = new Set();
    // Like summarizeSpeakers, exclude unassigned turns and count overlapping voices separately.
    const total = [...bySpeaker.values()].reduce((sum, stat) => sum + stat.speakingSec, 0);
    if (!Number.isFinite(total)) return false;
    for (const s of data.speakers) {
      if (!s || typeof s !== "object" || Array.isArray(s)) return false;
      const stat = typeof s.id === "string" && s.id.trim() ? bySpeaker.get(s.id) : null;
      if (!stat || listed.has(s.id)) return false;
      if (s.label !== undefined) {
        if (typeof s.label !== "string" || !s.label.trim()) return false;
        if (stat.label !== undefined && stat.label !== s.label) return false;
      }
      if (s.turnCount !== undefined && (!Number.isInteger(s.turnCount) || s.turnCount !== stat.count)) return false;
      if (s.speakingSec !== undefined && (!Number.isFinite(s.speakingSec) || s.speakingSec <= 0 ||
          Math.abs(s.speakingSec - stat.speakingSec) > Math.max(0.05, stat.count * 0.002))) return false;
      if (s.share !== undefined && (!Number.isFinite(s.share) || s.share < 0 || s.share > 1 ||
          Math.abs(s.share - stat.speakingSec / total) > 0.0001)) return false;
      const { sampleStartSec: start, sampleEndSec: end } = s;
      if (start !== undefined || end !== undefined) {
        // Edits can retain an existing preview within 50 ms of the new turn.
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start ||
            !data.turns.some(t => t.speakerId === s.id && start >= t.start - 0.05 && end <= t.end + 0.05)) return false;
      }
      listed.add(s.id);
    }
    if (listed.size !== 2) return false;
  }
  return true;
}

function pngPasses(width, height, bitsPerPixel, interlace) {
  if (interlace === 0) {
    const rowBytes = Math.ceil((width * bitsPerPixel) / 8);
    return { totalBytes: height * (1 + rowBytes), passes: [{ width, rows: height, rowBytes }] };
  }
  const passes = [];
  let totalBytes = 0;
  for (const [x0, dx, y0, dy] of ADAM7) {
    const pw = width > x0 ? Math.ceil((width - x0) / dx) : 0;
    const ph = height > y0 ? Math.ceil((height - y0) / dy) : 0;
    if (!pw || !ph) continue;
    const rowBytes = Math.ceil((pw * bitsPerPixel) / 8);
    passes.push({ width: pw, rows: ph, rowBytes });
    totalBytes += ph * (1 + rowBytes);
  }
  return { totalBytes, passes };
}

function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function checkIndexedPass(raw, pos, width, rows, rowBytes, bitDepth, plteEntries) {
  const prev = new Uint8Array(rowBytes), cur = new Uint8Array(rowBytes);
  const mask = (1 << bitDepth) - 1;
  for (let y = 0; y < rows; y++) {
    const f = raw[pos++];
    if (f > 4) return -1;
    for (let i = 0; i < rowBytes; i++) {
      const a = i > 0 ? cur[i - 1] : 0, b = prev[i], c = i > 0 ? prev[i - 1] : 0;
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? ((a + b) >> 1) : paeth(a, b, c);
      cur[i] = (raw[pos + i] + pred) & 0xff;
    }
    if (bitDepth === 8) {
      for (let i = 0; i < width; i++) if (cur[i] >= plteEntries) return -1;
    } else {
      for (let i = 0, px = 0; i < rowBytes && px < width; i++) {
        for (let shift = 8 - bitDepth; shift >= 0 && px < width; shift -= bitDepth, px++) {
          if (((cur[i] >> shift) & mask) >= plteEntries) return -1;
        }
      }
    }
    prev.set(cur);
    pos += rowBytes;
  }
  return pos;
}

function validPng(buf) {
  if (buf.length < 57 || !buf.subarray(0, 8).equals(PNG_SIG)) return false;
  let offset = 8, ihdr = null, plteEntries = 0, sawPlte = false, idatState = 0, sawIdat = false, sawIend = false;
  const idatChunks = [];
  let compressedBytes = 0;
  while (offset < buf.length) {
    if (sawIend || offset + 12 > buf.length) return false;
    const len = buf.readUInt32BE(offset);
    if (len > 0x7fffffff) return false;
    for (let i = offset + 4; i < offset + 8; i++) {
      const c = buf[i];
      if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122))) return false;
    }
    const dataStart = offset + 8, dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) return false;
    if (buf.readUInt32BE(dataEnd) !== crc32(buf.subarray(offset + 4, dataEnd))) return false;
    const type = buf.toString("ascii", offset + 4, offset + 8);
    const data = buf.subarray(dataStart, dataEnd);
    if (offset === 8 && type !== "IHDR") return false;
    if (type === "IHDR") {
      if (ihdr || len !== 13) return false;
      const width = data.readUInt32BE(0), height = data.readUInt32BE(4);
      const bitDepth = data[8], colorType = data[9], interlace = data[12];
      if (!width || width > MAX_PNG_DIM || !height || height > MAX_PNG_DIM) return false;
      if (data[10] !== 0 || data[11] !== 0 || (interlace !== 0 && interlace !== 1)) return false;
      if (!PNG_DEPTHS[colorType]?.includes(bitDepth)) return false;
      ihdr = { width, height, bitDepth, colorType, interlace, samples: PNG_SAMPLES[colorType] };
    } else if (type === "PLTE") {
      if (sawPlte || idatState !== 0 || !len || len % 3 !== 0 || len > 768) return false;
      if (ihdr.colorType === 0 || ihdr.colorType === 4) return false;
      sawPlte = true;
      plteEntries = len / 3;
    } else if (type === "IDAT") {
      if (idatState === 2) return false;
      idatState = 1;
      sawIdat = true;
      compressedBytes += len;
      if (compressedBytes > MAX_PNG_RAW * 2 || idatChunks.length >= 65536) return false;
      if (len > 0) idatChunks.push(data);
    } else if (type === "IEND") {
      if (len !== 0) return false;
      sawIend = true;
    } else {
      // Unknown critical chunks (uppercase first letter) are invalid per ISO/IEC 15948.
      if ((buf[offset + 4] & 0x20) === 0) return false;
      if (idatState === 1) idatState = 2;
    }
    offset = dataEnd + 4;
  }
  if (!ihdr || !sawIend || !sawIdat || !idatChunks.length) return false;
  if (ihdr.colorType === 3 && (!sawPlte || plteEntries > (1 << ihdr.bitDepth))) return false;
  const { totalBytes, passes } = pngPasses(ihdr.width, ihdr.height, ihdr.samples * ihdr.bitDepth, ihdr.interlace);
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0 || totalBytes > MAX_PNG_RAW) return false;
  const idat = idatChunks.length === 1 ? idatChunks[0] : Buffer.concat(idatChunks);
  let raw;
  try {
    const res = inflateSync(idat, { info: true, maxOutputLength: totalBytes });
    if (res.engine.bytesWritten !== idat.length) return false;
    raw = res.buffer;
  } catch {
    return false;
  }
  if (raw.length !== totalBytes) return false;
  let pos = 0;
  for (const { width, rows, rowBytes } of passes) {
    if (ihdr.colorType === 3) {
      pos = checkIndexedPass(raw, pos, width, rows, rowBytes, ihdr.bitDepth, plteEntries);
      if (pos < 0) return false;
    } else {
      const step = 1 + rowBytes;
      for (let y = 0; y < rows; y++, pos += step) if (raw[pos] > 4) return false;
    }
  }
  return pos === raw.length;
}

function readBox(buf, at, end, allowOpenEnd = false) {
  if (at + 8 > end || !boxTypeOk(buf, at + 4)) return null;
  let size = buf.readUInt32BE(at), head = 8;
  const type = buf.toString("latin1", at + 4, at + 8);
  if (size === 1) {
    if (at + 16 > end) return null;
    size = readU64(buf, at + 8);
    if (size === null) return null;
    head = 16;
  } else if (size === 0) {
    if (!allowOpenEnd) return null;
    size = end - at;
  }
  if (size < head || at + size > end) return null;
  return { type, boxStart: at, start: at + head, end: at + size };
}

function parseBoxes(buf, start, end, limit = 4096, allowOpenEnd = false) {
  const out = [];
  let at = start;
  while (at < end) {
    if (out.length >= limit) return null;
    const box = readBox(buf, at, end, allowOpenEnd);
    if (!box) return null;
    out.push(box);
    at = box.end;
  }
  return at === end ? out : null;
}

const findBox = (list, type) => list.find(b => b.type === type);

function inMdat(mdats, start, end) {
  let lo = 0, hi = mdats.length - 1, idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (mdats[mid].start <= start) { idx = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return idx >= 0 && end <= mdats[idx].end;
}

function validateStbl(buf, stbl, mdats, isVideo, hasNonZero) {
  const kids = parseBoxes(buf, stbl.start, stbl.end);
  if (!kids) return null;
  const stsd = findBox(kids, "stsd"), stts = findBox(kids, "stts"), stsc = findBox(kids, "stsc");
  const stsz = findBox(kids, "stsz"), stco = findBox(kids, "stco"), offsets = stco || findBox(kids, "co64");
  if (!stsd || !stts || !stsc || !stsz || !offsets || stsd.end - stsd.start < 8) return null;
  const entryCount = buf.readUInt32BE(stsd.start + 4);
  if (entryCount < 1 || entryCount > 256) return null;
  for (let i = 0, ep = stsd.start + 8; i < entryCount; i++) {
    const entry = readBox(buf, ep, stsd.end);
    if (!entry) return null;
    if (isVideo && (entry.end - entry.start < 78 || !VIDEO_FOURCCS.has(entry.type) ||
        !buf.readUInt16BE(entry.start + 24) || !buf.readUInt16BE(entry.start + 26))) return null;
    ep = entry.end;
  }
  if (stts.end - stts.start < 8 || stsz.end - stsz.start < 12) return null;
  const sttsEntries = buf.readUInt32BE(stts.start + 4);
  if (8 + sttsEntries * 8 > stts.end - stts.start) return null;
  const same = buf.readUInt32BE(stsz.start + 4), count = buf.readUInt32BE(stsz.start + 8);
  if (count === 0) {
    if (sttsEntries || stsc.end - stsc.start < 8 || offsets.end - offsets.start < 8 ||
        buf.readUInt32BE(stsc.start + 4) || buf.readUInt32BE(offsets.start + 4)) return null;
    return { count: 0, nonZero: false };
  }
  if (same === 0 && 12 + count * 4 > stsz.end - stsz.start) return null;
  if (isVideo) {
    let sttsSamples = 0, sttsDur = 0;
    for (let i = 0; i < sttsEntries; i++) {
      const c = buf.readUInt32BE(stts.start + 8 + i * 8);
      sttsSamples += c;
      sttsDur += c * buf.readUInt32BE(stts.start + 12 + i * 8);
    }
    if (sttsSamples !== count || !(sttsDur > 0)) return null;
  }
  if (stsc.end - stsc.start < 8 || offsets.end - offsets.start < 8) return null;
  const runCount = buf.readUInt32BE(stsc.start + 4);
  if (!runCount || 8 + runCount * 12 > stsc.end - stsc.start) return null;
  for (let i = 0, prevFirst = 0; i < runCount; i++) {
    const first = buf.readUInt32BE(stsc.start + 8 + i * 12);
    const per = buf.readUInt32BE(stsc.start + 12 + i * 12);
    const descIdx = buf.readUInt32BE(stsc.start + 16 + i * 12);
    if ((i === 0 ? first !== 1 : first <= prevFirst) || !per || descIdx < 1 || descIdx > entryCount) return null;
    prevFirst = first;
  }
  const short = Boolean(stco), chunks = buf.readUInt32BE(offsets.start + 4);
  if (!chunks || buf.readUInt32BE(stsc.start + 8 + (runCount - 1) * 12) > chunks || 8 + chunks * (short ? 4 : 8) > offsets.end - offsets.start) return null;
  let sample = 0, run = 0, totalBytes = 0, nonZero = false;
  for (let chunk = 0; chunk < chunks; chunk++) {
    while (run + 1 < runCount && buf.readUInt32BE(stsc.start + 8 + (run + 1) * 12) <= chunk + 1) run++;
    const until = sample + buf.readUInt32BE(stsc.start + 12 + run * 12);
    if (until > count) return null;
    let chunkBytes = same * (until - sample);
    if (!same) for (let i = sample; i < until; i++) chunkBytes += buf.readUInt32BE(stsz.start + 12 + i * 4);
    if (!Number.isSafeInteger(chunkBytes)) return null;
    const off = short ? buf.readUInt32BE(offsets.start + 8 + chunk * 4) : readU64(buf, offsets.start + 8 + chunk * 8);
    if (off === null) return null;
    if (chunkBytes > 0) {
      if (off < 0 || off + chunkBytes > buf.length || !inMdat(mdats, off, off + chunkBytes)) return null;
      if (isVideo && !nonZero && hasNonZero(off, off + chunkBytes)) nonZero = true;
      totalBytes += chunkBytes;
    }
    sample = until;
  }
  return sample === count && totalBytes > 0 ? { count, nonZero } : null;
}

function validSidx(buf, box) {
  const len = box.end - box.start;
  if (len < 24) return false;
  const ver = buf[box.start];
  if (ver !== 0 && ver !== 1) return false;
  const head = ver === 1 ? 32 : 24;
  if (len < head || !buf.readUInt32BE(box.start + 8)) return false;
  const first = ver === 1 ? readU64(buf, box.start + 20) : buf.readUInt32BE(box.start + 16);
  const refs = buf.readUInt16BE(box.start + head - 2);
  if (first === null || head + refs * 12 > len) return false;
  let bytes = first;
  for (let i = 0; i < refs; i++) bytes += buf.readUInt32BE(box.start + head + i * 12) & 0x7fffffff;
  return Number.isSafeInteger(bytes) && box.end + bytes <= buf.length;
}

function validMp4(buf) {
  if (buf.length < 32) return false;
  const top = parseBoxes(buf, 0, buf.length, 131072, true);
  if (!top || top[0]?.type !== "ftyp") return false;
  const ftyp = top[0], ftypLen = ftyp.end - ftyp.start;
  if (ftypLen < 8 || ftypLen % 4 !== 0 || !printableAscii(buf, ftyp.start, ftyp.start + 4)) return false;
  if (NON_VIDEO_BRANDS.has(buf.toString("latin1", ftyp.start, ftyp.start + 4))) return false;
  const moovs = top.filter(b => b.type === "moov"), mdats = top.filter(b => b.type === "mdat" && b.end > b.start);
  if (moovs.length !== 1 || !mdats.length) return false;
  const moovKids = parseBoxes(buf, moovs[0].start, moovs[0].end);
  const mvhd = moovKids && findBox(moovKids, "mvhd");
  if (!mvhd || mvhd.end - mvhd.start < 96) return false;
  const mvhdVer = buf[mvhd.start];
  if ((mvhdVer !== 0 && mvhdVer !== 1) || (mvhdVer === 1 && mvhd.end - mvhd.start < 108)) return false;
  if (!buf.readUInt32BE(mvhd.start + (mvhdVer === 1 ? 20 : 12))) return false;
  const mvex = findBox(moovKids, "mvex"), trexDefaults = new Map();
  if (mvex) {
    const mvexKids = parseBoxes(buf, mvex.start, mvex.end);
    if (!mvexKids) return false;
    for (const trex of mvexKids.filter(b => b.type === "trex")) {
      if (trex.end - trex.start < 24) return false;
      trexDefaults.set(buf.readUInt32BE(trex.start + 4), buf.readUInt32BE(trex.start + 16));
    }
  }
  const hasNonZero = createZeroScanner(buf), videoTrackIds = new Set();
  let flatVideoSamples = 0, flatVideoNonZero = false;
  for (const trak of moovKids.filter(b => b.type === "trak")) {
    const trakKids = parseBoxes(buf, trak.start, trak.end);
    const tkhd = trakKids && findBox(trakKids, "tkhd"), mdia = trakKids && findBox(trakKids, "mdia");
    if (!tkhd || !mdia || tkhd.end - tkhd.start < 84) return false;
    const tkVer = buf[tkhd.start];
    if ((tkVer !== 0 && tkVer !== 1) || (tkVer === 1 && tkhd.end - tkhd.start < 96)) return false;
    const trackId = buf.readUInt32BE(tkhd.start + (tkVer === 1 ? 20 : 12));
    const mdiaKids = trackId ? parseBoxes(buf, mdia.start, mdia.end) : null;
    const mdhd = mdiaKids && findBox(mdiaKids, "mdhd"), hdlr = mdiaKids && findBox(mdiaKids, "hdlr"), minf = mdiaKids && findBox(mdiaKids, "minf");
    if (!mdhd || !hdlr || !minf || hdlr.end - hdlr.start < 24) return false;
    const mdVer = buf[mdhd.start];
    if ((mdVer !== 0 && mdVer !== 1) || mdhd.end - mdhd.start < (mdVer === 1 ? 36 : 24) ||
        !buf.readUInt32BE(mdhd.start + (mdVer === 1 ? 20 : 12))) return false;
    const kind = buf.toString("latin1", hdlr.start + 8, hdlr.start + 12);
    if (kind !== "vide" && kind !== "soun") continue;
    const minfKids = parseBoxes(buf, minf.start, minf.end);
    const stbl = minfKids && findBox(minfKids, "stbl");
    const res = stbl && validateStbl(buf, stbl, mdats, kind === "vide", hasNonZero);
    if (!res) return false;
    if (kind === "vide") {
      videoTrackIds.add(trackId);
      if (res.count > 0) { flatVideoSamples += res.count; flatVideoNonZero ||= res.nonZero; }
    }
  }
  if (!videoTrackIds.size) return false;
  for (const sidx of top.filter(b => b.type === "sidx")) if (!validSidx(buf, sidx)) return false;
  let fragVideoSamples = 0, fragVideoNonZero = false, mdatIdx = 0;
  const moofs = top.filter(b => b.type === "moof");
  for (const moof of moofs) {
    while (mdatIdx < mdats.length && mdats[mdatIdx].boxStart < moof.end) mdatIdx++;
    const moofKids = parseBoxes(buf, moof.start, moof.end);
    const mfhd = moofKids && findBox(moofKids, "mfhd"), trafs = moofKids ? moofKids.filter(b => b.type === "traf") : [];
    if (!mfhd || mfhd.end - mfhd.start < 8 || !trafs.length) return false;
    let moofCursor = null;
    for (const traf of trafs) {
      const trafKids = parseBoxes(buf, traf.start, traf.end);
      const tfhd = trafKids && findBox(trafKids, "tfhd");
      if (!tfhd || tfhd.end - tfhd.start < 8) return false;
      const tfFlags = readU24(buf, tfhd.start + 1), trackId = buf.readUInt32BE(tfhd.start + 4);
      const hasBase = Boolean(tfFlags & 0x000001), defaultMoof = Boolean(tfFlags & 0x020000);
      let p = tfhd.start + 8, baseOffset = null, defSize = null;
      if (hasBase) {
        if (p + 8 > tfhd.end) return false;
        baseOffset = readU64(buf, p);
        if (baseOffset === null) return false;
        p += 8;
      }
      if (tfFlags & 0x000002) p += 4;
      if (tfFlags & 0x000008) p += 4;
      if (tfFlags & 0x000010) { if (p + 4 > tfhd.end) return false; defSize = buf.readUInt32BE(p); p += 4; }
      if (tfFlags & 0x000020) p += 4;
      if (p > tfhd.end) return false;
      const trafBase = hasBase ? baseOffset : (defaultMoof || moofCursor === null ? moof.boxStart : moofCursor);
      let trunCursor = null;
      for (const trun of trafKids.filter(b => b.type === "trun")) {
        if (trun.end - trun.start < 8) return false;
        const trFlags = readU24(buf, trun.start + 1), sampleCount = buf.readUInt32BE(trun.start + 4);
        let q = trun.start + 8, dataOffset = null;
        if (trFlags & 0x000001) { if (q + 4 > trun.end) return false; dataOffset = buf.readInt32BE(q); q += 4; }
        if (trFlags & 0x000004) q += 4;
        const hasDur = Boolean(trFlags & 0x000100), hasSize = Boolean(trFlags & 0x000200);
        const stride = (hasDur ? 4 : 0) + (hasSize ? 4 : 0) + (trFlags & 0x000400 ? 4 : 0) + (trFlags & 0x000800 ? 4 : 0);
        if (q + sampleCount * stride > trun.end) return false;
        let total = 0;
        if (hasSize) {
          const sizeOff = hasDur ? 4 : 0;
          for (let i = 0; i < sampleCount; i++) total += buf.readUInt32BE(q + i * stride + sizeOff);
        } else total = (defSize ?? trexDefaults.get(trackId) ?? 0) * sampleCount;
        if (!Number.isSafeInteger(total)) return false;
        if (total > 0) {
          let dataStart;
          if (dataOffset !== null) dataStart = trafBase + dataOffset;
          else if (trunCursor !== null) dataStart = trunCursor;
          else if (hasBase || defaultMoof) dataStart = trafBase;
          else if (moofCursor !== null) dataStart = moofCursor;
          else if (mdats[mdatIdx]) dataStart = mdats[mdatIdx].start;
          else return false;
          const dataEnd = dataStart + total;
          if (!Number.isSafeInteger(dataEnd) || dataStart < 0 || dataEnd > buf.length ||
              !inMdat(mdats, dataStart, dataEnd)) return false;
          trunCursor = moofCursor = dataEnd;
          if (videoTrackIds.has(trackId) && sampleCount > 0) {
            fragVideoSamples += sampleCount;
            if (!fragVideoNonZero && hasNonZero(dataStart, dataEnd)) fragVideoNonZero = true;
          }
        }
      }
    }
  }
  return (flatVideoSamples > 0 && flatVideoNonZero) || (Boolean(mvex) && moofs.length > 0 && fragVideoSamples > 0 && fragVideoNonZero);
}

function readEbmlId(buf, at, end) {
  if (at >= end || !buf[at]) return null;
  const len = Math.clz32(buf[at]) - 23;
  if (len < 1 || len > 4 || at + len > end) return null;
  let id = 0;
  for (let i = 0; i < len; i++) id = id * 256 + buf[at + i];
  return INVALID_EBML_IDS.has(id) ? null : { id, next: at + len };
}

function readEbmlSize(buf, at, end) {
  if (at >= end || !buf[at]) return null;
  const len = Math.clz32(buf[at]) - 23;
  if (len < 1 || len > 8 || at + len > end) return null;
  const mask = len === 8 ? 0 : (1 << (8 - len)) - 1;
  let size = buf[at] & mask, allOnes = size === mask;
  for (let i = 1; i < len; i++) {
    const b = buf[at + i];
    size = size * 256 + b;
    if (b !== 0xff) allOnes = false;
  }
  if (allOnes) return { size: -1, unknown: true, next: at + len };
  return Number.isSafeInteger(size) ? { size, unknown: false, next: at + len } : null;
}

function readEbmlUint(buf, start, end) {
  if (end < start || end - start > 8) return null;
  let lo = start;
  while (lo < end && buf[lo] === 0) lo++;
  if (end - lo > 7 || (end - lo === 7 && buf[lo] > 0x1f)) return null;
  let v = 0;
  for (let i = lo; i < end; i++) v = v * 256 + buf[i];
  return v;
}

function readEbmlAscii(buf, start, end) {
  let hi = end;
  while (hi > start && buf[hi - 1] === 0) hi--;
  return printableAscii(buf, start, hi) ? buf.toString("ascii", start, hi) : null;
}

function walkEbmlStrict(buf, start, end, onElem) {
  let at = start;
  while (at < end) {
    const id = readEbmlId(buf, at, end), sz = id && readEbmlSize(buf, id.next, end);
    if (!sz || sz.unknown || sz.next + sz.size > end) return false;
    if (onElem(id.id, sz.next, sz.next + sz.size) === false) return false;
    at = sz.next + sz.size;
  }
  return at === end;
}

function skipEbmlVoids(buf, start, end) {
  let at = start;
  while (at < end) {
    const nextId = readEbmlId(buf, at, end);
    if (!nextId || nextId.id !== 0xec) break;
    const sz = readEbmlSize(buf, nextId.next, end);
    if (!sz || sz.unknown || sz.next + sz.size > end) return -1;
    at = sz.next + sz.size;
  }
  return at;
}

function validWebm(buf) {
  if (buf.length < 32) return false;
  const headId = readEbmlId(buf, 0, buf.length);
  const headSz = headId?.id === 0x1a45dfa3 && readEbmlSize(buf, headId.next, buf.length);
  if (!headSz || headSz.unknown || headSz.next + headSz.size > buf.length) return false;
  let docType = null;
  if (!walkEbmlStrict(buf, headSz.next, headSz.next + headSz.size, (id, s, e) => {
    if (id === 0x4282) { docType = readEbmlAscii(buf, s, e); return docType !== null; }
  })) return false;
  if (docType !== "webm" && docType !== "matroska") return false;
  const at = skipEbmlVoids(buf, headSz.next + headSz.size, buf.length);
  if (at < 0) return false;
  const segId = readEbmlId(buf, at, buf.length);
  const segSz = segId?.id === 0x18538067 && readEbmlSize(buf, segId.next, buf.length);
  if (!segSz) return false;
  const segStart = segSz.next, segEnd = segSz.unknown ? buf.length : segStart + segSz.size;
  if (segEnd > buf.length) return false;
  if (!segSz.unknown && segEnd < buf.length && skipEbmlVoids(buf, segEnd, buf.length) !== buf.length) return false;
  let sawInfo = false, sawTracks = false;
  const videoTracks = new Set(), blockStats = new Map();
  const recordBlock = (start, end) => {
    const trk = readEbmlSize(buf, start, end);
    if (!trk || trk.unknown || trk.size < 1 || trk.next + 3 >= end) return false;
    if (sawTracks && !videoTracks.has(trk.size)) return true;
    let entry = blockStats.get(trk.size);
    if (!entry) {
      if (blockStats.size >= 256) return true;
      blockStats.set(trk.size, entry = { count: 0, nonZero: false });
    }
    entry.count++;
    if (!entry.nonZero && hasNonZeroSlice(buf, trk.next + 3, end)) entry.nonZero = true;
    return true;
  };
  for (let pos = segStart; pos < segEnd;) {
    const elId = readEbmlId(buf, pos, segEnd), elSz = elId && readEbmlSize(buf, elId.next, segEnd);
    if (!elSz) return false;
    if (elId.id === 0x1f43b675) {
      const checkChild = (cid, cs, ce) => {
        if (cid === 0xa3) return recordBlock(cs, ce);
        if (cid === 0xa0) {
          let sawBlock = false;
          return walkEbmlStrict(buf, cs, ce, (bid, bs, be) => bid === 0xa1 ? (sawBlock = true, recordBlock(bs, be)) : undefined) && sawBlock;
        }
      };
      if (elSz.unknown) {
        let c = elSz.next;
        while (c < segEnd) {
          const cid = readEbmlId(buf, c, segEnd);
          if (!cid) return false;
          if (SEGMENT_CHILDREN.has(cid.id)) break;
          const csz = readEbmlSize(buf, cid.next, segEnd);
          if (!csz || csz.unknown || csz.next + csz.size > segEnd || checkChild(cid.id, csz.next, csz.next + csz.size) === false) return false;
          c = csz.next + csz.size;
        }
        pos = c;
        continue;
      }
      if (elSz.next + elSz.size > segEnd || !walkEbmlStrict(buf, elSz.next, elSz.next + elSz.size, checkChild)) return false;
      pos = elSz.next + elSz.size;
      continue;
    }
    if (elSz.unknown || elSz.next + elSz.size > segEnd) return false;
    const s = elSz.next, e = elSz.next + elSz.size;
    if (elId.id === 0x1549a966) {
      if (!walkEbmlStrict(buf, s, e, (iid, is, ie) => {
        if (iid === 0x2ad7b1) { const scale = readEbmlUint(buf, is, ie); return scale !== null && scale > 0; }
        if (iid === 0x4489) {
          const flen = ie - is;
          if (flen !== 4 && flen !== 8) return false;
          const dur = flen === 4 ? buf.readFloatBE(is) : buf.readDoubleBE(is);
          return Number.isFinite(dur) && dur > 0;
        }
      })) return false;
      sawInfo = true;
    } else if (elId.id === 0x1654ae6b) {
      if (!walkEbmlStrict(buf, s, e, (tid, ts, te) => {
        if (tid !== 0xae) return;
        let num = null, type = null, codec = null, w = 0, h = 0;
        const ok = walkEbmlStrict(buf, ts, te, (fid, fs, fe) => {
          if (fid === 0xd7) return (num = readEbmlUint(buf, fs, fe)) !== null;
          if (fid === 0x83) return (type = readEbmlUint(buf, fs, fe)) !== null;
          if (fid === 0x86) return (codec = readEbmlAscii(buf, fs, fe)) !== null && codec.length > 0;
          if (fid === 0xe0) return walkEbmlStrict(buf, fs, fe, (vid, vs, ve) =>
            vid === 0xb0 ? (w = readEbmlUint(buf, vs, ve)) !== null : vid === 0xba ? (h = readEbmlUint(buf, vs, ve)) !== null : undefined);
        });
        if (!ok || !num || !type || !codec) return false;
        if (type === 1) {
          if (!w || !h || !codec.startsWith("V_") || videoTracks.size >= 256) return false;
          if (docType === "webm" && !["V_VP8", "V_VP9", "V_AV1", "V_MPEG4/ISO/AVC", "V_MPEGH/ISO/HEVC"].includes(codec)) return false;
          videoTracks.add(num);
        }
      })) return false;
      sawTracks = true;
    }
    pos = e;
  }
  if (!sawInfo || !videoTracks.size) return false;
  for (const num of videoTracks) {
    const stat = blockStats.get(num);
    if (stat?.count > 0 && stat.nonZero) return true;
  }
  return false;
}

function validVideo(buf) {
  if (buf.length < 32) return false;
  if (buf.toString("latin1", 4, 8) === "ftyp") return validMp4(buf);
  if (buf.readUInt32BE(0) === 0x1a45dfa3) return validWebm(buf);
  return false;
}

export function inspectExport(id, bytes) {
  if (!Object.hasOwn(tasks, id)) return;
  const buf = toBuffer(bytes);
  if (!buf) return;
  const [format] = tasks[id];
  let seconds;
  if (format === "WAV") {
    seconds = validWav(id, buf);
    if (seconds === undefined) return;
  } else if (format === "TXT") {
    if (!validTxt(buf)) return;
  } else if (format === "JSON") {
    if (!validSpeakersJson(buf)) return;
  } else if (format === "PNG") {
    if (!validPng(buf)) return;
  } else if (!validVideo(buf)) {
    return;
  }
  return { id, format, bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex"), seconds };
}

export function target(client, surface) {
  if (!Object.hasOwn(clients, client) || !surfaces.includes(surface))
    throw Error("Choose claude, chatgpt or grokbot and web, mac, windows or iphone.");
  return { client, surface };
}

const versionNumber = value => typeof value === "string" && /^\d+(\.\d+){0,5}$/.test(value) && value.length <= 32;

export async function interview(client, surface, ask, readExport) {
  const record = target(client, surface);
  const choose = async (question, options = ["yes", "no", "unknown"]) => {
    for (;;) {
      const answer = (await ask(question + " [" + options.join("/") + "] ")).trim().toLowerCase();
      if (options.includes(answer)) return answer;
    }
  };
  const panel = question => choose(question, ["inline", "browser", "failed", "blocked", "unknown"]);
  record.setup = await choose(`Use a fresh authorized ${clients[client]} connection on ${surface}. Is ${AUDIT_MCP_URL} connected?`,
    ["yes", "failed", "blocked", "unavailable"]);
  if (record.setup !== "yes") return record;
  record.isolated = await choose("Are MCP calls, panel reports and browser handoffs isolated from usage analytics?");
  if (record.isolated !== "yes") return record;
  const version = (await ask("Client or browser version number (blank if unknown) ")).trim();
  record.version = versionNumber(version) ? version : "unknown";
  record.discovery = await choose('In a fresh chat ask “Can you read a draft aloud?” Did it call ToolDrawer without naming it?');
  record.library = await panel(LIBRARY_PROMPT + " Where did the searchable drawer open?");
  const words = ["river", "garden", "kite", "train", "forest", "castle"];
  const phrase = "The " + words[randomInt(words.length)] + " is number " + randomInt(10, 99) + ".";
  record.phrase = phrase; // Generated here, never supplied by the tester.
  record.tools = {};
  for (const { id, name } of live) {
    const [format, success, saved] = tasks[id];
    const prompt = id === "voice" ? 'Ask ToolDrawer to read “' + phrase + '” aloud.' :
      id === "transcribe" ? firstRun(client) : "Ask ToolDrawer to open " + name + ". Use a short synthetic example.";
    const row = record.tools[id] = { panel: await panel(prompt + " Where did it open?") };
    if (!["inline", "browser"].includes(row.panel)) continue;
    row.result = await choose(success);
    if (row.result !== "yes") continue;
    if (id === "transcribe") {
      const sample = await ask("Paste only the copied built-in sample transcript on one line, or leave blank to skip. ");
      record.sample = !sample.trim() ? "unknown" : transcript(sample) === expected ? "yes" : "no";
      record.private = await choose("Did the transcript stay out of chat before explicit sharing?");
    }
    row.route = await choose("Where did Save deliver the " + format + "?", ["host", "browser", "unavailable", "unknown", "failed"]);
    if (["host", "browser"].includes(row.route)) {
      row.reopened = await choose("Reopen the saved " + format + ". Confirm it " + saved + "?");
      if (row.reopened === "yes") {
        const path = (await ask("Local path to this test export (blank for unverified) ")).trim();
        if (path) {
          const bytes = await readExport(path);
          if (bytes) {
            row.file = inspectExport(id, bytes);
            row.fileCheck = row.file ? "valid" : "invalid";
          } else row.fileCheck = "unreadable";
        }
      }
    }
    row.recovery = await choose(id === "voice"
      ? "Clear the script. Is empty playback prevented and can you play the phrase again after restoring it?"
      : "Try an unreadable " + name + " input. Is it rejected without false success and can you retry with valid input?");
    if (id === "transcribe")
      record.repeat = await choose("In a second chat, did Transcribe open inline and copy the sample again?");
  }
  return record;
}

export function toolOutcome(r, id) {
  const row = r.tools?.[id];
  if (!row) return "pending";
  const checks = [row.result, row.reopened, row.recovery];
  if (id === "transcribe") checks.push(r.sample, r.private, r.repeat);
  if (row.fileCheck === "invalid" || row.panel === "failed" || row.route === "failed" || checks.includes("no")) return "failed";
  if (row.panel === "blocked" || row.route === "unavailable") return "blocked";
  if (row.panel === "browser" || row.route === "browser") return "fallback";
  const file = row.file;
  if (row.panel !== "inline" || row.route !== "host" || !checks.every(c => c === "yes") ||
      row.fileCheck !== "valid" || file?.id !== id || file.format !== tasks[id][0] || typeof file.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes <= 44 ||
      (file.format === "WAV" && (!Number.isFinite(file.seconds) || file.seconds <= 0)) ||
      (id === "voice" && !/^The (river|garden|kite|train|forest|castle) is number [1-9][0-9]\.$/.test(r.phrase))) return "partial";
  if (live.some(t => t.id !== id && r.tools[t.id]?.file?.sha256 === file.sha256)) return "partial";
  return "passed";
}

export function outcome(r) {
  if (r.setup !== "yes") return ["failed", "blocked", "unavailable"].includes(r.setup) ? r.setup : "pending";
  if (["no", "unknown"].includes(r.isolated)) return "blocked";
  const states = live.map(({ id }) => toolOutcome(r, id));
  if (r.discovery === "no" || r.library === "failed" || states.includes("failed")) return "failed";
  if (r.library === "blocked" || states.includes("blocked")) return "blocked";
  if (r.library === "browser" || states.includes("fallback")) return "fallback";
  if (r.isolated !== "yes" || !versionNumber(r.version) || r.discovery !== "yes" || r.library !== "inline" ||
      !states.every(s => s === "passed")) return "partial";
  return "passed";
}

export function latest(records, sha, client, surface) {
  return records.filter(r => r?.method === METHOD && r.sha === sha && r.client === client &&
    r.surface === surface && r.endpoint === AUDIT_MCP_URL &&
    typeof r.checkedAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(r.checkedAt) &&
    Date.parse(r.checkedAt) <= Date.now())
    .sort((a, b) => Date.parse(b.checkedAt) - Date.parse(a.checkedAt))[0];
}
