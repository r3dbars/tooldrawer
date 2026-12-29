// Finds a video whose copy or download stopped early. The reader skips whatever
// lies past the end of the file, so the rest would pass for a shorter video.
//
// Only bytes count as proof: the file has to name a stretch of picture or sound
// that it does not hold. Stated lengths in seconds are never compared, because
// trimmed, muted and uneven videos often state one that is off.
const WINDOW = 1 << 16, answers = new WeakMap();
// This is an early check before the video reader. Leave unusually large
// indexes to the reader instead of buffering them on a phone.
const MAX_INDEX = 32 * 1024 * 1024;

// One job opens the same file several times. A chosen file never changes, so
// one look is enough.
export async function checkWhole(file) {
  if (!answers.has(file)) answers.set(file, cutShort(file));
  if (await answers.get(file)) throw Object.assign(new Error("The end of this video is missing. Copy or download it again, then use the new copy."),
    { code: "unsupported_format", plain: true });
}

// False also means "cannot tell". Opening the file reports any other problem.
export async function cutShort(file) {
  let from = 0, held = new DataView(new ArrayBuffer(0));
  // Fewer bytes than asked for come back only at the end of the file.
  const read = async (at, length) => {
    if (at < from || at + length > from + held.byteLength) {
      held = new DataView(await file.slice(at, at + Math.max(length, WINDOW)).arrayBuffer());
      from = at;
    }
    return new DataView(held.buffer, at - from, Math.min(length, held.byteLength - at + from));
  };
  try {
    return await ((await read(0, 4)).getUint32(0) === 0x1a45dfa3 ? matroskaCut : mp4Cut)(read, file.size);
  } catch {
    return false;
  }
}

// ---- MP4 and MOV ----
// The box at `at`, which may claim to reach past `room`.
function boxAt(view, at, room) {
  let length = view.getUint32(at), head = 8;
  const type = String.fromCharCode(...[4, 5, 6, 7].map(i => view.getUint8(at + i)));
  if (length === 1) {
    length = Number(view.getBigUint64(at + 8));
    head = 16;
  } else if (!length) length = room;
  if (length < head) throw new Error("Not a box");
  return { type, head, length };
}
function boxesIn(view) {
  const found = [];
  for (let at = 0; at + 8 <= view.byteLength;) {
    if (found.length >= 4096) break;
    const { type, head, length } = boxAt(view, at, view.byteLength - at);
    if (at + length > view.byteLength) break;
    found.push({ type, view: new DataView(view.buffer, view.byteOffset + at + head, length - head) });
    at += length;
  }
  return found;
}
const inside = (view, type) => boxesIn(view).find(box => box.type === type)?.view;

// Audio tools can still use a whole recording when only the pictures after
// it are missing. Require proof from the sound track's own chunk offsets.
// The caller may have the entire file, or just a prefix and a range reader.
export async function missingMp4Audio(bytes, size = bytes.length, read) {
  const type = String.fromCharCode(...bytes.subarray(4, 8));
  if (!["ftyp", "moov", "wide", "free", "mdat"].includes(type)) return false;
  try {
    return await mp4Cut(async (at, count) => {
      const part = at + count <= bytes.length || !read ? bytes.subarray(at, at + count) : await read(at, count);
      return new DataView(part.buffer, part.byteOffset, part.byteLength);
    }, size, true);
  } catch {
    return false; // An unreadable or unfamiliar index is for the decoder.
  }
}

async function mp4Cut(read, size, audioOnly = false) {
  let indexed = false;
  for (let at = 0; at + 8 <= size;) {
    const { type, head, length } = boxAt(await read(at, 16), 0, size - at), end = at + length;
    // An index at the front can be whole when the video after it is not. Without
    // one yet, or between fragments, the box that was cut is the proof.
    // Sound alone only needs that before the index: a file cut before one can never play.
    if (end > size) return (!audioOnly || !indexed) && (type === "mdat" || type === "moof" || type === "moov");
    indexed ||= type === "moov";
    if (type === "moov" && length - head <= MAX_INDEX) {
      const index = await read(at + head, length - head);
      for (const box of boxesIn(index)) {
        if (box.type === "trak" && await missingSamples(box.view, audioOnly, read, size)) return true;
      }
      if (audioOnly || !inside(index, "mvex")) return false;
    }
    if (!audioOnly && type === "sidx" && length - head <= MAX_INDEX && end + listedBytes(await read(at + head, length - head)) > size) return true;
    at = end;
  }
  return false;
}

// Locate the last complete sample the track says should be in the file.
async function missingSamples(trak, audioOnly, read, size) {
  const mdia = inside(trak, "mdia"), kind = inside(mdia, "hdlr").getUint32(8);
  if (kind !== 0x736f756e && (audioOnly || kind !== 0x76696465)) return false; // "soun", "vide"
  const table = inside(inside(mdia, "minf"), "stbl"), sizes = inside(table, "stsz"), runs = inside(table, "stsc");
  const short = inside(table, "stco"), offsets = short ?? inside(table, "co64");
  if (!sizes || !runs || !offsets) return false;
  const same = sizes.getUint32(4), count = sizes.getUint32(8), last = runs.getUint32(4) - 1;
  const chunks = offsets.getUint32(4);
  if (chunks > (offsets.byteLength - 8) / (short ? 4 : 8)) return false;
  let end = 0, lastBytes = 0, sample = 0, run = 0;
  for (let chunk = 0; chunk < chunks && sample < count; chunk++) {
    while (run < last && runs.getUint32(8 + (run + 1) * 12) <= chunk + 1) run++;
    const until = Math.min(count, sample + runs.getUint32(12 + run * 12));
    if (until <= sample) return false;
    let bytes = same * (until - sample);
    if (!same) for (let i = sample; i < until; i++) bytes += sizes.getUint32(12 + i * 4);
    sample = until;
    if (!bytes) continue;
    const stop = bytes + (short ? short.getUint32(8 + chunk * 4) : Number(offsets.getBigUint64(8 + chunk * 8)));
    if (stop > size) return true;
    if (stop > end) {
      end = stop;
      lastBytes = same || sizes.getUint32(8 + sample * 4);
    }
  }
  // A copier can reserve the full size before writing the packets. Require
  // a whole compressed packet and at least 1 KiB of zeroes at its position.
  // Raw PCM silence, trailing file padding and unknown codecs do not count.
  const length = Math.max(1024, lastBytes);
  if (!lastBytes || length > WINDOW || length > end) return false;
  const formats = inside(table, "stsd");
  if (!formats || formats.byteLength < 16 || formats.getUint32(4) !== 1) return false;
  const { type } = boxAt(formats, 8, formats.byteLength - 8);
  if (!["avc1", "avc3", "hvc1", "hev1", "mp4a"].includes(type)) return false;
  const tail = await read(end - length, length);
  return tail.byteLength === length && new Uint8Array(tail.buffer, tail.byteOffset, length).every(byte => byte === 0);
}

// How far past itself a list of fragments says they reach.
function listedBytes(list) {
  const long = list.getUint8(0) > 0, at = long ? 28 : 20;
  let bytes = long ? Number(list.getBigUint64(20)) : list.getUint32(16);
  for (let i = 0; i < list.getUint16(at + 2); i++) bytes += list.getUint32(at + 4 + i * 12) & 0x7fffffff;
  return bytes;
}

// ---- WebM and Matroska ----
const SEGMENT = 0x18538067, CLUSTER = 0x1f43b675, BLOCK = 0xa3, GROUP = 0xa0;

async function matroskaCut(read, size) {
  for (let at = 0; at < size;) {
    const head = await read(at, 12), idBytes = Math.clz32(head.getUint8(0)) - 23, sizeBytes = Math.clz32(head.getUint8(idBytes)) - 23;
    if (idBytes > 4 || sizeBytes > 8) return false;
    let id = 0, length = head.getUint8(idBytes) & (0xff >> sizeBytes), open = length === 0xff >> sizeBytes;
    for (let i = 0; i < idBytes; i++) id = id * 256 + head.getUint8(i);
    for (let i = 1; i < sizeBytes; i++) {
      const byte = head.getUint8(idBytes + i);
      length = length * 256 + byte;
      open &&= byte === 0xff;
    }
    at += idBytes + sizeBytes;
    // A live recording never learns how long these are, so look at what they hold.
    if (id === SEGMENT || id === CLUSTER && open) continue;
    if (open) return false;
    at += length;
    if (at > size) return id === CLUSTER || id === BLOCK || id === GROUP;
  }
  return false;
}
