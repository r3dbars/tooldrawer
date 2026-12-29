// Pure helpers for scripts/verify-local-package.mjs. No dependencies outside
// Node's standard library, so the verifier runs before any `npm ci`.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";

export function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

// ---------------------------------------------------------------- tarballs

// Reads a .tgz from `npm pack` into [{ path, size, type, data }]. Handles the
// ustar prefix field and pax `path` overrides, which npm emits for long names.
export function readTarGz(gzBytes) {
  const tar = gunzipSync(gzBytes);
  const entries = [];
  let offset = 0;
  let paxPath = null;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const field = (start, length) => {
      const raw = header.subarray(start, start + length);
      const end = raw.indexOf(0);
      return raw.subarray(0, end === -1 ? length : end).toString("utf8");
    };
    const size = parseInt(field(124, 12).trim() || "0", 8);
    const typeFlag = field(156, 1) || "0";
    const prefix = field(345, 155);
    const name = prefix ? `${prefix}/${field(0, 100)}` : field(0, 100);
    const data = tar.subarray(offset + 512, offset + 512 + size);
    offset += 512 + Math.ceil(size / 512) * 512;
    if (typeFlag === "x") {
      const match = /\d+ path=([^\n]*)\n/.exec(data.toString("utf8"));
      paxPath = match ? match[1] : null;
      continue;
    }
    if (typeFlag === "g") continue;
    entries.push({
      path: paxPath ?? name,
      size,
      type: typeFlag === "5" ? "dir" : typeFlag === "0" || typeFlag === "\0" ? "file" : typeFlag,
      data: Buffer.from(data),
    });
    paxPath = null;
  }
  return entries;
}

const FORBIDDEN_PATHS = [
  [/(^|\/)(test|tests|__tests__|fixtures)\//, "test files"],
  [/(^|\/)node_modules\//, "node_modules"],
  [/(^|\/)\.git(\/|$)/, "git metadata"],
  [/(^|\/)\.env(\.|$)|(^|\/)\.dev\.vars|(^|\/)\.npmrc$/, "secrets or local config"],
  [/\.(onnx|bin|ort|safetensors|traineddata(\.gz)?|wav|mp3|m4a)$/i, "model weights or media"],
  [/\.(log|tgz|zip)$/i, "logs or archives"],
];

const RELATIVE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.{1,2}\/[^"']+)["']/g;

function posixJoin(dir, rel) {
  const parts = dir ? dir.split("/") : [];
  for (const part of rel.split("/")) {
    if (part === "." || part === "") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

const LICENSE_FILE = /^(licen[cs]e|copying)/i;

// Dependencies shipped inside the tarball (bundleDependencies), so an install
// never resolves them from npm. npm packs without them, and without an error,
// when node_modules is missing; and each one's license must travel with it.
function bundleProblems(files, pkg) {
  const problems = [];
  for (const name of pkg.bundleDependencies ?? []) {
    if (!files.has(`node_modules/${name}/package.json`)) {
      problems.push(`${name} is not bundled. Run npm ci in the package before packing.`);
    }
  }
  const dirs = new Set([...files.keys()].flatMap((path) =>
    path.match(/^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/)?.[0] ?? []));
  for (const dir of dirs) {
    const licensed = [...files.keys()].some((path) =>
      path.startsWith(dir + "/") && LICENSE_FILE.test(path.slice(dir.length + 1)));
    if (!licensed) problems.push(`${dir} ships without its license file.`);
  }
  return problems;
}

// The video tools' browser code, built by the package's prepack step. Git ignores it,
// so a pack that skipped the build would ship a tool that cannot start.
const VIDEO_RUNTIME = "src/video-runtime/";
const VIDEO_WASM = "ort-wasm-simd-threaded.wasm";
const VIDEO_JSPI_WASM = "ort-wasm-simd-threaded.jspi.wasm";
export const VIDEO_RUNTIME_FILES = Object.freeze([
  "agent.js", "inter.woff2", "Inter-OFL.txt", "worker.js", "transformers.min.js", "ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", VIDEO_WASM,
  "ort.webgpu.min.mjs", "ort-wasm-simd-threaded.jspi.mjs", VIDEO_JSPI_WASM,
  "reframe-agent.js", "reframe-worker.js", "reframe-native.js",
  "moments-worker.js", "moments-pictures.js", "speakers-worker.js", "music-worker.js",
]);
const NOTICE_FILE = /^[^/]+\.txt$/;
// Whose code is inside, and the words that show its notice and its license text came along.
const VIDEO_NOTICES = [
  ["Transformers.js", /transformers\.js/i, /Apache License\s+Version 2\.0/],
  ["ONNX Runtime", /onnx ?runtime/i, /Permission is hereby granted, free of charge/],
  ["Mediabunny", /mediabunny/i, /Mozilla Public License Version 2\.0/],
  ["the Reframe Video models", /^Reframe Video: model and library notices/m, /Copyright \(c\) \d{4}/],
];
// The only files allowed past the usual size limit. 14.8 MB WASM + 17.9 MB JSPI WebGPU WASM in onnxruntime-web 1.31.1.
const LARGE_FILES = new Map([
  [VIDEO_RUNTIME + VIDEO_WASM, 16 * 1024 * 1024],
  [VIDEO_RUNTIME + VIDEO_JSPI_WASM, 20 * 1024 * 1024],
]);
// The whole package as downloaded. Every install of ToolDrawer pays this, also for the
// people who never touch a video. The two WASM files above are most of it.
export const MAX_TARBALL_BYTES = 15 * 1024 * 1024;

function videoRuntimeProblems(files) {
  const names = [...files.keys()].filter((path) => path.startsWith(VIDEO_RUNTIME)).map((path) => path.slice(VIDEO_RUNTIME.length));
  if (!names.length && !["edit-video", "reframe-video"].some((tool) => files.has(`src/tools/${tool}.mjs`))) return [];
  const problems = VIDEO_RUNTIME_FILES.filter((name) => !names.includes(name))
    .map((name) => `${VIDEO_RUNTIME}${name} is missing. Build the video runtime before packing.`);
  for (const name of names) {
    if (!VIDEO_RUNTIME_FILES.includes(name) && !NOTICE_FILE.test(name)) problems.push(`${VIDEO_RUNTIME}${name} is not part of the video runtime.`);
    else if (!files.get(VIDEO_RUNTIME + name).size) problems.push(`${VIDEO_RUNTIME}${name} is empty.`);
  }
  for (const name of [VIDEO_WASM, VIDEO_JSPI_WASM]) {
    const wasm = files.get(VIDEO_RUNTIME + name);
    if (wasm?.size && wasm.data.toString("latin1", 0, 4) !== "\0asm") problems.push(`${VIDEO_RUNTIME}${name} is not WebAssembly.`);
  }
  const notices = names.filter((name) => NOTICE_FILE.test(name)).map((name) => files.get(VIDEO_RUNTIME + name).data.toString("utf8")).join("\n");
  for (const [project, mention, text] of VIDEO_NOTICES) {
    if (!mention.test(notices)) problems.push(`${VIDEO_RUNTIME} has no license notice for ${project}.`);
    else if (!text.test(notices)) problems.push(`${VIDEO_RUNTIME} ships without the license text for ${project}.`);
  }
  return problems;
}

// Returns a list of problems with a packed package. Each problem is a short
// sentence a release reviewer can act on.
// `packedBytes` is the size of the .tgz itself, when the caller has it.
export function tarballProblems(entries, { maxFileBytes = 1024 * 1024, packedBytes = 0 } = {}) {
  const problems = packedBytes > MAX_TARBALL_BYTES ? [`The tarball is ${packedBytes} bytes, over the ${MAX_TARBALL_BYTES}-byte limit.`] : [];
  const files = new Map();
  for (const entry of entries) {
    if (entry.type !== "file") continue;
    if (!entry.path.startsWith("package/")) {
      problems.push(`Entry outside package/: ${entry.path}`);
      continue;
    }
    files.set(entry.path.slice("package/".length), entry);
  }
  const pkgEntry = files.get("package.json");
  if (!pkgEntry) return [...problems, "package.json is missing from the tarball."];
  const pkg = JSON.parse(pkgEntry.data.toString("utf8"));

  for (const required of ["README.md", "LICENSE", "src/shared/model-files.json"]) {
    if (!files.has(required)) problems.push(`${required} is missing from the tarball.`);
  }
  const bins = typeof pkg.bin === "string" ? { [pkg.name]: pkg.bin } : pkg.bin ?? {};
  if (Object.keys(bins).length === 0) problems.push("package.json declares no bin.");
  for (const [name, target] of Object.entries(bins)) {
    const file = files.get(posixJoin("", target));
    if (!file) problems.push(`bin ${name} points at missing ${target}.`);
    else if (!file.data.toString("utf8").startsWith("#!/usr/bin/env node")) {
      problems.push(`bin ${name} (${target}) lacks a "#!/usr/bin/env node" line.`);
    }
  }
  const exportTargets = [];
  const walk = (value) => {
    if (typeof value === "string") exportTargets.push(value);
    else if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  walk(pkg.exports ?? pkg.main ?? []);
  for (const target of exportTargets) {
    if (!files.has(posixJoin("", target))) problems.push(`exports target ${target} is missing.`);
  }

  problems.push(...bundleProblems(files, pkg), ...videoRuntimeProblems(files));
  const bundled = (path) => path.startsWith("node_modules/") && pkg.bundleDependencies?.length;
  for (const [path, entry] of files) {
    if (bundled(path)) continue;
    for (const [pattern, label] of FORBIDDEN_PATHS) {
      if (pattern.test(path)) problems.push(`${path} looks like ${label} and should not ship.`);
    }
    const limit = LARGE_FILES.get(path) ?? maxFileBytes;
    if (entry.size > limit) {
      problems.push(`${path} is ${entry.size} bytes, over the ${limit}-byte limit per file.`);
    }
    if (/\.(mjs|cjs|js)$/.test(path)) {
      const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      const source = entry.data.toString("utf8");
      for (const match of source.matchAll(RELATIVE_IMPORT)) {
        const target = posixJoin(dir, match[1]);
        if (!files.has(target)) problems.push(`${path} imports ${match[1]}, which is not in the tarball.`);
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------- versions

export function versionProblems({ packageVersion, rootVersion, serverJson }) {
  const problems = [];
  if (!/^\d+\.\d+\.\d+$/.test(packageVersion ?? "")) {
    problems.push(`Package version "${packageVersion}" is not a plain x.y.z version.`);
  }
  if (rootVersion !== undefined && rootVersion !== packageVersion) {
    problems.push(`Root package.json is ${rootVersion}; packages/tooldrawer is ${packageVersion}.`);
  }
  if (serverJson) {
    if (serverJson.version !== packageVersion) {
      problems.push(`server.json version is ${serverJson.version}; the package is ${packageVersion}.`);
    }
    for (const entry of serverJson.packages ?? []) {
      if (entry.registryType === "npm" && entry.version !== packageVersion) {
        problems.push(`server.json npm package ${entry.identifier} is ${entry.version}; the package is ${packageVersion}.`);
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------- coverage

// `tools` is the installed catalog (list --json). Every required tool must be
// present, and every present tool needs a CLI and an MCP scenario.
export function coverageProblems(tools, fixtures, requiredMcpNames) {
  const problems = [];
  const byMcp = new Map(tools.map((tool) => [tool.mcpName, tool]));
  for (const name of requiredMcpNames) {
    if (!byMcp.has(name)) problems.push(`Required tool ${name} is missing from the catalog.`);
  }
  const fixtureByCli = new Map(fixtures.map((fixture) => [fixture.cliName, fixture]));
  for (const tool of tools) {
    const fixture = fixtureByCli.get(tool.cliName);
    if (!fixture) {
      problems.push(`${tool.cliName} (${tool.mcpName}) has no fixture. Add one to tests/local-package/fixtures.mjs.`);
      continue;
    }
    if (fixture.mcpName !== tool.mcpName) {
      problems.push(`Fixture ${tool.cliName} expects MCP name ${fixture.mcpName}; the catalog says ${tool.mcpName}.`);
    }
    if (typeof fixture.cli !== "function" && typeof fixture.offline !== "function") {
      problems.push(`Fixture ${tool.cliName} has no CLI scenario.`);
    }
    if (typeof fixture.mcp !== "function") problems.push(`Fixture ${tool.cliName} has no MCP scenario.`);
  }
  return problems;
}

// `cache prepare <tool> --offline` on an empty cache says what a tool needs:
// 0 = nothing to download, 2 = not a preparable tool, 3 = needs a download.
export function classifyPrepareProbe(exitCode, json) {
  if (exitCode === 0 && json?.ok === true) return { kind: "bundled" };
  if (exitCode === 2 && json?.error?.code === "invalid_input") return { kind: "not-preparable" };
  if (exitCode === 3 && json?.error?.code === "network_error") return { kind: "download" };
  return { kind: "unexpected", detail: `exit ${exitCode}, ${JSON.stringify(json)}` };
}

// ---------------------------------------------------------------- downloads

export function hostOf(target) {
  if (target.includes("://")) {
    try {
      return new URL(target).hostname;
    } catch {
      return target;
    }
  }
  return target.replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
}

// Hosts a download contacted without being allowed to. `log` is the observed network
// log. `pinned` lists the exact files that have no mirror, as { url, redirects }.
// Only a process that asked for one of those addresses may use its host, or a host
// its publisher redirects to. Everything else still has to use `allowedHosts`.
export function unexpectedHosts(log, { allowedHosts, pinned }) {
  const byUrl = new Map(pinned.map((file) => [file.url, file]));
  const byPid = new Map();
  for (const entry of log) {
    const file = entry.kind === "fetch" && byUrl.get(entry.target);
    if (file) byPid.set(entry.pid, [...(byPid.get(entry.pid) ?? []), file]);
  }
  return [...new Set(log.filter((entry) => {
    const host = hostOf(entry.target);
    if (allowedHosts.has(host)) return false;
    return !(byPid.get(entry.pid) ?? []).some(({ url, redirects }) => host === new URL(url).hostname || (redirects && host.endsWith(redirects)));
  }).map((entry) => hostOf(entry.target)))];
}

// ---------------------------------------------------------------- performance

// Budgets are milliseconds at scale 1, about 5-10x what a 2024 laptop
// measures, to leave room for shared CI runners. Keys ending in .rtf are real
// time factors (processing time / audio length). A key without a budget is
// recorded but never fails. Timings include model load: each CLI call is a
// fresh process, as it is for an agent.
export const DEFAULT_BUDGETS = Object.freeze({
  "cli.version": 750,
  "cli.help": 1000,
  "cli.list": 1000,
  "cli.schema": 1000,
  "cli.bin-shim": 2000,
  "mcp.initialize": 3000,
  "mcp.tools-list": 1000,
  "mcp.shutdown": 3000,
  "cache.prepare.warm": 3000,
  "cache.prepare.warm:edit-video": 20000, // reads and hashes 579 MB
  "speak.cli": 15000,
  "speak.rtf": 4,
  "speak.mcp.warm": 6000,
  "transcribe.cli": 10000,
  "transcribe.rtf": 3,
  "cutout.cli": 15000,
  "clean-audio.cli": 6000,
  "clean-audio.rtf": 1,
  "upscale.cli": 6000,
  "edit-video.cli": 180000, // an 11-second video; starts Chrome and loads 579 MB of models
  "add-captions.cli": 180000, // the same video; starts Chrome and shares the 547 MB speech model
  "reframe-video.cli": 90000, // the same video; starts Chrome and loads 23 MB of models
  "find-moments.cli": 30000, // ONNX TinyCLIP frame indexing in Node
  "identify-speakers.cli": 30000, // ONNX Nemotron-3 diarization in Node
  "remove-music.cli": 30000, // ONNX SCNet stereo separation in Node
});

// `key` may carry a ":label" suffix (cache.prepare.warm:speak) that shares
// the unlabelled budget.
export function evaluateBudget(key, value, { budgets = DEFAULT_BUDGETS, scale = 1 } = {}) {
  const base = budgets[key] ?? budgets[key.split(":")[0]];
  if (base === undefined) return { key, value, budget: null, ok: true };
  const budget = key.split(":")[0].endsWith(".rtf") ? Math.round(base * scale * 100) / 100 : Math.round(base * scale);
  return { key, value, budget, ok: value <= budget };
}

// ---------------------------------------------------------------- audio

export function parseWav(buffer) {
  assert.ok(buffer.length >= 44, `WAV too short: ${buffer.length} bytes`);
  assert.equal(buffer.toString("ascii", 0, 4), "RIFF", "Missing RIFF header");
  assert.equal(buffer.toString("ascii", 8, 12), "WAVE", "Missing WAVE header");
  let fmt = null;
  let data = null;
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = Math.min(start + size, buffer.length);
    if (id === "fmt ") {
      fmt = {
        audioFormat: buffer.readUInt16LE(start),
        channels: buffer.readUInt16LE(start + 2),
        sampleRate: buffer.readUInt32LE(start + 4),
        bitsPerSample: buffer.readUInt16LE(start + 14),
      };
    } else if (id === "data") {
      data = buffer.subarray(start, end);
    }
    offset = start + size + (size & 1);
  }
  assert.ok(fmt, "WAV missing fmt chunk");
  assert.ok(data, "WAV missing data chunk");
  assert.equal(fmt.audioFormat, 1, `Expected PCM, got format ${fmt.audioFormat}`);
  assert.equal(fmt.bitsPerSample, 16, `Expected 16-bit, got ${fmt.bitsPerSample}`);
  const frames = Math.floor(data.length / 2 / fmt.channels);
  const samples = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let mono = 0;
    for (let c = 0; c < fmt.channels; c++) mono += data.readInt16LE((i * fmt.channels + c) * 2) / 32768;
    samples[i] = mono / fmt.channels;
  }
  return { ...fmt, samples, sampleCount: frames, durationSec: frames / fmt.sampleRate, rms: rms(samples) };
}

export function rms(samples, start = 0, end = samples.length) {
  const from = Math.max(0, Math.floor(start));
  const to = Math.min(samples.length, Math.floor(end));
  if (to <= from) return 0;
  let sum = 0;
  for (let i = from; i < to; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / (to - from));
}

export function encodeWav16(samples, sampleRate) {
  const bytes = samples.length * 2;
  const buf = Buffer.alloc(44 + bytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + bytes, 4);
  buf.write("WAVEfmt ", 8, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(bytes, 40);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), 44 + i * 2);
  }
  return buf;
}

export function seededNoise(seed, amplitude) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return ((state / 0xffffffff) * 2 - 1) * amplitude;
  };
}

// Doubles the sample rate by linear interpolation (24 kHz speech -> 48 kHz).
export function upsample2x(samples) {
  const out = new Float32Array(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const next = i + 1 < samples.length ? samples[i + 1] : samples[i];
    out[i * 2] = samples[i];
    out[i * 2 + 1] = 0.5 * (samples[i] + next);
  }
  return out;
}

export function trimActive(samples, sampleRate, maxSeconds) {
  let start = 0;
  while (start < samples.length && Math.abs(samples[start]) < 0.015) start++;
  let end = samples.length - 1;
  while (end > start && Math.abs(samples[end]) < 0.015) end--;
  const pad = Math.round(sampleRate * 0.03);
  start = Math.max(0, start - pad);
  end = Math.min(samples.length, end + pad, start + Math.round(sampleRate * maxSeconds));
  return samples.subarray(start, end);
}

// speech + noisy pause + speech, with steady noise throughout.
export function noisyTwoBursts(speech, sampleRate, { pauseSec = 1.5, noise = 0.02, seed = 0x5eed } = {}) {
  const pause = Math.round(sampleRate * pauseSec);
  const total = speech.length * 2 + pause;
  const out = new Float32Array(total);
  const next = seededNoise(seed, noise);
  for (let i = 0; i < total; i++) {
    const inFirst = i < speech.length;
    const inSecond = i >= speech.length + pause;
    const voice = inFirst ? speech[i] : inSecond ? speech[i - speech.length - pause] : 0;
    out[i] = Math.max(-1, Math.min(1, voice + next()));
  }
  return { samples: out, quiet: [speech.length + Math.round(sampleRate * 0.3), speech.length + pause - Math.round(sampleRate * 0.3)] };
}

// A voiced, syllable-paced harmonic signal. Used before any speech model is
// downloaded, so it only checks file shape, not denoise quality.
export function syntheticVoice(sampleRate, seconds) {
  const out = new Float32Array(Math.round(sampleRate * seconds));
  for (let i = 0; i < out.length; i++) {
    const t = i / sampleRate;
    const f0 = 140 + 25 * Math.sin(2 * Math.PI * 3 * t);
    const envelope = 0.5 - 0.5 * Math.cos(2 * Math.PI * 4 * t);
    let v = 0;
    for (let h = 1; h <= 8; h++) v += Math.sin(2 * Math.PI * f0 * h * t) / h;
    out[i] = 0.25 * envelope * v;
  }
  return out;
}

// A sung vowel with formants and a syllable rhythm. Unlike syntheticVoice,
// RNNoise hears it as a voice, so it can check that a voice survives cleaning
// without any speech model, the same on every machine.
export function syntheticVowel(sampleRate, seconds) {
  const out = new Float32Array(Math.round(sampleRate * seconds));
  for (let i = 0; i < out.length; i++) {
    const t = i / sampleRate, f0 = 140 + 30 * Math.sin(2 * Math.PI * 3 * t);
    const phase = 140 * t - (30 / (6 * Math.PI)) * Math.cos(6 * Math.PI * t);
    let v = 0;
    for (let h = 1; h < 30; h++) {
      const f = h * f0;
      v += (Math.exp(-((f - 700) ** 2) / 2e5) + 0.6 * Math.exp(-((f - 1200) ** 2) / 3e5)
        + 0.3 * Math.exp(-((f - 2500) ** 2) / 5e5)) * Math.sin(2 * Math.PI * h * phase);
    }
    out[i] = 0.08 * v * Math.max(0, Math.sin(5 * Math.PI * t)) ** 0.5;
  }
  return out;
}

// ---------------------------------------------------------------- time codes

export const SRT_RANGE = /\d{2}:\d{2}:\d{2},\d{3}\s+-->\s+\d{2}:\d{2}:\d{2},\d{3}/;
export const VTT_RANGE = /\d{2}:\d{2}:\d{2}\.\d{3}\s+-->\s+\d{2}:\d{2}:\d{2}\.\d{3}/;
