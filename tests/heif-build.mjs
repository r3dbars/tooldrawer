function concat(...parts) {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const b = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    b.set(p, o);
    o += p.length;
  }
  return b;
}
function u16b(n) {
  return new Uint8Array([(n >> 8) & 255, n & 255]);
}
function u32b(n) {
  return new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
}
function ascii(s) {
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
export function box(type, payload) {
  const body = payload instanceof Uint8Array ? payload : concat(...payload);
  return concat(u32b(8 + body.length), ascii(type), body);
}
export function fullBox(type, version, flags, payload) {
  const head = new Uint8Array([version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]);
  return box(type, concat(head, payload instanceof Uint8Array ? payload : concat(...payload)));
}

// A HEIF still whose header is enough for heifDisplaySize (ispe + irot).
export function heifHeader({ width = 64, height = 48, rotation = 0, brand = "heic" } = {}) {
  const ispe = fullBox("ispe", 0, 0, concat(u32b(width), u32b(height)));
  const irot = box("irot", new Uint8Array([(rotation / 90) & 3]));
  const infe = fullBox("infe", 2, 0, concat(u16b(1), u16b(0), ascii("hvc1"), new Uint8Array([0])));
  const iinf = fullBox("iinf", 0, 0, concat(u16b(1), infe));
  const ipma = fullBox("ipma", 0, 0, concat(u32b(1), u16b(1), new Uint8Array([2, 1, 2])));
  const iprp = box("iprp", concat(box("ipco", concat(ispe, irot)), ipma));
  const hdlr = fullBox("hdlr", 0, 0, concat(u32b(0), ascii("pict"), u32b(0), u32b(0), u32b(0), ascii("ToolDrawer"), new Uint8Array([0])));
  const pitm = fullBox("pitm", 0, 0, u16b(1));
  const meta = fullBox("meta", 0, 0, concat(hdlr, pitm, iinf, iprp));
  const ftyp = box("ftyp", concat(ascii(brand), u32b(0), ascii("mif1"), ascii(brand)));
  return concat(ftyp, meta);
}

export function withIrot(bytes, quarterTurns) {
  const out = bytes.slice();
  for (let i = 0; i + 5 <= out.length; i++) {
    if (out[i] === 0x69 && out[i + 1] === 0x72 && out[i + 2] === 0x6f && out[i + 3] === 0x74) {
      out[i + 4] = quarterTurns & 3;
      return out;
    }
  }
  throw new Error("no irot box");
}

export function heifWithIdat({ width = 32, height = 24, rotation = 0, sample = new Uint8Array([0, 0, 0, 8, 0, 0, 0, 1, 0, 1, 2, 3]), hvcC } = {}) {
  const record = hvcC ?? new Uint8Array(32).fill(0);
  record[0] = 1;
  record[21] = 3;
  record[22] = 0;
  const ispe = fullBox("ispe", 0, 0, concat(u32b(width), u32b(height)));
  const irot = box("irot", new Uint8Array([(rotation / 90) & 3]));
  const hvcBox = box("hvcC", record);
  const infe = fullBox("infe", 2, 0, concat(u16b(1), u16b(0), ascii("hvc1"), new Uint8Array([0])));
  const iinf = fullBox("iinf", 0, 0, concat(u16b(1), infe));
  const iloc = fullBox("iloc", 1, 0, concat(
    new Uint8Array([0x44, 0x00]),
    u16b(1), u16b(1), new Uint8Array([0x00, 0x01]), u16b(0), u16b(1), u32b(0), u32b(sample.length),
  ));
  const idat = box("idat", sample);
  const ipma = fullBox("ipma", 0, 0, concat(u32b(1), u16b(1), new Uint8Array([3, 1, 2, 3])));
  const iprp = box("iprp", concat(box("ipco", concat(ispe, irot, hvcBox)), ipma));
  const hdlr = fullBox("hdlr", 0, 0, concat(u32b(0), ascii("pict"), u32b(0), u32b(0), u32b(0), ascii("ToolDrawer"), new Uint8Array([0])));
  const pitm = fullBox("pitm", 0, 0, u16b(1));
  const meta = fullBox("meta", 0, 0, concat(hdlr, pitm, iinf, iloc, idat, iprp));
  return concat(box("ftyp", concat(ascii("heic"), u32b(0), ascii("mif1"), ascii("heic"))), meta);
}
