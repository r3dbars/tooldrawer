// HEIF/HEIC box reader for iPhone stills. ISO-BMFF with HEVC items. No codec.

function u16(b, i) {
  return (b[i] << 8) | b[i + 1];
}
function u32(b, i) {
  return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
}
function u64(b, i) {
  const hi = u32(b, i);
  if (hi > 0x1fffff) return Infinity;
  return hi * 0x100000000 + u32(b, i + 4);
}
function four(b, i) {
  return i + 4 <= b.length ? String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]) : "";
}

function boxes(b, start, end) {
  const out = [];
  for (let i = start; i + 8 <= end; ) {
    let size = u32(b, i);
    const type = four(b, i + 4);
    let hdr = 8;
    if (size === 1) {
      if (i + 16 > end) break;
      size = u64(b, i + 8);
      hdr = 16;
    } else if (size === 0) size = end - i;
    if (!(size >= hdr) || i + size > end) break;
    out.push({ type, payload: i + hdr, end: i + size });
    i += size;
  }
  return out;
}

function full(b, box) {
  return { version: b[box.payload], flags: u32(b, box.payload) & 0xffffff, data: box.payload + 4 };
}

const HEVC = /^(heic|heix|hevc|hevx|heim|heis|hevm|hevs)$/i;
const HEIF = /^(heic|heix|hevc|hevx|heim|heis|hevm|hevs|mif1|msf1|avif|avis)$/i;
const HEVC_ITEM = /^(hvc1|hev1)$/;

export function heifBrand(bytes) {
  return bytes?.length >= 12 && four(bytes, 4) === "ftyp" ? four(bytes, 8) : "";
}

export function looksLikeHeif(bytes) {
  return HEIF.test(heifBrand(bytes));
}

export function isHevcBrand(brand) {
  return HEVC.test(brand);
}

export function shouldDecodeHevc(bytes, source) {
  const brand = heifBrand(bytes);
  if (isHevcBrand(brand) || /^(mif1|msf1)$/i.test(brand)) return true;
  return /^image\/hei[cf]$/i.test(source?.type || "") || /\.(heic|heif)$/i.test(source?.name || "");
}

export function sizeAfter(width, height, transforms) {
  let w = width, h = height;
  for (const t of transforms) if (t.type === "irot" && t.value % 180) [w, h] = [h, w];
  return { width: w, height: h };
}

function readUn(b, p, n) {
  if (n === 0) return [0, p];
  if (n === 2) return [u16(b, p), p + 2];
  if (n === 4) return [u32(b, p), p + 4];
  if (n === 8) return [u64(b, p), p + 8];
  let v = 0;
  for (let i = 0; i < n; i++) v = v * 256 + b[p + i];
  return [v, p + n];
}

function parseMeta(b) {
  const meta = boxes(b, 0, b.length).find((x) => x.type === "meta");
  if (!meta || meta.payload + 4 > meta.end) return null;
  const kids = boxes(b, full(b, meta).data, meta.end);
  const find = (t) => kids.find((x) => x.type === t);
  const items = new Map();
  let primary = 0;
  const pitm = find("pitm");
  if (pitm) {
    const { version, data } = full(b, pitm);
    primary = version ? u32(b, data) : u16(b, data);
  }
  const iinf = find("iinf");
  if (iinf) {
    const { version, data } = full(b, iinf);
    const p = data + (version ? 4 : 2);
    for (const inf of boxes(b, p, iinf.end)) {
      if (inf.type !== "infe") continue;
      const f = full(b, inf);
      let q = f.data;
      const id = f.version >= 3 ? (q += 4, u32(b, q - 4)) : (q += 2, u16(b, q - 2));
      q += 2;
      const type = f.version >= 2 ? four(b, q) : "";
      items.set(id, { id, type, method: 0, base: 0, extents: [], props: [] });
    }
  }
  const iloc = find("iloc");
  if (iloc) {
    const { version, data } = full(b, iloc);
    const offsetSize = b[data] >> 4, lengthSize = b[data] & 0xf;
    const baseSize = b[data + 1] >> 4;
    const indexSize = version === 1 || version === 2 ? b[data + 1] & 0xf : 0;
    let p = data + 2, count;
    if (version < 2) {
      count = u16(b, p);
      p += 2;
    } else {
      count = u32(b, p);
      p += 4;
    }
    for (let i = 0; i < count && p < iloc.end; i++) {
      let id;
      if (version < 2) {
        id = u16(b, p);
        p += 2;
      } else {
        id = u32(b, p);
        p += 4;
      }
      let method = 0;
      if (version === 1 || version === 2) {
        method = b[p + 1] & 0xf;
        p += 2;
      }
      p += 2;
      let base;
      [base, p] = readUn(b, p, baseSize);
      const n = u16(b, p);
      p += 2;
      const extents = [];
      for (let j = 0; j < n; j++) {
        if (indexSize) [, p] = readUn(b, p, indexSize);
        let offset, length;
        [offset, p] = readUn(b, p, offsetSize);
        [length, p] = readUn(b, p, lengthSize);
        extents.push({ offset, length });
      }
      const item = items.get(id) ?? { id, type: "", method, base, extents, props: [] };
      item.method = method;
      item.base = base;
      item.extents = extents;
      items.set(id, item);
    }
  }
  const iprp = find("iprp");
  let ipco = [];
  if (iprp) {
    const pk = boxes(b, iprp.payload, iprp.end);
    const co = pk.find((x) => x.type === "ipco");
    if (co) ipco = boxes(b, co.payload, co.end);
    const ma = pk.find((x) => x.type === "ipma");
    if (ma) {
      const { version, flags, data } = full(b, ma);
      let p = data;
      const n = u32(b, p);
      p += 4;
      const wide = flags & 1;
      for (let i = 0; i < n && p < ma.end; i++) {
        const id = version < 1 ? (p += 2, u16(b, p - 2)) : (p += 4, u32(b, p - 4));
        const k = b[p++];
        const props = [];
        for (let j = 0; j < k && p < ma.end; j++) {
          if (wide) {
            props.push(u16(b, p) & 0x7fff);
            p += 2;
          } else props.push(b[p++] & 0x7f);
        }
        const item = items.get(id);
        if (item) item.props = props.map((i) => ipco[i - 1]).filter(Boolean);
      }
    }
  }
  const refs = new Map();
  const iref = find("iref");
  if (iref) {
    const { version, data } = full(b, iref);
    for (const child of boxes(b, data, iref.end)) {
      let p = child.payload;
      const from = version ? u32(b, p) : u16(b, p);
      p += version ? 4 : 2;
      const n = u16(b, p);
      p += 2;
      const to = [];
      for (let i = 0; i < n; i++) {
        to.push(version ? u32(b, p) : u16(b, p));
        p += version ? 4 : 2;
      }
      refs.set(from, { type: child.type, to });
    }
  }
  if (!primary) {
    for (const [id, item] of items) {
      if (item.type === "grid" || HEVC_ITEM.test(item.type)) {
        primary = id;
        break;
      }
    }
    if (!primary) primary = items.keys().next().value ?? 0;
  }
  return { items, primary, refs, idat: find("idat") };
}

function itemData(b, item, idat) {
  if (!item?.extents?.length) return null;
  const parts = [];
  let total = 0;
  for (const ext of item.extents) {
    if (!(ext.length >= 0) || ext.length > 64e6 || total > 64e6) return null;
    const base = item.method === 1 ? idat?.payload ?? 0 : item.base;
    const start = base + ext.offset, end = start + ext.length;
    if (start < 0 || end > b.length) return null;
    parts.push(b.subarray(start, end));
    total += ext.length;
  }
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function ispeOf(b, item) {
  const box = item?.props.find((p) => p.type === "ispe");
  if (!box || box.payload + 12 > box.end) return null;
  const width = u32(b, box.payload + 4), height = u32(b, box.payload + 8);
  return width > 0 && height > 0 ? { width, height } : null;
}

function transformsOf(b, item) {
  const out = [];
  for (const p of item?.props ?? []) {
    if (p.type === "irot" && p.payload < p.end) out.push({ type: "irot", value: (b[p.payload] & 3) * 90 });
    if (p.type === "imir" && p.payload < p.end) out.push({ type: "imir", value: b[p.payload] & 1 });
  }
  return out;
}

function hvcCOf(b, item) {
  const box = item?.props.find((p) => p.type === "hvcC");
  if (!box) return null;
  let start = box.payload;
  if (box.end - start >= 5 && b[start] === 0 && b[start + 4] === 1) start += 4;
  return box.end - start >= 23 ? b.subarray(start, box.end) : null;
}

function readGrid(data) {
  if (!data || data.length < 8) return null;
  const wide = data[1] & 1, rows = data[2] + 1, cols = data[3] + 1;
  let p = 4;
  if (p + (wide ? 8 : 4) > data.length) return null;
  const width = wide ? u32(data, p) : u16(data, p);
  p += wide ? 4 : 2;
  const height = wide ? u32(data, p) : u16(data, p);
  if (!(rows > 0 && cols > 0 && width > 0 && height > 0) || rows * cols > 64) return null;
  return { rows, cols, width, height };
}

export function heifDisplaySize(bytes) {
  if (!looksLikeHeif(bytes)) return null;
  const meta = parseMeta(bytes);
  const item = meta?.items.get(meta.primary);
  if (!item) return null;
  const ispe = ispeOf(bytes, item);
  let width, height;
  if (ispe) {
    width = ispe.width;
    height = ispe.height;
  } else if (item.type === "grid") {
    const grid = readGrid(itemData(bytes, item, meta.idat));
    if (!grid) return null;
    width = grid.width;
    height = grid.height;
  } else return null;
  return sizeAfter(width, height, transformsOf(bytes, item));
}

function hevcTile(b, item, meta) {
  if (!item || !HEVC_ITEM.test(item.type)) return null;
  const hvcC = hvcCOf(b, item), sample = itemData(b, item, meta.idat), ispe = ispeOf(b, item);
  if (!hvcC || !sample?.length || !ispe) return null;
  return { width: ispe.width, height: ispe.height, hvcC, sample };
}

export function parseHevcStill(bytes) {
  if (!looksLikeHeif(bytes)) return null;
  const meta = parseMeta(bytes);
  const item = meta?.items.get(meta.primary);
  if (!item) return null;
  const transforms = transformsOf(bytes, item);
  if (HEVC_ITEM.test(item.type)) {
    const tile = hevcTile(bytes, item, meta);
    if (!tile) return null;
    return { width: tile.width, height: tile.height, transforms, tiles: [{ ...tile, x: 0, y: 0 }] };
  }
  if (item.type !== "grid") return null;
  const grid = readGrid(itemData(bytes, item, meta.idat));
  const dimg = meta.refs.get(item.id);
  if (!grid || dimg?.type !== "dimg" || !dimg.to.length) return null;
  const tiles = [];
  const n = Math.min(dimg.to.length, grid.rows * grid.cols);
  for (let i = 0; i < n; i++) {
    const tile = hevcTile(bytes, meta.items.get(dimg.to[i]), meta);
    if (!tile) return null;
    tiles.push({ ...tile, x: (i % grid.cols) * tile.width, y: Math.floor(i / grid.cols) * tile.height });
  }
  return { width: grid.width, height: grid.height, transforms, tiles };
}

export function hevcCodec(hvcC) {
  if (!hvcC || hvcC.length < 23) return "";
  const space = hvcC[1] >> 6, tier = (hvcC[1] >> 5) & 1, profile = hvcC[1] & 0x1f;
  let compat = u32(hvcC, 2), reversed = 0;
  for (let i = 0; i < 32; i++) {
    reversed = (reversed << 1) | (compat & 1);
    compat >>>= 1;
  }
  const cons = [hvcC[6], hvcC[7], hvcC[8], hvcC[9], hvcC[10], hvcC[11]];
  while (cons.length && cons[cons.length - 1] === 0) cons.pop();
  return ["hvc1", (space ? "ABC"[space - 1] : "") + profile, (reversed >>> 0).toString(16), (tier ? "H" : "L") + hvcC[12],
    ...cons.map((x) => x.toString(16))].join(".");
}

export function annexB(hvcC, sample) {
  if (!hvcC || hvcC.length < 23 || !sample) return null;
  const lengthSize = (hvcC[21] & 3) + 1, parts = [], start = [0, 0, 0, 1];
  let p = 23;
  const arrays = hvcC[22];
  for (let a = 0; a < arrays && p + 3 <= hvcC.length; a++) {
    p += 1;
    const count = u16(hvcC, p);
    p += 2;
    for (let i = 0; i < count && p + 2 <= hvcC.length; i++) {
      const len = u16(hvcC, p);
      p += 2;
      if (p + len > hvcC.length) return null;
      parts.push(start, hvcC.subarray(p, p + len));
      p += len;
    }
  }
  let i = 0;
  while (i + lengthSize <= sample.length) {
    let len = 0;
    for (let k = 0; k < lengthSize; k++) len = (len << 8) | sample[i + k];
    i += lengthSize;
    if (len <= 0 || i + len > sample.length) break;
    parts.push(start, sample.subarray(i, i + len));
    i += len;
  }
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const part of parts) {
    out.set(part, o);
    o += part.length;
  }
  return out;
}
