// Speech to Text, Background Remover, Clean Up Audio and Image Upscaler on a physical iPhone in
// Safari against production, each given a synthetic file the way a chosen file arrives.
//
//   QA_IPHONE_UDID=<paired id> node scripts/qa-iphone-files.mjs > receipt.json
//
// The inputs are made on this Mac (scripts/iphone-files-inputs.mjs; the speech comes from the
// local Text to Speech CLI in packages/tooldrawer), so the right result is known exactly. Each
// file is copied into the page, wrapped in a File and set on the tool's own file input, which
// then fires change as the iOS picker does (WebDriver cannot drive the picker). The tool runs,
// its own Save is tapped, and the saved file is measured here against the known answer: WER
// against the spoken sentence, alpha IoU against the subject mask, noise floor and correlation
// against the clean speech, size and shrunk-back PSNR against the picture.
// The receipt holds labels and numbers only. scripts/proof/proofs/iphone-files.mjs judges it.
//
// Env: QA_IPHONE_UDID (required), QA_SAFARIDRIVER_URL (use a running driver; otherwise one is
// started on QA_SAFARIDRIVER_PORT, default 51964, and stopped afterwards),
// IPHONE_FILES_ONLY=transcribe,cutout (a subset), IPHONE_FILES_MUTATION=<id> (see MUTATIONS),
// IPHONE_FILES_OUT=<dir> (keep the inputs and saved files there), QA_RUN (the audit run id).
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain, readArgs } from "./args.mjs";
import { currentQaRun } from "./loop/qa-run.mjs";
import { CandidateMismatch, bindPhone, verifyBuild } from "./iphone-target.mjs";
import { ORIGIN, openSession, productionRelease, startDriver } from "./iphone-safari.mjs";
import { COLD, auditMark, backend, decodePng, keep, ms, openTool, takeSave, tapButton, upscaleStats, wavStats, wer, WEB_SCALE, words } from "./qa-iphone-six.mjs";
import { CLEAN_TEXT, TRANSCRIBE_TEXT, cleanCompare, cutoutPicture, detailPicture, encodePng, encodeWav, maskIou, noisyClip, readPcm } from "./iphone-files-inputs.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const TOOLS = ["transcribe", "cutout", "clean-audio", "upscale"];

// Breaks applied in the page before the file arrives. Each corrupts the tool's result in a way
// only the comparison with the known answer can see: the size, corners and levels stay right.
export const MUTATIONS = {
  "files-transcribe-dropped-words": { tool: "transcribe", hook: "words", describe: "Speech to Text drops every second word of each result from its model" },
  "files-cutout-shifted-mask": { tool: "cutout", hook: "shift", describe: "Background Remover's cutout is moved 12% to the right inside the same size PNG" },
  "files-clean-audio-noise-back": { tool: "clean-audio", hook: "noise", describe: "Clean Up Audio mixes white noise at -36 dBFS back into its saved WAV" },
  "files-clean-audio-muffled": { tool: "clean-audio", hook: "muffle", describe: "Clean Up Audio saves its WAV through a 300 Hz low-pass, muffling the speech" },
  "files-upscale-offset": { tool: "upscale", hook: "offset", describe: "Image Upscaler draws its enlargement one input pixel down and right before saving" },
  "files-upscale-short-row": { tool: "upscale", hook: "short", describe: "Image Upscaler saves a canvas one row short" },
};

// Wrap every Worker message handler with `transform`, which may return a promise.
const workerTransform = transform => `(() => {
  const transform = ${transform};
  const wrap = fn => typeof fn !== "function" ? fn : function (e) {
    const self = this, out = transform(e.data);
    if (out && typeof out.then === "function") out.then(d => fn.call(self, new MessageEvent("message", { data: d })));
    else fn.call(this, out === e.data ? e : new MessageEvent("message", { data: out }));
  };
  const d = Object.getOwnPropertyDescriptor(Worker.prototype, "onmessage")
    || Object.getOwnPropertyDescriptor(EventTarget.prototype, "onmessage");
  if (d) Object.defineProperty(Worker.prototype, "onmessage", { configurable: true, get: d.get,
    set(fn) { d.set.call(this, wrap(fn)); } });
  const add = Worker.prototype.addEventListener;
  Worker.prototype.addEventListener = function (type, fn, o) { return add.call(this, type, type === "message" ? wrap(fn) : fn, o); };
})()`;

// Change the 16-bit PCM of every WAV the page encodes (the 44-byte header stays valid).
const wavTransform = edit => `(() => {
  const edit = ${edit};
  const B = window.Blob;
  window.Blob = class extends B {
    constructor(parts = [], opts) {
      if (opts && /^audio\\/wav/.test(opts.type || "") && parts[0] instanceof ArrayBuffer && parts[0].byteLength === 44 && parts.length > 1) {
        const bytes = parts.slice(1).map(p => p instanceof ArrayBuffer ? new Uint8Array(p) : new Uint8Array(p.buffer, p.byteOffset, p.byteLength));
        const all = new Uint8Array(bytes.reduce((n, b) => n + b.length, 0));
        let at = 0;
        for (const b of bytes) { all.set(b, at); at += b.length; }
        const pcm = new Int16Array(all.buffer, 0, all.length >> 1);
        edit(pcm, new DataView(parts[0]).getUint32(24, true));
        parts = [parts[0], all];
      }
      super(parts, opts);
    }
  };
})()`;

// Redraw every canvas the page encodes through `draw(g, source)` on a canvas sized by `size`.
const canvasTransform = (size, draw) => `(() => {
  const size = ${size}, draw = ${draw};
  const redo = src => {
    const [w, h] = size(src.width, src.height);
    const c = Object.assign(document.createElement("canvas"), { width: w, height: h });
    draw(c.getContext("2d"), src);
    return c;
  };
  for (const name of ["toBlob", "toDataURL"]) {
    const f = HTMLCanvasElement.prototype[name];
    HTMLCanvasElement.prototype[name] = function (...a) { return f.apply(redo(this), a); };
  }
})()`;

export const HOOKS = {
  words: workerTransform(`d => {
    const cut = v => typeof v === "string" ? (/\\S\\s+\\S/.test(v) ? v.trim().split(/\\s+/).filter((_, i) => i % 2 === 0).join(" ") : v)
      : Array.isArray(v) ? v.map(cut)
      : v && Object.getPrototypeOf(v) === Object.prototype ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cut(x)])) : v;
    return cut(d);
  }`),
  shift: workerTransform(`d => {
    if (!(d && d.result instanceof Blob && /^image\\//.test(d.result.type))) return d;
    return createImageBitmap(d.result).then(b => {
      const c = Object.assign(document.createElement("canvas"), { width: b.width, height: b.height });
      c.getContext("2d").drawImage(b, Math.round(b.width * 0.12), 0);
      return new Promise(ok => c.toBlob(ok, "image/png"));
    }).then(blob => ({ ...d, result: blob }));
  }`),
  noise: wavTransform(`(pcm) => {
    let a = 12345;
    const r = () => (a = (Math.imul(a, 1103515245) + 12345) >>> 0) / 4294967296;
    const amp = 32767 * Math.pow(10, -36 / 20) * Math.sqrt(3) * 2;
    for (let i = 0; i < pcm.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, pcm[i] + Math.round((r() - 0.5) * amp)));
  }`),
  muffle: wavTransform(`(pcm, rate) => {
    const k = 1 - Math.exp(-2 * Math.PI * 300 / rate);
    let y = 0;
    for (let i = 0; i < pcm.length; i++) { y += k * (pcm[i] - y); pcm[i] = Math.round(y); }
  }`),
  offset: canvasTransform("(w, h) => [w, h]", `(g, src) => g.drawImage(src, ${WEB_SCALE}, ${WEB_SCALE})`),
  short: canvasTransform("(w, h) => [w, h - 1]", "(g, src) => g.drawImage(src, 0, 0)"),
};

// ---- Inputs.

function run(cmd, args, timeoutMs, env) {
  return new Promise((done, fail) => {
    const child = spawn(cmd, args, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", d => { out += d; });
    child.stderr.on("data", d => { err += d; });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on("error", fail);
    child.on("close", code => { clearTimeout(timer); done({ code, out, err }); });
  });
}

// Speak `text` with the repo's own local Text to Speech CLI into a 24 kHz WAV.
async function speak(text, voice, path, env) {
  const cli = join(ROOT, "packages/tooldrawer/bin/tooldrawer.mjs");
  const res = await run("node", [cli, "speak", text, "-v", voice, "-o", path, "--json", "--quiet"], 5 * 60000, env);
  if (res.code !== 0) throw Error("local speech failed: " + (res.out.trim() || res.err.trim()).split("\n").at(-1));
  return readFileSync(path);
}

// Every synthetic input with its known answer. Files are written to `dir`.
export async function makeInputs(dir, tools = TOOLS, env = process.env) {
  mkdirSync(dir, { recursive: true });
  const inputs = {};
  if (tools.includes("transcribe")) {
    const bytes = await speak(TRANSCRIBE_TEXT, "Michael", join(dir, "input-lanterns.wav"), env);
    inputs.transcribe = { name: "lanterns-memo.wav", type: "audio/wav", bytes, words: words(TRANSCRIBE_TEXT).length };
  }
  if (tools.includes("cutout")) {
    const picture = cutoutPicture(), bytes = encodePng(picture);
    writeFileSync(join(dir, "input-mug.png"), bytes);
    inputs.cutout = { name: "teal-mug.png", type: "image/png", bytes, picture };
  }
  if (tools.includes("clean-audio")) {
    const speech = readPcm(await speak(CLEAN_TEXT, "Emma", join(dir, "input-kettle-clean24k.wav"), env));
    const clip = noisyClip(speech.samples), bytes = encodeWav(clip.noisy, clip.rate);
    writeFileSync(join(dir, "input-kettle-noisy.wav"), bytes);
    inputs["clean-audio"] = { name: "kettle-noisy.wav", type: "audio/wav", bytes, clip };
  }
  if (tools.includes("upscale")) {
    const picture = detailPicture(), bytes = encodePng(picture);
    writeFileSync(join(dir, "input-detail.png"), bytes);
    inputs.upscale = { name: "detail-211x157.png", type: "image/png", bytes, picture };
  }
  return inputs;
}

// ---- Delivery: copy the bytes into the page, then hand a File to the tool's file input.

async function deliver(s, selector, input) {
  await s.until(`document.querySelector(${JSON.stringify(selector)})`, 30000);
  await s.js("window.__fileParts = []");
  const CHUNK = 600000;
  for (let at = 0; at < input.bytes.length; at += CHUNK)
    await s.js("window.__fileParts.push(arguments[0])", [input.bytes.subarray(at, at + CHUNK).toString("base64")]);
  const got = await s.js(`const parts = window.__fileParts.map(b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0)));
    delete window.__fileParts;
    const file = new File(parts, arguments[0], { type: arguments[1], lastModified: Date.now() });
    const input = document.querySelector(${JSON.stringify(selector)});
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    const seen = { size: input.files[0] && input.files[0].size, name: input.files[0] && input.files[0].name };
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return seen;`, [input.name, input.type]);
  if (got.size !== input.bytes.length || got.name !== input.name)
    throw Error("file input holds " + got.size + " of " + input.bytes.length + " bytes");
}

const studioInput = tool => `main[data-panel="${tool}"] input[type=file]:not([capture])`;

const FLOWS = {
  async transcribe({ s, row, qaRun, outDir, hook, input }) {
    await openTool(s, "transcribe", qaRun, hook);
    row.step = "choose file";
    const t = performance.now();
    await deliver(s, "#tx-file", input);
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
    row.text = { name_ok: /-transcript\.txt$/.test(file.name), words: words(text).length, reference_words: input.words,
      wer_file: wer(TRANSCRIBE_TEXT, text), wer_screen: wer(TRANSCRIBE_TEXT, shown) };
  },

  async cutout({ s, row, qaRun, outDir, hook, input }) {
    await openTool(s, "cutout", qaRun, hook);
    row.step = "choose file";
    const t = performance.now();
    await deliver(s, studioInput("cutout"), input);
    row.step = "result";
    await tapButton(s, "cutout", "Save transparent PNG", COLD);
    row.step = "save PNG";
    const file = await takeSave(s, 0, 60000);
    row.ms = ms(t);
    row.step = "measure";
    row.backend = await backend(s);
    row.file = keep(outDir, "cutout", file);
    row.image = { input_width: input.picture.width, input_height: input.picture.height, ...maskIou(decodePng(file.bytes), input.picture) };
  },

  async "clean-audio"({ s, row, qaRun, outDir, hook, input }) {
    await openTool(s, "clean-audio", qaRun, hook);
    row.step = "choose file";
    const t = performance.now();
    await deliver(s, studioInput("clean-audio"), input);
    row.step = "result";
    await tapButton(s, "clean-audio", "Save clean WAV", COLD);
    row.step = "save clean WAV";
    const clean = await takeSave(s, 0, 60000);
    row.ms = ms(t);
    row.step = "measure";
    row.backend = await backend(s);
    row.file = keep(outDir, "clean-audio", clean);
    row.clean = wavStats(clean.bytes);
    const pcm = readPcm(clean.bytes);
    row.compare = pcm.rate === input.clip.rate ? cleanCompare(pcm.samples, input.clip) : { rate: pcm.rate };
  },

  async upscale({ s, row, qaRun, outDir, hook, input }) {
    await openTool(s, "upscale", qaRun, hook);
    row.step = "choose file";
    const t = performance.now();
    await deliver(s, studioInput("upscale"), input);
    row.step = "result";
    await tapButton(s, "upscale", "Save PNG", COLD);
    row.step = "save PNG";
    const file = await takeSave(s, 0, 60000);
    row.ms = ms(t);
    row.step = "measure";
    row.backend = await backend(s);
    row.file = keep(outDir, "upscale", file);
    row.image = { name_ok: /-upscaled\.png$/.test(file.name), ...upscaleStats(decodePng(file.bytes), input.picture) };
  },
};

export async function runFiles(env = process.env, target) {
  const only = env.IPHONE_FILES_ONLY ? env.IPHONE_FILES_ONLY.split(",").filter(Boolean) : null;
  const mutation = env.IPHONE_FILES_MUTATION ? MUTATIONS[env.IPHONE_FILES_MUTATION] : null;
  if (env.IPHONE_FILES_MUTATION && !mutation) throw Error("Unknown IPHONE_FILES_MUTATION " + env.IPHONE_FILES_MUTATION);
  for (const t of only || []) if (!TOOLS.includes(t)) throw Error("Unknown tool " + t);
  const tools = mutation ? [mutation.tool] : only || TOOLS;
  const outDir = env.IPHONE_FILES_OUT;
  const scratch = outDir ? null : mkdtempSync(join(tmpdir(), "iphone-files-"));
  const inputs = await makeInputs(outDir || scratch, tools, env);
  const qaRun = currentQaRun(env);
  const receipt = { v: 1, origin: target?.origin ?? ORIGIN, ...(target ? { private_candidate: target } : {}), qa_run: qaRun, mutation: env.IPHONE_FILES_MUTATION || null,
    release_before: target ? await verifyBuild(target, qaRun) : await productionRelease(), inputs: {}, tools: {} };
  for (const [tool, i] of Object.entries(inputs))
    receipt.inputs[tool] = { type: i.type, bytes: i.bytes.length, ...(i.picture ? { width: i.picture.width, height: i.picture.height } : {}),
      ...(i.clip ? { seconds: Math.round(i.clip.clean.length / i.clip.rate * 1000) / 1000, noise_dbfs: i.clip.noise_dbfs } : {}),
      ...(i.words ? { words: i.words } : {}) };
  const driver = env.QA_SAFARIDRIVER_URL ? { url: env.QA_SAFARIDRIVER_URL, stop() {} }
    : await startDriver(Number(env.QA_SAFARIDRIVER_PORT) || 51964);
  let s;
  try {
    s = await openSession(driver.url, env.QA_IPHONE_UDID);
    bindPhone(s, target, qaRun);
    const caps = s.capabilities;
    receipt.device = { physical: caps["safari:useSimulator"] === false && String(caps.platformName).toLowerCase() === "ios",
      kind: caps["safari:deviceType"] || null, ios: caps["safari:platformVersion"] || null, safari: caps.browserVersion || null };
    receipt.audit = await auditMark(s, qaRun);
    for (const tool of tools) {
      const row = receipt.tools[tool] = { ok: false, step: "open", ms: null, backend: null };
      try {
        await FLOWS[tool]({ s, row, qaRun, outDir, input: inputs[tool], hook: mutation?.tool === tool ? HOOKS[mutation.hook] : null });
        await s.verifyPage?.(tool);
        row.ok = true;
        row.step = "done";
      } catch (e) {
        if (e instanceof CandidateMismatch) throw e;
        row.error = String(e?.message || e).split("\n")[0].slice(0, 300);
        if (target) row.error = row.error.replaceAll(env.QA_IPHONE_UDID, "[device]");
        if (/session|disconnected|target window/i.test(row.error)) {
          await s.close();
          s = await openSession(driver.url, env.QA_IPHONE_UDID);
          bindPhone(s, target, qaRun);
          receipt.audit.reopened = (receipt.audit.reopened || 0) + 1;
          await auditMark(s, qaRun, false);
        }
      }
      try { row.reports = await s.js("return window.__six && window.__six.reports"); } catch {}
      // A panel that shows an error says why; keep its first line for the report.
      if (!row.ok) try { row.notice = await s.js(`return [...document.querySelectorAll('main[data-panel="${tool}"] [role=alert], main[data-panel="${tool}"] .notice')]
        .map(e => e.textContent.trim()).filter(Boolean)[0]?.slice(0, 160) || null`); } catch {}
    }
  } finally {
    await s?.close();
    driver.stop();
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
  receipt.release_after = target ? await verifyBuild(target, qaRun) : await productionRelease();
  return receipt;
}

if (isMain(import.meta)) {
  readArgs(null, import.meta);
  runFiles().then(r => console.log(JSON.stringify(r, null, 2)), e => {
    console.error(String(e?.message || e).split("\n")[0]);
    process.exitCode = 1;
  });
}
