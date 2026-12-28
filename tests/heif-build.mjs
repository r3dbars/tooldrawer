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

// A grid referencing two copies of the supplied HEVC tile.
export function heifTileGrid(tile, { cols = 2, rows = 1, width = tile.width * cols, count = cols * rows } = {}) {
  const grid = concat(new Uint8Array([0, 0, rows - 1, cols - 1]), u16b(width), u16b(tile.height * rows));
  const item = (id, type) => fullBox("infe", 2, 0, [u16b(id), u16b(0), ascii(type), new Uint8Array([0])]);
  const iinf = fullBox("iinf", 0, 0, [u16b(3), item(1, "grid"), item(2, "hvc1"), item(3, "hvc1")]);
  const extent = (id, start, n) => concat(u16b(id), u16b(1), u16b(0), u16b(1), u32b(start), u32b(n));
  const n = tile.sample.length;
  const iloc = fullBox("iloc", 1, 0, [new Uint8Array([0x44, 0]), u16b(3),
    extent(1, 0, grid.length), extent(2, grid.length, n), extent(3, grid.length + n, n)]);
  const idat = box("idat", [grid, tile.sample, tile.sample]);
  const ids = Array.from({ length: count }, (_, i) => u16b(2 + i % 2));
  const iref = fullBox("iref", 0, 0, box("dimg", [u16b(1), u16b(count), ...ids]));
  const size = (w, h) => fullBox("ispe", 0, 0, [u32b(w), u32b(h)]);
  const ipco = box("ipco", [size(width, tile.height * rows), size(tile.width, tile.height), box("hvcC", tile.hvcC)]);
  const ipma = fullBox("ipma", 0, 0, [u32b(3), u16b(1), new Uint8Array([1, 1]),
    u16b(2), new Uint8Array([2, 2, 3]), u16b(3), new Uint8Array([2, 2, 3])]);
  const meta = fullBox("meta", 0, 0, [fullBox("pitm", 0, 0, u16b(1)), iinf, iloc, idat, iref, box("iprp", [ipco, ipma])]);
  return concat(box("ftyp", [ascii("heic"), u32b(0), ascii("mif1"), ascii("heic")]), meta);
}

export function heifWithIdat({ width = 32, height = 24, rotation = 0, clap, rotateFirst = false,
  sample = new Uint8Array([0, 0, 0, 8, 0, 0, 0, 1, 0, 1, 2, 3]), hvcC } = {}) {
  const record = hvcC ?? new Uint8Array(32);
  if (!hvcC) {
    record[0] = 1;
    record[21] = 3;
  }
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
  const props = [ispe, irot, hvcBox];
  if (clap) props.splice(rotateFirst ? 2 : 1, 0, box("clap", clap.map(u32b)));
  const ipma = fullBox("ipma", 0, 0, [u32b(1), u16b(1), new Uint8Array([props.length, ...props.map((_, i) => i + 1)])]);
  const iprp = box("iprp", [box("ipco", props), ipma]);
  const hdlr = fullBox("hdlr", 0, 0, concat(u32b(0), ascii("pict"), u32b(0), u32b(0), u32b(0), ascii("ToolDrawer"), new Uint8Array([0])));
  const pitm = fullBox("pitm", 0, 0, u16b(1));
  const meta = fullBox("meta", 0, 0, concat(hdlr, pitm, iinf, iloc, idat, iprp));
  return concat(box("ftyp", concat(ascii("heic"), u32b(0), ascii("mif1"), ascii("heic"))), meta);
}

// An iPhone-style still: a grid item that lists its tiles, one shared hvcC and,
// when `profile` is given, a color profile on the grid or on each tile.
export function heifGrid({ rows, cols, tile = [640, 896], width, height, rotation = 0, mirror, profile, profileOn = "grid", hvcC, sample }) {
  const n = rows * cols, record = hvcC ?? new Uint8Array(32);
  if (!hvcC) {
    record[0] = 1;
    record[21] = 3;
  }
  sample ??= new Uint8Array([0, 0, 0, 4, 0x26, 1, 0, 1]);
  const wide = width > 65535 || height > 65535, size = wide ? u32b : u16b;
  const grid = concat(new Uint8Array([0, wide ? 1 : 0, rows - 1, cols - 1]), size(width), size(height));
  const props = [
    fullBox("ispe", 0, 0, concat(u32b(tile[0]), u32b(tile[1]))),
    box("hvcC", record),
    fullBox("ispe", 0, 0, concat(u32b(width), u32b(height))),
    box("irot", new Uint8Array([(rotation / 90) & 3])),
  ];
  const onTile = [1, 2], onGrid = [3, 4];
  if (mirror !== undefined) onGrid.push(props.push(box("imir", new Uint8Array([mirror]))));
  if (profile) {
    const text = concat(...Array.from(profile, (c) => new Uint8Array([0, c.charCodeAt(0)])));
    (profileOn === "grid" ? onGrid : onTile).push(props.push(box("colr", concat(ascii("prof"), text))));
  }
  const ids = Array.from({ length: n }, (_, i) => i + 1), gridId = n + 1;
  const infe = (id, type) => fullBox("infe", 2, 0, concat(u16b(id), u16b(0), ascii(type), new Uint8Array([0])));
  const place = (id, offset, length) => concat(u16b(id), u16b(1), u16b(0), u16b(1), u32b(offset), u32b(length));
  const uses = (id, list) => concat(u16b(id), new Uint8Array([list.length, ...list]));
  const meta = fullBox("meta", 0, 0, concat(
    fullBox("hdlr", 0, 0, concat(u32b(0), ascii("pict"), u32b(0), u32b(0), u32b(0), ascii("ToolDrawer"), new Uint8Array([0]))),
    fullBox("pitm", 0, 0, u16b(gridId)),
    fullBox("iinf", 0, 0, concat(u16b(n + 1), ...ids.map((id) => infe(id, "hvc1")), infe(gridId, "grid"))),
    fullBox("iloc", 1, 0, concat(new Uint8Array([0x44, 0]), u16b(n + 1),
      ...ids.map((id) => place(id, 0, sample.length)), place(gridId, sample.length, grid.length))),
    box("idat", concat(sample, grid)),
    fullBox("iref", 0, 0, concat(
      box("dimg", concat(u16b(gridId), u16b(n), ...ids.map(u16b))),
      // A second reference from the same photo must not hide its tiles.
      box("cdsc", concat(u16b(gridId), u16b(1), u16b(1))),
    )),
    box("iprp", concat(box("ipco", concat(...props)),
      fullBox("ipma", 0, 0, concat(u32b(n + 1), ...ids.map((id) => uses(id, onTile)), uses(gridId, onGrid))))),
  ));
  return concat(box("ftyp", concat(ascii("heic"), u32b(0), ascii("mif1"), ascii("heic"))), meta);
}
