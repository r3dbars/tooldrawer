// The browser and CLI both accept a partial picture on some decoders.
// Only reject a copy when the file itself says that bytes are missing.
export async function incompleteImage(file, head) {
  head ??= new DataView(await file.slice(0, 12).arrayBuffer());
  if (await cutOffPng(file, head)) return "PNG";
  if (await cutOffJpeg(file, head)) return "JPEG";
  if (await cutOffWebp(file, head)) return "WebP";
  if (await cutOffGif(file, head)) return "GIF";
  return null;
}

// A decoder can fill the missing rows of a partial JPEG with transparent
// pixels. Most pictures end in FF D9. For photos with extra data after the
// picture, skip the metadata (which can contain a complete thumbnail) and
// look for the end marker in the image data, a block at a time.
async function cutOffJpeg(file, head) {
  if (head.byteLength < 3 || head.getUint16(0) !== 0xffd8 || head.getUint8(2) !== 0xff) return false;
  const tail = new DataView(await file.slice(-2).arrayBuffer());
  if (tail.getUint16(0) === 0xffd9) return false;
  let block = new Uint8Array(0), base = 0;
  const byte = async at => {
    if (at >= base + block.length && at < file.size) {
      base = at;
      block = new Uint8Array(await file.slice(at, at + 65536).arrayBuffer());
    }
    return block[at - base];
  };
  let at = 2;
  while (at < file.size) {
    if (await byte(at++) !== 0xff) return false; // leave unknown layouts to the decoder
    let marker;
    do { marker = await byte(at++); } while (marker === 0xff);
    if (marker === 0xd9) return false;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (at + 2 > file.size) return true;
    const length = (await byte(at)) * 256 + await byte(at + 1);
    if (length < 2) return false;
    at += length;
    if (marker === 0xda) break; // start of scan
  }
  while (at < file.size) {
    await byte(at);
    const next = block.indexOf(0xff, at - base);
    if (next < 0) at = base + block.length;
    else {
      at = base + next + 1;
      if (await byte(at) === 0xd9) return false;
    }
  }
  return true;
}

// A PNG that is still being copied has a good header, and browsers draw the rows
// that arrived without an error. A whole one ends in an IEND chunk, so the last
// 12 bytes settle it. When something else is there, such as data added after the
// picture, step from chunk to chunk by length and look for IEND.
const IEND = 0x49454e44;
export async function cutOffPng(file, head) {
  const read = async (from, to) => new DataView(await file.slice(from, to).arrayBuffer());
  head ??= await read(0, 8);
  if (head.byteLength < 8 || head.getUint32(0) !== 0x89504e47 || head.getUint32(4) !== 0x0d0a1a0a) return false;
  const tail = await read(-12);
  if (tail.byteLength === 12 && tail.getUint32(0) === 0 && tail.getUint32(4) === IEND) return false;
  // Skip large chunks without ever loading the whole picture into memory.
  let block, base = 0;
  for (let at = 8; at + 8 <= file.size;) {
    if (!block || at + 8 > base + block.byteLength) {
      base = at;
      block = await read(base, base + 65536);
    }
    const size = block.getUint32(at - base);
    if (!size && block.getUint32(at - base + 4) === IEND) return false;
    at += 12 + size;
  }
  return true;
}
// A WebP states its own length in its first 12 bytes. Anything after it is fine.
export async function cutOffWebp(file, head) {
  head ??= new DataView(await file.slice(0, 12).arrayBuffer());
  return head.byteLength === 12 && head.getUint32(0) === 0x52494646 && head.getUint32(8) === 0x57454250 &&
    8 + head.getUint32(4, true) > file.size;
}
// A GIF has no total length, but each block states its own. Step to the end of
// the first picture, the only one these tools use. Later frames, the end marker
// and data added after the picture don't matter.
export async function cutOffGif(file, head) {
  let block = new Uint8Array(head?.buffer ?? await file.slice(0, 12).arrayBuffer()), base = 0;
  if (!/^GIF8[79]a/.test(String.fromCharCode(...block.subarray(0, 6)))) return false;
  const byte = async (at) => {
    if (at < file.size && at >= base + block.length) {
      base = at;
      block = new Uint8Array(await file.slice(at, at + 65536).arrayBuffer());
    }
    return block[at - base]; // undefined past the end of the file
  };
  const colors = (flags) => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
  let at = 13 + colors(await byte(10));
  for (;;) {
    const kind = await byte(at), picture = kind === 0x2c;
    if (picture) at += 11 + colors(await byte(at + 9));
    else if (kind === 0x21) at += 2;
    else return kind === undefined; // anything else is for the decoder
    let size, last;
    while ((size = await byte(at))) at += 1 + (last = size);
    // If a short block ends exactly at EOF, the picture may be complete
    // except for the terminator. Let the decoder decide.
    if (size === undefined) return !(picture && at === file.size && last < 255);
    if (picture) return false;
    at++;
  }
}

// Chrome can refuse a PNG as a bitmap yet show it in an <img> with its damaged
// rows missing. Each chunk of pixels ends in a checksum, so a wrong one proves
// the damage. A browser that only lacks a bitmap decoder keeps the fallback.
export async function damagedPng(file) {
  const bytes = new Uint8Array(await file.arrayBuffer()), view = new DataView(bytes.buffer);
  if (bytes.length < 8 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a) return false;
  const table = Uint32Array.from({ length: 256 }, (_, n) => {
    for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n;
  });
  for (let at = 8; at + 12 <= bytes.length;) {
    const end = at + 8 + view.getUint32(at);
    if (end + 4 > bytes.length) return false; // refuseCutOff settles a missing end
    if (view.getUint32(at + 4) === 0x49444154) { // IDAT
      let sum = -1;
      for (let i = at + 4; i < end; i++) sum = table[(sum ^ bytes[i]) & 255] ^ (sum >>> 8);
      if ((~sum >>> 0) !== view.getUint32(end)) return true;
    }
    at = end + 4;
  }
  return false;
}
