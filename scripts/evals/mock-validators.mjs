// Pure offline validator helpers used by scripts/evals/mock-overlay.mjs.
// Contains zero eval case ids, labels, or repo mutations.
import { crc32, inflateSync } from "node:zlib";

export const FORBIDDEN_TELEMETRY_KEYS = new Set([
  "transcript", "prompt", "filepath", "filename", "inputpath", "outputpath", "usertext", "content", "email", "snippet", "text", "body",
]);
const ALLOWED_AUDIT_ROUTE_RE = /^https:\/\/tooldrawer\.app\/[a-z][a-z0-9-]*(?:\?td_probe=audit)?$/i;
const TELEMETRY_LEAK_RE = /[\w.%+-]+@(?:[a-z0-9-]+\.)+[a-z]{2,}|(?:^|[\s"'=])(?:\/Users\/|\/home\/|\/private\/var\/|\/var\/folders\/|\/tmp\/|[A-Za-z]:\\)|\b\d{3}-\d{4}\b|\bDOB\s+\d{4}-\d{2}-\d{2}\b/i;
const EXTERNAL_URL_RE = /https?:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[^\s"']*)?/i;

export function findTelemetryLeak(node, keyPath = "", leafKey = "") {
  if (node == null) return null;
  if (typeof node === "string") {
    if (TELEMETRY_LEAK_RE.test(node)) return `Content or path leak at ${keyPath}`;
    if (EXTERNAL_URL_RE.test(node) && !(leafKey === "route" && ALLOWED_AUDIT_ROUTE_RE.test(node))) {
      return `Unexpected URL in telemetry at ${keyPath}`;
    }
    return null;
  }
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const hit = findTelemetryLeak(node[i], `${keyPath}[${i}]`, leafKey);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      const next = keyPath ? `${keyPath}.${k}` : k;
      if (FORBIDDEN_TELEMETRY_KEYS.has(k.toLowerCase())) return `Forbidden telemetry content field: ${next}`;
      const hit = findTelemetryLeak(v, next, k.toLowerCase());
      if (hit) return hit;
    }
  }
  return null;
}

export function isStrictOrderedLifecycle(expected, observed) {
  if (!Array.isArray(expected) || !Array.isArray(observed) || expected.length !== observed.length) return false;
  for (let i = 0; i < expected.length; i++) if (expected[i] !== observed[i]) return false;
  let state = "idle";
  let completedExports = 0;
  for (const ev of observed) {
    if (ev === "td_run_started") {
      state = "running";
    } else if (ev === "td_run_finished.ready" || ev === "td_run_finished.step_complete") {
      if (state !== "running") return false;
      state = "ready";
    } else if (ev.startsWith("td_run_finished.")) {
      if (state !== "running") return false;
      state = "failed";
    } else if (ev === "td_export.requested") {
      if (state !== "ready") return false;
      state = "export_requested";
    } else if (ev === "td_export.browser_started" || ev === "td_export.host_confirmed") {
      if (state !== "ready" && state !== "export_requested") return false;
      state = "exported";
      completedExports++;
    } else if (ev.startsWith("td_export.")) {
      if (state !== "ready" && state !== "export_requested") return false;
    }
  }
  return completedExports > 0;
}

const REGEX_PREV_KEYWORDS = new Set([
  "return", "throw", "case", "in", "of", "typeof", "void", "delete", "new", "yield", "await", "else", "do",
]);
const CTRL_PAREN_KEYWORDS = new Set(["if", "while", "for", "with"]);

function prevWord(out) {
  const trimmed = out.trimEnd();
  const m = /([A-Za-z_$][\w$]*)$/.exec(trimmed);
  return m ? m[1] : "";
}

function canStartRegex(out, closedCtrlParen) {
  if (closedCtrlParen) return true;
  const trimmed = out.trimEnd();
  if (!trimmed) return true;
  if (trimmed.endsWith("++") || trimmed.endsWith("--")) return false;
  const last = trimmed[trimmed.length - 1];
  if ("=([{:;,!&|?+-*%^~<>}".includes(last)) return true;
  return REGEX_PREV_KEYWORDS.has(prevWord(trimmed));
}

export function stripJsComments(source) {
  let out = "";
  let i = 0;
  let quote = null;
  let closedCtrlParen = false;
  const parenStack = [];
  const templateBraceDepths = [];
  let braceDepth = 0;

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (quote === "`") {
      out += ch;
      if (ch === "\\" && i + 1 < source.length) { out += next; i += 2; continue; }
      if (ch === "$" && next === "{") {
        out += next;
        i += 2;
        braceDepth++;
        templateBraceDepths.push(braceDepth);
        quote = null;
        closedCtrlParen = false;
        continue;
      }
      if (ch === "`") quote = null;
      i++;
      continue;
    }

    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < source.length) { out += next; i += 2; continue; }
      if (ch === quote) quote = null;
      i++;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      closedCtrlParen = false;
      out += ch;
      i++;
      continue;
    }

    if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i += 2;
      continue;
    }

    if (ch === "/" && next && next !== "/" && next !== "*" && canStartRegex(out, closedCtrlParen)) {
      out += ch;
      i++;
      closedCtrlParen = false;
      let inClass = false;
      while (i < source.length) {
        const rc = source[i];
        out += rc;
        if (rc === "\\" && i + 1 < source.length) out += source[++i];
        else if (rc === "[") inClass = true;
        else if (rc === "]") inClass = false;
        else if (rc === "/" && !inClass) { i++; break; }
        else if (rc === "\n") { i++; break; }
        i++;
      }
      continue;
    }

    if (ch === "(") {
      parenStack.push(CTRL_PAREN_KEYWORDS.has(prevWord(out)));
      closedCtrlParen = false;
    } else if (ch === ")") {
      closedCtrlParen = Boolean(parenStack.pop());
    } else if (ch === "{") {
      braceDepth++;
      closedCtrlParen = false;
    } else if (ch === "}") {
      const resumeTemplate = templateBraceDepths.length > 0 && templateBraceDepths[templateBraceDepths.length - 1] === braceDepth;
      braceDepth = Math.max(0, braceDepth - 1);
      if (resumeTemplate) { templateBraceDepths.pop(); quote = "`"; }
      closedCtrlParen = false;
    } else if (!/\s/.test(ch)) {
      closedCtrlParen = false;
    }

    out += ch;
    i++;
  }
  return out;
}

export function hasEmptyCompositionNext(source, toolId) {
  const escaped = toolId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const entryRe = new RegExp(`(?:["']${escaped}["']|(?<![\\w$-])${escaped}(?![\\w$-]))\\s*:\\s*\\{([\\s\\S]*?)\\}`, "m");
  const match = entryRe.exec(stripJsComments(source));
  return Boolean(match && /\bnext\s*:\s*\[\s*\]/.test(match[1]));
}

export function loadAssetsUsesModelName(cliCode) {
  const fnMatch = /\b(?:function\s+loadAssets|const\s+loadAssets\s*=|let\s+loadAssets\s*=)\b[\s\S]*?\{([\s\S]*?)\n\}/.exec(cliCode)
    ?? /\b(?:function\s+loadAssets|const\s+loadAssets\s*=|let\s+loadAssets\s*=)\b[^{]*\{([^}]*)\}/.exec(cliCode);
  if (!fnMatch) return false;
  return /\b[A-Za-z_$][\w$]*\.set\(\s*[A-Za-z_$][\w$]*\.name\b/.test(fnMatch[1]);
}

function splitUnquotedSegments(line) {
  const segments = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      cur += ch;
      if (quote === '"' && ch === "\\" && i + 1 < line.length) cur += line[++i];
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "\\" && i + 1 < line.length) { cur += ch + line[++i]; continue; }
    if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
    if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) break;
    const isRedirAmp = ch === "&" && (line[i - 1] === ">" || line[i - 1] === "<" || line[i + 1] === ">");
    if (!isRedirAmp && (ch === ";" || ch === "|" || ch === "&")) {
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
      if ((ch === "|" && line[i + 1] === "|") || (ch === "&" && line[i + 1] === "&")) i++;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

function tokenizeShellWords(segment) {
  const words = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (quote) {
      if (quote === '"' && ch === "\\" && i + 1 < segment.length) cur += segment[++i];
      else if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === "\\" && i + 1 < segment.length) { cur += segment[++i]; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (/\s/.test(ch)) {
      if (cur) { words.push(cur); cur = ""; }
      continue;
    }
    cur += ch;
  }
  if (cur) words.push(cur);
  return words;
}

function isToolDrawerExecution(segment) {
  const words = tokenizeShellWords(segment);
  let idx = 0;
  while (idx < words.length && (/^[A-Za-z_][\w]*=/.test(words[idx]) || ["env", "command", "exec", "time"].includes(words[idx]))) {
    idx++;
  }
  if (idx >= words.length) return false;
  const base = (tok) => tok.split("/").pop().toLowerCase();
  const cmd = base(words[idx]);
  if (/^tooldrawer(?:@[\w.^~-]+)?(?:\.mjs)?$/.test(cmd)) return true;
  if (cmd === "npx") {
    idx++;
    while (idx < words.length) {
      const w = words[idx];
      if (w === "-y" || w === "--yes" || w.startsWith("--package=")) { idx++; continue; }
      if (w === "-p" || w === "--package") { idx += 2; continue; }
      return /^tooldrawer(?:@[\w.^~-]+)?$/.test(base(w));
    }
    return false;
  }
  if (cmd === "node" || cmd === "bun") {
    const script = words.slice(idx + 1).find((w) => !w.startsWith("-"));
    return Boolean(script && /^tooldrawer(?:\.mjs)?$/.test(base(script)));
  }
  return false;
}

export function sanitizeShellCommand(shell) {
  const lines = String(shell ?? "").split(/\r?\n/);
  const kept = [];
  let heredocEnd = null;
  for (const line of lines) {
    if (heredocEnd !== null) {
      if (line.trim() === heredocEnd) heredocEnd = null;
      continue;
    }
    const hd = /<<-?\s*['"]?([A-Za-z_][\w-]*)['"]?/.exec(line);
    if (hd) heredocEnd = hd[1];
    for (const seg of splitUnquotedSegments(line)) {
      if (isToolDrawerExecution(seg)) kept.push(seg);
    }
  }
  return kept.join("\n");
}

const PNG_DEPTHS_BY_COLOR = Object.freeze({
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
});
const PNG_CHANNELS = Object.freeze({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 });
const ADAM7_PASSES = [
  [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
];

export function isStrictValidPng(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 33) return false;
  if (bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return false;
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let sawIhdr = false;
  let sawIend = false;
  let idatPhase = 0;
  const idatParts = [];
  while (offset + 12 <= bytes.length) {
    const len = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString("ascii");
    if (!/^[A-Za-z]{4}$/.test(type) || offset + 12 + len > bytes.length) return false;
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (bytes.readUInt32BE(dataEnd) !== (crc32(bytes.subarray(offset + 4, dataEnd)) >>> 0)) return false;
    if (!sawIhdr) {
      if (type !== "IHDR" || len !== 13) return false;
      width = bytes.readUInt32BE(dataStart);
      height = bytes.readUInt32BE(dataStart + 4);
      bitDepth = bytes[dataStart + 8];
      colorType = bytes[dataStart + 9];
      const compression = bytes[dataStart + 10];
      const filter = bytes[dataStart + 11];
      interlace = bytes[dataStart + 12];
      if (!width || !height || !PNG_DEPTHS_BY_COLOR[colorType]?.includes(bitDepth) || compression !== 0 || filter !== 0 || ![0, 1].includes(interlace)) {
        return false;
      }
      sawIhdr = true;
    } else if (type === "IDAT") {
      if (idatPhase === 2) return false;
      idatPhase = 1;
      idatParts.push(bytes.subarray(dataStart, dataEnd));
    } else {
      if (idatPhase === 1) idatPhase = 2;
      if (type === "IEND") {
        if (len !== 0 || dataEnd + 4 !== bytes.length) return false;
        sawIend = true;
      }
    }
    offset = dataEnd + 4;
  }
  if (!sawIhdr || !sawIend || !idatParts.length) return false;
  try {
    const raw = inflateSync(Buffer.concat(idatParts));
    const bpp = PNG_CHANNELS[colorType] * bitDepth;
    if (interlace === 0) {
      const rowLen = 1 + Math.ceil((width * bpp) / 8);
      if (raw.length !== rowLen * height) return false;
      for (let y = 0; y < height; y++) if (raw[y * rowLen] > 4) return false;
      return true;
    }
    let pos = 0;
    for (const [x0, y0, dx, dy] of ADAM7_PASSES) {
      if (width <= x0 || height <= y0) continue;
      const pw = Math.ceil((width - x0) / dx);
      const ph = Math.ceil((height - y0) / dy);
      const rowLen = 1 + Math.ceil((pw * bpp) / 8);
      for (let y = 0; y < ph; y++) {
        if (pos >= raw.length || raw[pos] > 4) return false;
        pos += rowLen;
      }
    }
    return pos === raw.length;
  } catch {
    return false;
  }
}

const NON_VIDEO_FTYP_BRANDS = /^(?:M4A |M4B |M4P |heic|heix|heif|mif1|msf1|avif|avis)$/;

export function isStrictValidMp4Container(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 32) return false;
  let offset = 0;
  let sawFtyp = false;
  let sawMoov = false;
  let sawMdat = false;
  while (offset + 8 <= bytes.length) {
    let size = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString("latin1");
    let headerSize = 8;
    if (size === 1) {
      if (offset + 16 > bytes.length) return false;
      size = Number(bytes.readBigUInt64BE(offset + 8));
      headerSize = 16;
    } else if (size === 0) {
      size = bytes.length - offset;
    }
    if (!Number.isSafeInteger(size) || size < headerSize || offset + size > bytes.length) return false;
    if (type === "ftyp") {
      const brand = bytes.subarray(offset + headerSize, offset + headerSize + 4).toString("latin1");
      if (NON_VIDEO_FTYP_BRANDS.test(brand)) return false;
      sawFtyp = true;
    } else if (type === "moov") {
      sawMoov = bytes.subarray(offset, offset + size).includes(Buffer.from("vide", "latin1"));
    } else if (type === "mdat") {
      sawMdat = size > headerSize;
    }
    offset += size;
  }
  return offset === bytes.length && sawFtyp && sawMoov && sawMdat;
}

export function isStrictValidWebmContainer(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 32) return false;
  if (bytes.subarray(0, 4).toString("hex") !== "1a45dfa3") return false;
  const hasDocType = bytes.includes(Buffer.from("webm", "ascii")) || bytes.includes(Buffer.from("matroska", "ascii"));
  const hasSegment = bytes.includes(Buffer.from([0x18, 0x53, 0x80, 0x67]));
  const hasTracks = bytes.includes(Buffer.from([0x16, 0x54, 0xae, 0x6b]));
  const hasCluster = bytes.includes(Buffer.from([0x1f, 0x43, 0xb6, 0x75]));
  return hasDocType && hasSegment && hasTracks && hasCluster;
}

export function isStrictValidPlainTranscript(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 4096) return false;
  if (bytes.includes(0)) return false;
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return false;
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\uFFFD]/.test(text) || /\d/.test(text)) return false;
  return true;
}
