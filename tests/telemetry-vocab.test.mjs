import { KOKORO_VOICES } from "../src/tools/kokoro-voices.js";
import { QUICK_VOICES } from "../src/tools/quick-voices.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { CODES } from "../packages/tooldrawer/src/core/errors.mjs";
import { CLI_ERROR_CODES } from "../packages/tooldrawer/src/core/reasons.mjs";
import {
  ERROR_NAMES, ERROR_CODES, ERROR_STAGES, FALLBACK_REASONS, MODEL_STAGES, MODEL_IDS, PANEL_ACTIONS, PANEL_MODES, HOST_APPS,
  GPU_VENDORS, VOICE_IDS, MAX_MSG, scrubMessage, isScrubbedMessage, errorName, errorStatus, classifyError,
  errorFields, editShape,
} from "../src/telemetry/vocab.js";

const safe = /^[\x20-\x21\x23-\x5b\x5d-\x7e]+$/;

test("every vocabulary list is unique, bounded and safe to embed in JSON", () => {
  for (const [name, list] of Object.entries({ ERROR_NAMES, ERROR_CODES, ERROR_STAGES, MODEL_STAGES, MODEL_IDS,
    PANEL_ACTIONS, PANEL_MODES, HOST_APPS, GPU_VENDORS, VOICE_IDS })) {
    assert.ok(list.length > 0, name);
    assert.equal(new Set(list).size, list.length, name + " has duplicates");
    for (const v of list) assert.ok(typeof v === "string" && safe.test(v) && v.length <= 63, name + ": " + v);
  }
});

test("ERROR_CODES keeps its original order; new codes are only appended", () => {
  const original = [
    "fetch_failed", "offline", "http_400", "http_401", "http_403", "http_404", "http_408", "http_410",
    "http_413", "http_429", "http_4xx", "http_500", "http_502", "http_503", "http_504", "http_5xx",
    "cors_blocked", "csp_blocked", "redirect_blocked", "connection_reset", "dns_failed", "tls_failed",
    "stalled", "timeout", "aborted",
    "hash_mismatch", "size_mismatch", "truncated", "bad_format", "decompress_failed", "parse_failed",
    "quota_exceeded", "cache_unavailable", "opfs_unavailable", "idb_failed", "storage_blocked",
    "wasm_compile", "wasm_memory", "wasm_unsupported", "simd_unsupported", "threads_unsupported",
    "webgpu_unavailable", "webgpu_no_adapter", "webgpu_device_lost", "webgpu_oom", "webgpu_validation",
    "shader_compile", "out_of_memory", "worker_failed", "worker_crashed", "session_failed", "inference_failed",
    "decode_failed", "unsupported_format", "audio_context_failed", "autoplay_blocked", "mic_denied",
    "mic_unavailable", "encode_failed",
    "host_timeout", "host_refused", "host_unsupported", "sandbox_blocked", "download_blocked",
    "cancelled", "busy", "empty_input", "too_large", "permission_denied", "security_error",
    "not_supported", "invalid_state", "unknown",
  ];
  assert.deepEqual(ERROR_CODES.slice(0, original.length), original);
});

test("the guide lists every error stage and code", async () => {
  const guide = await readFile(new URL("../docs/telemetry-reference.md", import.meta.url), "utf8");
  const tables = guide.slice(guide.indexOf("## Error vocabulary"));
  const missing = [...ERROR_STAGES, ...ERROR_CODES].filter(label => !tables.includes("`" + label + "`"));
  assert.deepEqual(missing, [], "add these to the tables under Error vocabulary in docs/telemetry-reference.md");
});

test("every error code written in the code is in the vocabulary", () => {
  // classifyError() and the package's coded() report a code they do not know as "unknown".
  const web = [...ERROR_CODES, ...ERROR_STAGES, ...FALLBACK_REASONS], unknown = [];
  let found = 0;
  for (const [folder, known] of [["src/tools/", web], ["src/ui/", web],
    ["packages/tooldrawer/src/", [...CLI_ERROR_CODES, ...Object.keys(CODES)]]]) {
    const url = new URL("../" + folder, import.meta.url);
    for (const file of readdirSync(url, { recursive: true })) {
      if (!/\.m?js$/.test(file) || /generated|^(shared|video-runtime)\//.test(file)) continue;
      readFileSync(new URL(file, url), "utf8").split("\n").forEach((line, i) => {
        if (!/\b(code|errCode|err_code)(:| =| ===| \?\?) |\b(coded|crashed|failed|fault|plain)\(|^\s*\}\), "/.test(line)) return;
        for (const [, code] of line.matchAll(/"([a-z]+(?:_[a-z0-9]+)+)"/g)) {
          if (code === "err_code") continue; // The name of the field.
          found++;
          if (!known.includes(code)) unknown.push(`${folder}${file}:${i + 1} ${code}`);
        }
      });
    }
  }
  assert.ok(found > 200, "found only " + found);
  assert.deepEqual(unknown, [], "Reports would call these unknown. Add them to ERROR_CODES in src/telemetry/vocab.js, and a code of the package to CLI_ERROR_CODES in core/reasons.mjs.");
});

test("voice labels match the voices the speech tools ship", async () => {
  const quick = QUICK_VOICES.map(voice => voice.id);
  assert.ok(quick.length >= 4);
  for (const id of quick) assert.ok(VOICE_IDS.includes(id), id);
  for (const { id } of KOKORO_VOICES) assert.ok(VOICE_IDS.includes(id), id);
  assert.ok(VOICE_IDS.includes("device"));
});

test("scrubMessage removes links, emails, quoted text, paths, ids and long numbers", () => {
  const cases = [
    ["Failed to fetch", "Failed to fetch"],
    ["Fetch https://cdn.example.com/models/kokoro.onnx?sig=abc failed", "Fetch <url> failed"],
    ["blob:https://tooldrawer.app/0f1e2d3c-aaaa-4bbb-8ccc-0123456789ab not found", "<url> not found"],
    ["Refused to load data:text/plain;base64,SGVsbG8= here", "Refused to load <url> here"],
    ["Loaded www.example.org/path ok", "Loaded <url> ok"],
    ["Sent to robin.vale@example.com today", "Sent to <email> today"],
    ['Unexpected token \'<\', "<!DOCTYPE "... is not valid JSON', "Unexpected token <q>, <q>... is not valid JSON"],
    ["JSON Parse error: Unexpected identifier \"Robin Vale\"", "JSON Parse error: Unexpected identifier <q>"],
    ["JSON.parse: unexpected character at line 1 column 1 of the JSON data", "JSON.parse: unexpected character at line 1 column 1 of the JSON data"],
    ["Can't open “Quarterly plan.pdf”", "Can't open <q>"],
    ["Cannot read file /Users/robin/Documents/plan.txt", "Cannot read file <path>"],
    ["Cannot read file C:\\Users\\Robin\\Desktop\\plan.txt", "Cannot read file <path>"],
    ["Cannot read file D:\\plan.txt", "Cannot read file <path>"],
    ["Open ~/notes.txt failed", "Open <path> failed"],
    // A bare document or media filename, with or without accents; model and code files keep their names.
    ["Failed to decode canary-7f3a.pdf", "Failed to decode <file>"],
    ["Could not read résumé.docx (page 2)", "Could not read <file> (page 2)"],
    ["Bad cue in clip.final.srt:12", "Bad cue in <file>:12"],
    ["Cannot open 'Project Cedar'.wav", "Cannot open <q><file>"],
    ["Unable to decode Quindle(2).mp3", "Unable to decode <file>"],
    ["Cannot open takes/Meadow's-demo (2).wav", "Cannot open <file>"],
    ["Cannot open “Quindle (2).WAVE”", "Cannot open <q>"],
    ["Cannot read réunion.caf, memo.amr or draft.3gp:12", "Cannot read <file>, <file> or <file>:12"],
    ["Fetch ort-wasm-simd.wasm failed", "Fetch ort-wasm-simd.wasm failed"],
    ["Loaded model.onnx and tokenizer.json", "Loaded model.onnx and tokenizer.json"],
    ["Order 1234567 failed", "Order # failed"],
    ["Request 0123abcdef9876 failed", "Request <id> failed"],
    ["Token eyJhbGciOiJIUzI1NiJ9abcdefghijklmnop expired", "Token <id> expired"],
    ["Café résumé 東京 failed", "Caf r sum failed"],
    ["line one\nline two\ttab", "line one line two tab"],
    ["back\\slash and @handle", "back slash and handle"],
    ["Cannot open Jane Smith resume.pdf", "Cannot open Jane Smith <file>"],
    ["Decode failed for IMG_0042.HEIC", "Decode failed for <file>"],
    ["Load ort-wasm-simd.wasm failed", "Load ort-wasm-simd.wasm failed"],
    ["Error at worker.js:12:5", "Error at worker.js:12:5"],
    ["Sent to robin.vale@corp today", "Sent to <email> today"],
    ["Fetch files.corp.internal:8443/share failed", "Fetch <url> failed"],
    ["Fetch intranet.example/a/b failed", "Fetch <url> failed"],
    ["Connect 10.0.0.12 refused", "Connect <url> refused"],
    ["Connect 192.168.1.20:8080 refused", "Connect <url> refused"],
    ["Fetch localhost:3000/api failed", "Fetch <url> failed"],
  ];
  for (const [input, want] of cases) assert.equal(scrubMessage(input), want, input);
  assert.equal(scrubMessage(""), undefined);
  assert.equal(scrubMessage(42), undefined);
  assert.equal(scrubMessage("“Robin”"), "<q>");
  assert.equal(scrubMessage("東京"), undefined);
});

test("scrubMessage caps length and never joins runs it separated", () => {
  const long = scrubMessage("word ".repeat(1000));
  assert.ok(long.length <= MAX_MSG);
  assert.ok(long.endsWith("~"));
  // Removing a non-ASCII separator must not create a new long identifier.
  const joined = scrubMessage("abcdefghijkl\u00e9mnopqrstuvwx");
  assert.ok(isScrubbedMessage(joined), joined);
  assert.ok(isScrubbedMessage(scrubMessage("ab\"cd" + "x".repeat(30))));
});

function rng(seed) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

test("scrubMessage output is stable and always passes the collector check", () => {
  const pieces = [
    "Failed to fetch", "https://example.com/a/b?c=1", "robin@example.com", "\"quoted text\"", "'single'", "`tick`",
    "/Users/robin/a.txt", "C:\\Users\\Robin\\a", "0123456789abcdef", "12345678", "東京", "é", "\u201cq\u201d",
    "://", "@", "\\", "\"", "'", "~", "~/x", "a/b/c", "<url>", "<q>", "#", " ", "\n", "x".repeat(30), "deadbeef",
    "ERROR_CODE: 1", "WebAssembly.Memory()", "net::ERR_FAILED", "can't", "www.example.org", "blob:", "data:",
    "robin_resume.pdf ", "robin@corp", "robin.example:8080/x", "10.0.0.12", "localhost:3000", "<file>", ".pdf",
  ];
  const r = rng(7);
  for (let i = 0; i < 3000; i++) {
    let s = "";
    const n = 1 + Math.floor(r() * 12);
    for (let j = 0; j < n; j++) s += pieces[Math.floor(r() * pieces.length)] + (r() < 0.5 ? " " : "");
    if (i % 50 === 0) s = s.repeat(20);
    const out = scrubMessage(s);
    if (out === undefined) continue;
    assert.equal(scrubMessage(out), out, JSON.stringify(s));
    assert.ok(isScrubbedMessage(out), JSON.stringify(s) + " -> " + JSON.stringify(out));
    assert.ok(!/robin|example|東京|10\.0\.0|localhost/i.test(out), JSON.stringify(s) + " -> " + out);
  }
});

test("isScrubbedMessage rejects raw messages a client should have scrubbed", () => {
  for (const bad of [
    "", 1, null, "x".repeat(MAX_MSG + 1), "see https://example.com", "mail robin@example.com", 'said "hi"',
    "path /a/b/c", "id 0123456789", "hex deadbeefcafe", "caf\u00e9", "back\\slash", "a://b", "tab\there", " lead",
  ]) assert.equal(isScrubbedMessage(bad), false, JSON.stringify(bad));
  for (const good of ["Failed to fetch", "Fetch <url> failed", "Out of memory: Cannot allocate Wasm memory for new instance"])
    assert.ok(isScrubbedMessage(good), good);
});

test("classifyError maps real browser, runtime and model loader messages to fixed codes", () => {
  const cases = [
    [new TypeError("Failed to fetch"), "fetch_failed"],
    [new TypeError("Load failed"), "fetch_failed"],
    [new TypeError("NetworkError when attempting to fetch resource."), "fetch_failed"],
    [new TypeError("The network connection was lost."), "connection_reset"],
    [new TypeError("The Internet connection appears to be offline."), "offline"],
    [new TypeError("net::ERR_INTERNET_DISCONNECTED"), "offline"],
    [new TypeError("net::ERR_NAME_NOT_RESOLVED"), "dns_failed"],
    [new TypeError("A server with the specified hostname could not be found."), "dns_failed"],
    [new TypeError("net::ERR_CERT_DATE_INVALID"), "tls_failed"],
    [new TypeError("net::ERR_CONNECTION_RESET"), "connection_reset"],
    [new TypeError("net::ERR_HTTP2_PROTOCOL_ERROR"), "connection_reset"],
    [new TypeError("net::ERR_BLOCKED_BY_CLIENT"), "blocked_by_client"],
    [new TypeError("net::ERR_CONTENT_LENGTH_MISMATCH"), "size_mismatch"],
    [new TypeError("Failed to fetch dynamically imported module: https://tooldrawer.app/a.js"), "module_load_failed"],
    [new TypeError("Importing a module script failed."), "module_load_failed"],
    [new TypeError("error loading dynamically imported module"), "module_load_failed"],
    [new Error("Refused to connect because it violates the Content Security Policy"), "csp_blocked"],
    // A policy that blocks WebAssembly compiles is a compile failure, not a blocked download.
    [Object.assign(new Error("WebAssembly.instantiate(): Refused to compile or instantiate WebAssembly module because 'unsafe-eval' is not an allowed source of script in the following Content Security Policy directive"), { name: "CompileError" }), "wasm_compile"],
    [new Error("Refused to create a WebAssembly object because 'unsafe-eval' or 'wasm-unsafe-eval' is not an allowed source of script"), "wasm_compile"],
    [new Error("call to WebAssembly.instantiate() blocked by CSP"), "wasm_compile"],
    [new Error("GPU device lost"), "webgpu_device_lost"],
    [new Error("Device was destroyed."), "webgpu_device_lost"],
    [new Error("Failed to get GPU adapter."), "webgpu_no_adapter"],
    [new Error("WebGPU is not supported in this browser"), "webgpu_unavailable"],
    [new RangeError("Out of memory: Cannot allocate Wasm memory for new instance"), "wasm_memory"],
    [new RangeError("WebAssembly.Memory(): could not allocate memory"), "wasm_memory"],
    [new RangeError("Array buffer allocation failed"), "out_of_memory"],
    [new Error("Aborted(OOM)"), "out_of_memory"],
    [new Error("failed to create session"), "session_failed"],
    [new Error("Can't create a session. ERROR_CODE: 1, ERROR_MESSAGE: bad model"), "session_failed"],
    [new Error("no available backend found. ERR: [wasm] RangeError: bad"), "session_failed"],
    [new SyntaxError("Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON"), "parse_failed"],
    [new SyntaxError("Unexpected end of JSON input"), "parse_failed"],
    [new SyntaxError("JSON Parse error: Unexpected identifier \"abc\""), "parse_failed"],
    [new SyntaxError("JSON.parse: unexpected character at line 1 column 1 of the JSON data"), "parse_failed"],
    [new SyntaxError("The string did not match the expected pattern."), "parse_failed"],
    [new Error("Model download stalled"), "stalled"],
    [new Error("Installation finished with errors"), "unknown"],
    [new Error("Zoom level changed"), "unknown"],
    [new Error("Voice frame did not respond"), "unknown"],
    [Object.assign(new Error("x"), { name: "VoiceFrameTimeout" }), "timeout"],
    [new DOMException("Cancelled", "AbortError"), "cancelled"],
    [new DOMException("The operation was aborted.", "AbortError"), "aborted"],
    [new DOMException("The quota has been exceeded.", "QuotaExceededError"), "quota_exceeded"],
    [new DOMException("Local model blocked.", "SecurityError"), "security_error"],
    [new DOMException("No readable audio track. Try WAV, MP3 or a video with AAC audio.", "EncodingError"), "decode_failed"],
    [new DOMException("Permission denied", "NotAllowedError"), "permission_denied"],
    [Object.assign(new Error("Not found"), { status: 404 }), "http_404"],
    [Object.assign(new Error("teapot"), { status: 418 }), "http_4xx"],
    [new Error("HTTP 503 from mirror"), "http_503"],
    [Object.assign(new Error("whatever"), { code: "hash_mismatch" }), "hash_mismatch"],
    ["Failed to fetch", "fetch_failed"],
    [null, "unknown"],
    [{}, "unknown"],
  ];
  for (const [err, want] of cases) assert.equal(classifyError(err), want, String(err?.message ?? err));
  for (const [err] of cases) assert.ok(ERROR_CODES.includes(classifyError(err)));
});

test("errorName keeps only known names and falls back to the constructor", () => {
  class SdkError extends Error { constructor(m) { super(m); this.name = "SdkError"; } }
  class CaptionError extends Error {}
  class Mystery extends Error { constructor() { super("x"); this.name = "Robin's custom error"; } }
  assert.equal(errorName(new TypeError("x")), "TypeError");
  assert.equal(errorName(new DOMException("x", "NotReadableError")), "NotReadableError");
  assert.equal(errorName(new DOMException("x", "SomethingNew")), "DOMException");
  assert.equal(errorName(new SdkError("x")), "SdkError");
  assert.equal(errorName(new CaptionError("x")), "Error");
  assert.equal(errorName(new Mystery()), "other");
  assert.equal(errorName("Failed to fetch"), "other");
  assert.equal(errorName(undefined), "other");
  if (typeof ErrorEvent === "function") assert.equal(errorName(new ErrorEvent("error", { message: "x" })), "ErrorEvent");
});

test("errorStatus and errorFields stay bounded; err_msg only with detail", () => {
  assert.equal(errorStatus({ status: 404 }), 404);
  assert.equal(errorStatus({ response: { status: 502 } }), 502);
  assert.equal(errorStatus({ status: 99 }), undefined);
  assert.equal(errorStatus({ status: 1000 }), undefined);
  const err = Object.assign(new TypeError("Fetch https://example.com/x failed for robin@example.com"), { status: 503 });
  assert.deepEqual(errorFields(err), { err_name: "TypeError", err_code: "http_503", status: 503 });
  const detail = errorFields(err, { detail: true });
  assert.equal(detail.err_msg, "Fetch <url> failed for <email>");
  assert.ok(isScrubbedMessage(detail.err_msg));
  assert.deepEqual(errorFields(null), { err_name: "other", err_code: "unknown" });
  assert.deepEqual(errorFields("Load failed", { detail: true }), { err_name: "other", err_code: "fetch_failed", err_msg: "Load failed" });
});

test("editShape reports sizes only", () => {
  assert.deepEqual(editShape("Robin wrote this", "Robin wrote"), { chars: 11, chars_added: 0, chars_removed: 5 });
  assert.deepEqual(editShape(undefined, "abc"), { chars: 3, chars_added: 3, chars_removed: 0 });
  assert.deepEqual(editShape("", "x".repeat(2000000)), { chars: 1000000, chars_added: 1000000, chars_removed: 0 });
});

test("phase 3 additions: names, codes, models, backends, asset and transfer labels", async () => {
  const v = await import("../src/telemetry/vocab.js");
  const scrub = await import("../src/telemetry/scrub.js");
  assert.equal(v.scrubMessage, scrub.scrubMessage, "vocab re-exports the dependency-free scrubber");
  assert.equal(v.isScrubbedMessage, scrub.isScrubbedMessage);
  assert.equal(v.MAX_MSG, scrub.MAX_MSG);
  assert.doesNotMatch(await readFile(new URL("../src/telemetry/scrub.js", import.meta.url), "utf8"), /^\s*import\b/m);
  for (const name of ["FrameDenied", "VoiceHandshakeError", "VoiceSynthesisError"]) assert.ok(ERROR_NAMES.includes(name), name);
  // Appended codes keep their order; later appends follow them.
  const appended = ERROR_CODES.indexOf("webgl_unavailable");
  assert.deepEqual(ERROR_CODES.slice(appended, appended + 3), ["webgl_unavailable", "webgl_context_lost", "invalid_input"]);
  for (const id of ["diarize", "cohere", "filler", "marblenet_vad", "firered_vad", "ced"]) assert.ok(MODEL_IDS.includes(id), id);
  assert.equal(MODEL_IDS.at(-1), "other");
  for (const [name, list] of Object.entries({ BACKENDS: v.BACKENDS, ASSET_KINDS: v.ASSET_KINDS, TRANSFER_KINDS: v.TRANSFER_KINDS })) {
    assert.equal(new Set(list).size, list.length, name);
    assert.ok(list.includes("other"), name);
    for (const x of list) assert.match(x, /^[a-z0-9_]{1,24}$/);
  }
});

test("phase 3 classification rules", () => {
  const cases = [
    [new Error("Skipped uncached model download"), "cancelled"],
    [new Error("Invalid voice output"), "inference_failed"],
    [new Error("WebGL context lost"), "webgl_context_lost"],
    [new Error("WebGL 2 is not available"), "webgl_unavailable"],
    [new Error("Could not create a WebGL2 context"), "webgl_unavailable"],
    [Object.assign(new Error("Voice frame unavailable"), { name: "FrameDenied" }), "csp_blocked"],
    [Object.assign(new Error("Could not run Kokoro in this chat."), { name: "VoiceSynthesisError" }), "inference_failed"],
    [Object.assign(new Error("Voice frame unavailable"), { name: "VoiceHandshakeError" }), "unknown"],
    [new Error("Failed to download the model"), "fetch_failed"],
  ];
  for (const [err, want] of cases) assert.equal(classifyError(err), want, err.message);
  assert.equal(errorName(Object.assign(new Error("x"), { name: "VoiceHandshakeError" })), "VoiceHandshakeError");
});

test("exception classification never coerces nested content or rereads status and message", () => {
  let reads = 0, messages = 0, conversions = 0;
  const nested = { content: ["private.example"], toString() { conversions++; return "HTTP 403"; } };
  assert.deepEqual(errorFields({ name: nested, code: nested, message: nested, constructor: { name: nested } },
    { detail: true }), { err_name: "other", err_code: "unknown" });
  assert.equal(conversions, 0);
  assert.deepEqual(errorFields({
    get response() { return { status: ++reads === 1 ? 503 : 404 }; },
    get message() { messages++; return "retry"; },
    get name() { throw Error("synthetic"); },
  }, { detail: true }), { err_name: "other", err_code: "http_503", status: 503, err_msg: "retry" });
  assert.deepEqual([reads, messages], [1, 1]);
});

test("local diagnostics remove IPv6 links, bare host suffixes and query values", () => {
  for (const [input, expected] of [
    ["https://[::1]:8443/private?token=secret", "<url>"],
    ["example.com?token=secret", "<url>"],
    ["example.test#secret", "<url>"],
    ["GET /api/events?q=TokenCanary&x=42 failed", "GET <path><query> failed"],
    ["?q=TokenCanary", "<query>"],
    ["Ready?", "Ready?"],
  ]) {
    assert.equal(scrubMessage(input), expected);
    assert.equal(scrubMessage(expected), expected);
  }
});
