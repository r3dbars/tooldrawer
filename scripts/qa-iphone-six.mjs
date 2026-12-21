// The homepage tools and the legacy YouTube route on a physical iPhone in Safari, against production.
//
//   QA_IPHONE_UDID=<paired id> node scripts/qa-iphone-six.mjs > receipt.json
//
// Each tool runs from its own page with its built-in sample (YouTube gets a known public
// video), the way a person would: a trusted tap, a wait for the result, then the tool's own
// Save. The saved file is caught in the page before iOS shows a download sheet and measured
// here: decoded PCM, PNG pixels, transcript words. The receipt holds labels and numbers only:
// no device name or id, no transcript text, no media. scripts/proof/proofs/iphone-six.mjs
// judges the numbers.
//
// Env: QA_IPHONE_UDID (required), QA_SAFARIDRIVER_URL (use a running driver; otherwise one
// is started on QA_SAFARIDRIVER_PORT, default 51963, and stopped afterwards),
// IPHONE_SIX_ONLY=voice,cutout (a subset), IPHONE_SIX_MUTATION=<id> (break one tool's output
// in the page, see MUTATIONS), IPHONE_SIX_OUT=<dir> (also keep the saved files there),
// QA_RUN (the audit run id, else a new one).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { websiteApps } from "../src/website.js";
import { currentQaRun } from "./loop/qa-run.mjs";
import { parseWav } from "./voice-wav.mjs";
import { ORIGIN, openSession, productionRelease, startDriver } from "./iphone-safari.mjs";

export const TOOLS = [...Object.keys(websiteApps), "youtube"];

// Fixed synthetic inputs and the words each result must contain.
export const VOICE_TEXT = "The orange drawer slides open. A calm voice reads this short line, then the kettle starts to sing.";
export const JFK_WORDS = "and so my fellow americans ask not what your country can do for you ask what you can do for your country";
export const YOUTUBE_VIDEO = "dQw4w9WgXcQ"; // a public music video with published English captions
export const YOUTUBE_PHRASES = ["never gonna give you up", "never gonna let you down", "strangers to love"];
const SAMPLE_IMAGE = "/art/drawer.webp", SAMPLE_BACKDROP = "#c8dce7", UPSCALE_INPUT_WIDTH = 256;

// Breaks applied inside the page before the tool runs. Production cannot be patched, so each
// one corrupts what the tool produces; the output checks must then fail.
export const MUTATIONS = {
  "voice-silent-wav": { tool: "voice", kind: "audio", describe: "Text to Speech writes its WAV with every sample zeroed" },
  "clean-audio-silent-wav": { tool: "clean-audio", kind: "audio", describe: "Clean Up Audio writes its WAVs with every sample zeroed" },
  "cutout-blank-png": { tool: "cutout", kind: "image", describe: "Background Remover encodes a blank canvas instead of the cutout" },
  "upscale-blank-png": { tool: "upscale", kind: "image", describe: "Image Upscaler encodes blank canvases instead of the picture" },
  "transcribe-truncated-text": { tool: "transcribe", kind: "text", describe: "Speech to Text keeps only the first word of each result from its model" },
  "youtube-truncated-captions": { tool: "youtube", kind: "text", describe: "YouTube Transcript keeps only the first word of each caption it receives" },
};

const HOOKS = {
  // Zero the PCM of every WAV the page encodes (the 44-byte header stays valid).
  audio: `(() => {
    const B = window.Blob;
    window.Blob = class extends B {
      constructor(parts = [], opts) {
        if (opts && /^audio\\/wav/.test(opts.type || "") && parts[0] instanceof ArrayBuffer && parts[0].byteLength === 44)
          parts = [parts[0], ...parts.slice(1).map(p => new Uint8Array(p.byteLength ?? p.size ?? 0))];
        super(parts, opts);
      }
    };
  })()`,
  // Encode a blank canvas of the same size whenever the page encodes a canvas.
  image: `(() => {
    const blank = (w, h) => Object.assign(document.createElement("canvas"), { width: w, height: h });
    for (const name of ["toBlob", "toDataURL"]) {
      const f = HTMLCanvasElement.prototype[name];
      HTMLCanvasElement.prototype[name] = function (...a) { return f.apply(blank(this.width, this.height), a); };
    }
    if (self.OffscreenCanvas) {
      const f = OffscreenCanvas.prototype.convertToBlob;
      OffscreenCanvas.prototype.convertToBlob = function (...a) { return f.apply(new OffscreenCanvas(this.width, this.height), a); };
    }
  })()`,
  // Keep only the first word of every string a model worker or the caption lookup returns.
  text: `(() => {
    const cut = v => typeof v === "string" ? (v.trim().split(/\\s+/)[0] || "") : Array.isArray(v) ? v.map(cut)
      : v && Object.getPrototypeOf(v) === Object.prototype ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cut(x)])) : v;
    const wrap = fn => typeof fn !== "function" ? fn : function (e) {
      return fn.call(this, new MessageEvent("message", { data: cut(e.data) }));
    };
    const d = Object.getOwnPropertyDescriptor(Worker.prototype, "onmessage")
      || Object.getOwnPropertyDescriptor(EventTarget.prototype, "onmessage");
    if (d) Object.defineProperty(Worker.prototype, "onmessage", { configurable: true, get: d.get,
      set(fn) { d.set.call(this, wrap(fn)); } });
    const add = Worker.prototype.addEventListener;
    Worker.prototype.addEventListener = function (type, fn, o) { return add.call(this, type, type === "message" ? wrap(fn) : fn, o); };
    const send = window.fetch;
    window.fetch = async (url, o) => {
      const res = await send(url, o);
      if (!String(url?.url ?? url).includes("/api/youtube/") || !res.ok) return res;
      const body = await res.json();
      return new Response(JSON.stringify({ ...body, cues: (body.cues || []).map(c => ({ ...c, text: cut(c.text) })) }),
        { status: res.status, headers: { "content-type": "application/json" } });
    };
  })()`,
};

// Installed on every tool page before the first tap. Catches each Save without the iOS
// download sheet and checks that every report the page sends carries the audit mark.
export const CAPTURE = qaRun => `(() => {
  if (window.__six) return;
  const six = window.__six = { saves: [], reports: { batches: 0, events: 0, unmarked: 0, accepted: 0 } };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!this.download || !this.href.startsWith("blob:")) return click.call(this);
    const entry = { name: this.download, pending: true };
    six.saves.push(entry);
    fetch(this.href).then(r => r.blob()).then(b => Object.assign(entry, { blob: b, type: b.type, size: b.size, pending: false }),
      e => Object.assign(entry, { error: String(e && e.message || e), pending: false }));
  };
  const send = window.fetch.bind(window);
  window.fetch = async (url, options) => {
    if (url !== "/api/events") return send(url, options);
    const events = JSON.parse(options.body);
    six.reports.batches++;
    six.reports.events += events.length;
    const unmarked = events.filter(e => e.probe !== "audit" || e.qa_run !== ${JSON.stringify(qaRun)}).length;
    // Never let an unmarked report reach the collector from an automated run.
    if (unmarked) { six.reports.unmarked += unmarked; throw Error("unmarked report held back"); }
    const res = await send(url, { ...options, headers: { ...options.headers, "X-ToolDrawer-Probe": "audit",
      "X-ToolDrawer-QA-Run": ${JSON.stringify(qaRun)} } });
    if (res.status === 202) six.reports.accepted += Number(res.headers.get("X-Accepted-Events")) || 0;
    return res;
  };
})()`;

// ---- Measurements on the saved files. Pure functions, unit tested.

// 8-bit, non-interlaced PNG to RGBA.
export function decodePng(buf) {
  if (buf.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw Error("not a PNG");
  let off = 8, width, height, depth, type, interlace, palette, trns;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off), kind = buf.toString("ascii", off + 4, off + 8), data = buf.subarray(off + 8, off + 8 + len);
    if (kind === "IHDR") [width, height, depth, type, interlace] = [data.readUInt32BE(0), data.readUInt32BE(4), data[8], data[9], data[12]];
    else if (kind === "PLTE") palette = data;
    else if (kind === "tRNS") trns = data;
    else if (kind === "IDAT") idat.push(data);
    else if (kind === "IEND") break;
    off += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (depth !== 8 || interlace || !channels) throw Error("unsupported PNG (depth " + depth + ", type " + type + ")");
  const raw = inflateSync(Buffer.concat(idat)), stride = width * channels, rgba = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride), cur = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? cur[i - channels] : 0, b = prev[i], c = i >= channels ? prev[i - channels] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      cur[i] = (line[i] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f]) & 255;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4, s = x * channels;
      if (type === 6) rgba.set(cur.subarray(s, s + 4), o);
      else if (type === 2) { rgba.set(cur.subarray(s, s + 3), o); rgba[o + 3] = 255; }
      else if (type === 0 || type === 4) { rgba.fill(cur[s], o, o + 3); rgba[o + 3] = type === 4 ? cur[s + 1] : 255; }
      else { const k = cur[s]; rgba.set(palette.subarray(k * 3, k * 3 + 3), o); rgba[o + 3] = trns && k < trns.length ? trns[k] : 255; }
    }
    [prev, cur] = [cur, prev];
  }
  return { width, height, rgba };
}

const dbfs = x => x > 0 ? Math.round(2000 * Math.log10(x)) / 100 : -120;
const pct = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0;

// Header, length and levels of a 16-bit PCM WAV, in 20 ms windows. Windows of digital silence
// (padding, a gate) are counted apart; among the rest, the noise floor is the 10th percentile
// level and the speech level the 95th.
export function wavStats(buf) {
  const w = parseWav(buf);
  const out = { problems: w.problems, format: w.fmt?.format ?? null, channels: w.fmt?.channels ?? null,
    sample_rate: w.fmt?.sample_rate ?? null, bits: w.fmt?.bits ?? null, duration_s: w.duration_s == null ? null : Math.round(w.duration_s * 1000) / 1000 };
  if (w.problems.length || w.fmt.bits !== 16 || w.fmt.format !== 1) return out;
  const n = (w.data.end - w.data.start) >> 1, ch = w.fmt.channels, win = Math.max(1, Math.round(w.fmt.sample_rate / 50)) * ch;
  let peak = 0, sum = 0, nonzero = 0;
  const levels = [];
  for (let s = 0; s < n; s += win) {
    let ws = 0, k = 0;
    for (let i = s; i < Math.min(n, s + win); i++, k++) {
      const v = buf.readInt16LE(w.data.start + 2 * i) / 32768, a = Math.abs(v);
      if (a > peak) peak = a;
      if (v) nonzero++;
      ws += v * v;
    }
    sum += ws;
    if (k === win) levels.push(Math.sqrt(ws / k));
  }
  const live = levels.filter(x => x > 1e-5).sort((a, b) => a - b);
  return { ...out, samples: n, nonzero_fraction: n ? Math.round(nonzero / n * 1e4) / 1e4 : 0,
    silent_window_fraction: levels.length ? Math.round((1 - live.length / levels.length) * 1e4) / 1e4 : 1,
    peak_dbfs: dbfs(peak), rms_dbfs: dbfs(Math.sqrt(sum / Math.max(1, n))),
    noise_floor_dbfs: live.length ? dbfs(pct(live, 0.1)) : null, speech_dbfs: live.length ? dbfs(pct(live, 0.95)) : null };
}

export const words = s => String(s || "").toLowerCase().replace(/\[\d+:\d+(:\d+)?\]/g, " ").replace(/[^a-z0-9' ]+/g, " ")
  .replace(/'/g, "").split(/\s+/).filter(Boolean);

// Word error rate of `hyp` against `ref`: word edits over reference length.
export function wer(ref, hyp) {
  const r = words(ref), h = words(hyp);
  let row = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const next = [i];
    for (let j = 1; j <= h.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    row = next;
  }
  return r.length ? Math.round(row[h.length] / r.length * 1e4) / 1e4 : 1;
}

// Transparency of a cutout: corners, how much is clear or solid, and whether the solid part
// still holds the backdrop color.
export function cutoutStats({ width, height, rgba }, backdrop = [0xc8, 0xdc, 0xe7]) {
  const a = (x, y) => rgba[(y * width + x) * 4 + 3];
  const corners = [a(2, 2), a(width - 3, 2), a(2, height - 3), a(width - 3, height - 3)];
  let clear = 0, solid = 0, partial = 0, backdropLike = 0, r = 0, g = 0, b = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const al = rgba[i + 3];
    if (al < 16) clear++;
    else if (al > 240) {
      solid++;
      r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2];
      if (Math.abs(rgba[i] - backdrop[0]) + Math.abs(rgba[i + 1] - backdrop[1]) + Math.abs(rgba[i + 2] - backdrop[2]) < 24) backdropLike++;
    } else partial++;
  }
  const px = width * height, f = x => Math.round(x * 1e4) / 1e4;
  return { width, height, transparent_corners: corners.filter(v => v < 16).length,
    clear_fraction: f(clear / px), solid_fraction: f(solid / px), edge_fraction: f(partial / px),
    backdrop_in_subject: f(solid ? backdropLike / solid : 1),
    subject_rgb: solid ? [r, g, b].map(v => Math.round(v / solid)) : null };
}

// Box-shrink the enlarged image by `scale` and compare it with the input: PSNR over RGB.
export function upscaleStats(out, input, scale = 3) {
  const res = { width: out.width, height: out.height, input_width: input.width, input_height: input.height,
    expected_width: input.width * scale, expected_height: input.height * scale };
  if (out.width !== res.expected_width || out.height !== res.expected_height) return { ...res, psnr_db: null };
  let se = 0, n = 0, spread = 0;
  for (let y = 0; y < input.height; y++) for (let x = 0; x < input.width; x++) for (let c = 0; c < 3; c++) {
    let s = 0;
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) s += out.rgba[((y * scale + dy) * out.width + x * scale + dx) * 4 + c];
    const d = s / (scale * scale) - input.rgba[(y * input.width + x) * 4 + c];
    se += d * d;
    n++;
  }
  // The input must have detail of its own, or a flat match would prove nothing.
  let mean = 0;
  for (let i = 0; i < input.rgba.length; i += 4) mean += input.rgba[i + 1];
  mean /= input.width * input.height;
  for (let i = 0; i < input.rgba.length; i += 4) spread += (input.rgba[i + 1] - mean) ** 2;
  const mse = se / n;
  return { ...res, psnr_db: mse ? Math.round(1000 * 10 * Math.log10(255 * 255 / mse)) / 1000 : 99,
    input_stddev: Math.round(Math.sqrt(spread / (input.width * input.height)) * 100) / 100 };
}

// ---- The phone run.

export const ms = t => Math.round(performance.now() - t);

async function runTools(env = process.env) {
  const only = env.IPHONE_SIX_ONLY ? env.IPHONE_SIX_ONLY.split(",").filter(Boolean) : null;
  const mutation = env.IPHONE_SIX_MUTATION ? MUTATIONS[env.IPHONE_SIX_MUTATION] : null;
  if (env.IPHONE_SIX_MUTATION && !mutation) throw Error("Unknown IPHONE_SIX_MUTATION " + env.IPHONE_SIX_MUTATION);
  for (const t of only || []) if (!TOOLS.includes(t)) throw Error("Unknown tool " + t);
  const tools = mutation ? [mutation.tool] : only || TOOLS;
  const outDir = env.IPHONE_SIX_OUT;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const qaRun = currentQaRun(env);
  const receipt = { v: 1, origin: ORIGIN, qa_run: qaRun, mutation: env.IPHONE_SIX_MUTATION || null,
    release_before: await productionRelease(), tools: {} };
  const driver = env.QA_SAFARIDRIVER_URL ? { url: env.QA_SAFARIDRIVER_URL, stop() {} }
    : await startDriver(Number(env.QA_SAFARIDRIVER_PORT) || 51963);
  let s;
  try {
    s = await openSession(driver.url, env.QA_IPHONE_UDID);
    const caps = s.capabilities;
    receipt.device = { physical: caps["safari:useSimulator"] === false && String(caps.platformName).toLowerCase() === "ios",
      kind: caps["safari:deviceType"] || null, ios: caps["safari:platformVersion"] || null, safari: caps.browserVersion || null };
    receipt.audit = await auditMark(s, qaRun);
    for (const tool of tools) {
      const row = receipt.tools[tool] = { ok: false, step: "open", ms: null, backend: null };
      try {
        await FLOWS[tool]({ s, row, qaRun, outDir, hook: mutation?.tool === tool ? HOOKS[mutation.kind] : null });
        row.ok = true;
        row.step = "done";
      } catch (e) {
        row.error = String(e?.message || e).split("\n")[0].slice(0, 300);
        // A tab that crashed or a session that died: start a fresh one for the next tool.
        if (/session|disconnected|target window/i.test(row.error)) {
          await s.close();
          s = await openSession(driver.url, env.QA_IPHONE_UDID);
          receipt.audit.reopened = (receipt.audit.reopened || 0) + 1;
          await auditMark(s, qaRun, false);
        }
      }
      try { row.reports = await s.js("return window.__six && window.__six.reports"); } catch {}
    }
  } finally {
    await s?.close();
    driver.stop();
  }
  receipt.release_after = await productionRelease();
  return receipt;
}

// Mark the tab as an audit probe for this QA run and opt in to detailed reports, unless the
// browser signals GPC or Do Not Track, which the run respects.
export async function auditMark(s, qaRun, optIn = true) {
  await s.navigate(ORIGIN + "/privacy?td_probe=audit&td_qa_run=" + qaRun);
  // The page stores the mark from its own script, which can run just after navigation returns.
  await s.until(`sessionStorage.getItem("td-qa-run") === ${JSON.stringify(qaRun)}`, 10000).catch(() => {});
  const state = await s.js(`return { marked: sessionStorage.getItem("td-probe") === "audit" && sessionStorage.getItem("td-qa-run") === ${JSON.stringify(qaRun)},
    iphone: /iPhone/.test(navigator.userAgent) && navigator.maxTouchPoints > 0,
    opt_out: !!navigator.globalPrivacyControl || navigator.doNotTrack === "1" || window.doNotTrack === "1" }`);
  let detailed = "off";
  if (state.opt_out) detailed = "off (GPC or Do Not Track)";
  else if (optIn) {
    await s.js('document.querySelector("#usage-choice")?.click()');
    await s.until('localStorage.getItem("td-metrics-v1") === "on"', 10000).then(() => { detailed = "on"; }, () => {});
  }
  return { ...state, detailed };
}

export async function openTool(s, tool, qaRun, hook) {
  await s.navigate(ORIGIN + "/" + tool + "?td_probe=audit&td_qa_run=" + qaRun);
  await s.until(`document.readyState === "complete" && document.querySelector('main[data-panel="${tool}"]:not([hidden])')`, 60000);
  await s.js("return " + CAPTURE(qaRun));
  if (hook) await s.js("return " + hook);
}

// Tap the visible button in the tool whose text starts with `label`.
export async function tapButton(s, tool, label, timeoutMs = 20000) {
  const find = `[...document.querySelectorAll('main[data-panel="${tool}"] button')].find(b => b.getClientRects().length && !b.disabled
    && b.textContent.trim().startsWith(${JSON.stringify(label)}))`;
  await s.until(find, timeoutMs, 500);
  await s.js(`document.querySelectorAll("[data-six]").forEach(e => e.removeAttribute("data-six")); (${find}).setAttribute("data-six", "1")`);
  await s.click('[data-six="1"]');
}

// Wait for the n-th save, then copy its bytes out of the page in slices.
export async function takeSave(s, n, timeoutMs) {
  await s.until(`window.__six.saves.length > ${n} && !window.__six.saves[${n}].pending`, timeoutMs, 500);
  const meta = await s.js(`const e = window.__six.saves[${n}]; return { name: e.name, type: e.type, size: e.size, error: e.error }`);
  if (meta.error) throw Error("save failed: " + meta.error);
  const parts = [], CHUNK = 786432;
  for (let at = 0; at < meta.size; at += CHUNK) {
    const b64 = await s.jsAsync(`const r = new FileReader();
      r.onload = () => done(String(r.result).split(",")[1] || "");
      r.readAsDataURL(window.__six.saves[${n}].blob.slice(arguments[0], arguments[0] + arguments[1]));`, [at, CHUNK]);
    parts.push(Buffer.from(b64, "base64"));
  }
  const bytes = Buffer.concat(parts);
  if (bytes.length !== meta.size) throw Error("save copied " + bytes.length + " of " + meta.size + " bytes");
  return { ...meta, bytes };
}

export function keep(outDir, tool, file) {
  if (!outDir) return null;
  const path = join(outDir, tool + "-" + file.name.replace(/[^\w.-]+/g, "_"));
  writeFileSync(path, file.bytes);
  return path;
}

export const backend = s => s.js('return document.querySelector("[data-backend]")?.dataset.backend || null');
export const COLD = 6 * 60000; // first use downloads the model over the phone's network

const FLOWS = {
  async voice({ s, row, qaRun, outDir, hook }) {
    await openTool(s, "voice", qaRun, hook);
    row.step = "edit text";
    await s.until('document.querySelector("#v-editBtn") && document.querySelector("#v-wavBtn")', 30000);
    await s.js(`const edit = document.querySelector("#v-editBtn"), editor = document.querySelector("#v-editor");
      edit.click(); editor.value = arguments[0]; editor.dispatchEvent(new Event("input", { bubbles: true })); edit.click();`, [VOICE_TEXT]);
    row.step = "save WAV";
    const t = performance.now();
    await s.click("#v-wavBtn");
    const file = await takeSave(s, 0, COLD);
    row.ms = ms(t);
    row.step = "measure";
    row.backend = await backend(s);
    row.file = keep(outDir, "voice", file);
    row.wav = wavStats(file.bytes);
    row.words = words(VOICE_TEXT).length;
  },

  async transcribe({ s, row, qaRun, outDir, hook }) {
    await openTool(s, "transcribe", qaRun, hook);
    row.step = "sample";
    const t = performance.now();
    await s.click("#tx-sampleBtn");
    row.step = "transcript";
    await s.until('!document.querySelector("#tx-result").hidden && !document.querySelector("#tx-txtBtn").disabled && document.querySelector("#tx-output").textContent.trim()', COLD, 500);
    row.ms = ms(t);
    row.backend = await backend(s);
    const shown = await s.js('return document.querySelector("#tx-output").textContent');
    row.step = "save TXT";
    await s.click("#tx-txtBtn");
    const file = await takeSave(s, 0, 60000);
    row.step = "measure";
    row.file = keep(outDir, "transcribe", file);
    const text = file.bytes.toString("utf8");
    row.text = { name_ok: /-transcript\.txt$/.test(file.name), words: words(text).length,
      wer_file: wer(JFK_WORDS, text), wer_screen: wer(JFK_WORDS, shown) };
  },

  async cutout({ s, row, qaRun, outDir, hook }) {
    await openTool(s, "cutout", qaRun, hook);
    row.step = "sample";
    const t = performance.now();
    await tapButton(s, "cutout", "Try a sample");
    row.step = "result";
    await tapButton(s, "cutout", "Save transparent PNG", COLD);
    row.step = "save PNG";
    const file = await takeSave(s, 0, 60000);
    row.ms = ms(t);
    row.step = "measure";
    row.backend = await backend(s);
    row.file = keep(outDir, "cutout", file);
    const input = await s.jsAsync(`fetch(${JSON.stringify(SAMPLE_IMAGE)}).then(r => r.blob()).then(createImageBitmap)
      .then(b => done({ width: b.width, height: b.height }), e => done({ error: String(e) }))`);
    row.image = { ...cutoutStats(decodePng(file.bytes)), input_width: input.width, input_height: input.height };
  },

  async "clean-audio"({ s, row, qaRun, outDir, hook }) {
    await openTool(s, "clean-audio", qaRun, hook);
    row.step = "sample";
    const t = performance.now();
    await tapButton(s, "clean-audio", "Try a sample");
    row.step = "result";
    await tapButton(s, "clean-audio", "Save clean WAV", COLD);
    row.step = "save clean WAV";
    const clean = await takeSave(s, 0, 60000);
    row.ms = ms(t);
    row.step = "save original WAV";
    await tapButton(s, "clean-audio", "Original");
    await tapButton(s, "clean-audio", "Save original WAV");
    const original = await takeSave(s, 1, 60000);
    row.step = "measure";
    row.backend = await backend(s);
    row.file = keep(outDir, "clean-audio", clean);
    keep(outDir, "clean-audio", original);
    row.clean = wavStats(clean.bytes);
    row.original = wavStats(original.bytes);
  },

  async upscale({ s, row, qaRun, outDir, hook }) {
    await openTool(s, "upscale", qaRun, hook);
    // The sample is the drawer art drawn 256 px wide on the backdrop color, as the page does.
    row.step = "reference";
    const ref = await s.jsAsync(`fetch(${JSON.stringify(SAMPLE_IMAGE)}).then(r => r.blob()).then(createImageBitmap).then(pic => {
        const c = document.createElement("canvas");
        c.width = ${UPSCALE_INPUT_WIDTH};
        c.height = Math.max(1, Math.round(pic.height * c.width / pic.width));
        const g = c.getContext("2d");
        g.fillStyle = ${JSON.stringify(SAMPLE_BACKDROP)};
        g.fillRect(0, 0, c.width, c.height);
        g.drawImage(pic, 0, 0, c.width, c.height);
        const d = g.getImageData(0, 0, c.width, c.height).data;
        let s = "";
        for (let i = 0; i < d.length; i += 32768) s += String.fromCharCode(...d.subarray(i, i + 32768));
        done({ width: c.width, height: c.height, rgba: btoa(s) });
      }, e => done({ error: String(e) }))`);
    if (ref.error) throw Error("reference image: " + ref.error);
    row.step = "sample";
    const t = performance.now();
    await tapButton(s, "upscale", "Try a sample");
    row.step = "result";
    await tapButton(s, "upscale", "Save PNG", COLD);
    row.step = "save PNG";
    const file = await takeSave(s, 0, 60000);
    row.ms = ms(t);
    row.step = "measure";
    row.backend = await backend(s);
    row.file = keep(outDir, "upscale", file);
    row.image = { name_3x: /3x\.png$/.test(file.name),
      ...upscaleStats(decodePng(file.bytes), { width: ref.width, height: ref.height, rgba: Buffer.from(ref.rgba, "base64") }) };
  },

  async youtube({ s, row, qaRun, outDir, hook }) {
    await openTool(s, "youtube", qaRun, hook);
    row.step = "link";
    await s.until('document.querySelector("#yt-url") && document.querySelector("#yt-submit")', 30000);
    await s.js(`const u = document.querySelector("#yt-url"); u.value = arguments[0];
      u.dispatchEvent(new Event("input", { bubbles: true }));`, ["https://www.youtube.com/watch?v=" + YOUTUBE_VIDEO]);
    row.step = "lookup";
    const t = performance.now();
    await s.click("#yt-submit");
    await s.until('(document.querySelector(".yt-list")?.children.length && !document.querySelector("#tx-txtBtn").disabled) || (document.querySelector("#yt-issue")?.textContent.trim())', 120000, 500);
    const issue = await s.js('return document.querySelector(".yt-list")?.children.length ? null : document.querySelector("#yt-issue")?.textContent.trim().slice(0, 120)');
    if (issue) throw Error("lookup showed an issue: " + issue);
    row.ms = ms(t);
    row.step = "save TXT";
    await s.click("#tx-txtBtn");
    const file = await takeSave(s, 0, 60000);
    row.step = "measure";
    row.file = keep(outDir, "youtube", file);
    const text = file.bytes.toString("utf8"), lower = words(text).join(" ");
    const stamps = [...text.matchAll(/^\[(\d+):(\d+)\]/gm)].map(m => +m[1] * 60 + +m[2]);
    row.text = { name_ok: /-transcript\.txt$/.test(file.name), lines: text.trim().split("\n").length, words: words(text).length,
      phrases_found: YOUTUBE_PHRASES.filter(p => lower.includes(p)).length, phrases: YOUTUBE_PHRASES.length,
      last_stamp_s: stamps.length ? Math.max(...stamps) : null };
  },
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runTools().then(r => console.log(JSON.stringify(r, null, 2)), e => {
    console.error(String(e?.message || e).split("\n")[0]);
    process.exitCode = 1;
  });
}
