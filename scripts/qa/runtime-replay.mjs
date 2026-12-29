// Usage: node scripts/qa/runtime-replay.mjs --cache <folder> --port <port> -- command [args...]
//
// Replay pinned JS and WASM for a trusted local QA command using QA_CHROME_PATH.
// Requires QA_MODEL_CACHE=1, QA_PORT, audit diagnostics, OpenSSL and desktop Chrome
// on macOS. Use a fresh browser profile. Keep the command's network guards in
// place. This only supplies Chrome's runtime files. See docs/browser-qa.md.
import { execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { closeSync, constants, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isOfflineCode } from "../../src/tools/offline-code.js";
import { guardArgs, isMain, refuse } from "../args.mjs";
import { currentQaRun } from "../loop/qa-run.mjs";
import pins from "./runtime-pins.json" with { type: "json" };

const hosts = ["cdn.jsdelivr.net", "fastly.jsdelivr.net"];
const sha = (value, encoding = "hex") => createHash("sha256").update(value).digest(encoding);

// The existing cache keys are hashes of the primary URL. Both CDN hosts serve
// the same verified snapshot. No request selects a file on disk.
export function readRuntime(folder, { path, bytes, sha256 }) {
  const url = "https://" + hosts[0] + path;
  if (!hosts.every(host => isOfflineCode("https://" + host + path, ""))) throw Error("Stale runtime pin " + path);
  const fd = openSync(join(folder, sha(url)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size !== bytes) throw Error("Wrong runtime size " + path);
    const body = readFileSync(fd);
    if (body.length !== bytes || sha(body) !== sha256) throw Error("Wrong runtime digest " + path);
    return body;
  } finally {
    closeSync(fd);
  }
}

// The bytes for the exact version a page asked for, checked before any model
// can run on them. A set cache folder is read-only. Without one, the first use
// downloads the pinned file into `saved`.
export async function pinnedRuntime(path, { folder = process.env.RUNTIME_CACHE, saved = "dist/qa-runtimes", get = fetch } = {}) {
  const pin = pins.find(item => item.path === path);
  if (!pin) throw Error("Unpinned runtime " + path);
  if (folder) return readRuntime(folder, pin);
  try { return readRuntime(saved, pin); }
  catch (e) { if (e.code !== "ENOENT") throw e; }
  const url = "https://" + hosts[0] + path;
  const response = await get(url);
  if (!response.ok) throw Error("Runtime download failed " + response.status + " " + path);
  const body = Buffer.from(await response.arrayBuffer());
  if (body.length !== pin.bytes || sha(body) !== pin.sha256) throw Error("Wrong runtime digest " + path);
  mkdirSync(saved, { recursive: true });
  // Two tests may fetch the same file at once. Neither may read half of it.
  const file = join(saved, sha(url)), part = file + "." + randomUUID();
  writeFileSync(part, body);
  renameSync(part, file);
  return body;
}

// In an opaque card, engine-runtime.js retries a failed GPU session by
// importing a fresh module on the CPU. Reuse only these two verified files.
const cpuRetry = new Map([
  "/npm/kokoro-js@1.2.1/dist/kokoro.web.js",
  "/npm/@huggingface/transformers@4.3.2",
].map(path => [path + "?session=1", path]));

export function runtimeHandler(files, counts) {
  return (req, res) => {
    const host = req.headers.host;
    const body = files.get(cpuRetry.get(req.url) ?? req.url);
    if (!hosts.includes(host) || req.socket.servername !== host || !body || !["GET", "OPTIONS"].includes(req.method)) {
      counts.denied++;
      return res.writeHead(403).end();
    }
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("Timing-Allow-Origin", "*");
    if (req.method === "OPTIONS") return res.writeHead(204).end();
    counts[host]++;
    res.writeHead(200, {
      "Content-Type": req.url.endsWith(".wasm") ? "application/wasm" : "application/javascript; charset=utf-8",
      "Content-Length": body.length,
      "Cache-Control": "public,max-age=31536000,immutable",
    }).end(body);
  };
}

// Pipe the one-run key to OpenSSL. Only its public fingerprint goes into
// the private launcher. No trust store, certificate file or saved profile.
function identity() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const key = privateKey.export({ type: "pkcs8", format: "pem" });
  const cert = execFileSync("openssl", ["req", "-new", "-x509", "-key", "/dev/stdin",
    "-subj", "/CN=" + hosts[0], "-days", "1"], { input: key, timeout: 5000 });
  return { key, cert, spki: sha(publicKey.export({ type: "spki", format: "der" }), "base64") };
}

function launcher(port, spki) {
  const rules = [...hosts.map(host => "MAP " + host + ":443 127.0.0.1:" + port),
    "MAP * ~NOTFOUND", "EXCLUDE 127.0.0.1", "EXCLUDE localhost"];
  return [
    "#!/bin/sh",
    'exec "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --disable-background-networking --disable-quic --no-proxy-server' +
      " --ignore-certificate-errors-spki-list=" + spki + " '--host-resolver-rules=" + rules.join(", ") + "' \"$@\"",
    "",
  ].join("\n");
}

// ps is unavailable in the network sandbox. Probe only the detached group
// we started. Once its leader is reaped, a live pid with that number would
// mean reuse. Stop tracking at the first disappearance or identity change.
async function interruptGroup(child, signal, graceMs) {
  const pgid = child.pid;
  if (!(pgid > 1)) return;
  function send(pid, sig) {
    try { return process.kill(pid, sig); }
    catch (e) { if (e.code !== "ESRCH") throw e; return false; }
  }
  const owned = () => send(-pgid, 0) &&
    ((child.exitCode === null && child.signalCode === null) || !send(pgid, 0));
  for (const [sig, wait] of [[signal, graceMs], ["SIGKILL", 1000]]) {
    if (!owned() || !send(-pgid, sig)) return;
    const deadline = Date.now() + wait;
    while (Date.now() < deadline) {
      if (!owned()) return;
      await delay(25);
    }
  }
  if (owned()) throw Error("Interrupted QA group did not stop");
}

export async function runCommand([file, ...args], env, graceMs = 5000) {
  const child = spawn(file, args, { stdio: "inherit", env, detached: true });
  const signals = ["SIGINT", "SIGHUP", "SIGTERM"];
  const interrupted = Promise.withResolvers();
  const stop = signal => interrupted.resolve(signal);
  for (const signal of signals) process.on(signal, stop);
  try {
    const exit = once(child, "exit");
    const result = await Promise.race([exit, interrupted.promise]);
    if (Array.isArray(result)) return result[0] ?? 1;

    // npm can exit before the server it started. Wait for both.
    await interruptGroup(child, result, graceMs);
    await exit;
    return 1;
  } finally {
    for (const signal of signals) process.off(signal, stop);
  }
}

async function replay(folder, port, command) {
  const run = currentQaRun();
  const files = new Map(pins.map(pin => [pin.path, readRuntime(folder, pin)]));
  const counts = { denied: 0, ...Object.fromEntries(hosts.map(host => [host, 0])) };
  const { key, cert, spki } = identity();
  const server = createServer({ key, cert }, runtimeHandler(files, counts));
  // Include clients still negotiating TLS when the command ends.
  const sockets = new Set();
  server.on("connection", socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  const dir = mkdtempSync(join(tmpdir(), "td-runtime-"));
  try {
    const chrome = join(dir, "chrome");
    writeFileSync(chrome, launcher(port, spki), { mode: 0o700 });
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    console.error("runtime-replay: verified", files.size, "files, port", port, "qa_run", run);
    const code = await runCommand(command, { ...process.env, QA_CHROME_PATH: chrome });
    if (code) return code;
    if (counts.denied || !hosts.some(host => counts[host])) throw Error("Denied or unused runtime replay");
    return 0;
  } finally {
    server.close();
    for (const socket of sockets) socket.destroy();
    rmSync(dir, { recursive: true, force: true });
    console.error("runtime-replay:", JSON.stringify(counts));
  }
}

const validPort = value => /^[1-9]\d{3,4}$/.test(value) && Number(value) >= 1024 && Number(value) <= 65535;

if (isMain(import.meta)) {
  guardArgs(null, import.meta);
  const [cacheFlag, folder, portFlag, port, separator, ...command] = process.argv.slice(2);
  if (cacheFlag !== "--cache" || !folder || folder.startsWith("-") || portFlag !== "--port" || !validPort(port) ||
      separator !== "--" || !command[0] || command[0].startsWith("-") || command[0].includes("="))
    refuse("Expected --cache, --port (1024 to 65535) and -- followed by a local command.", import.meta);
  const { QA_PORT, QA_MODEL_CACHE, TOOLDRAWER_DIAGNOSTICS, E2E_PROD, QA_DIRECTORY_ORIGIN, QA_CHROME_PATH } = process.env;
  if (!validPort(QA_PORT) || QA_PORT === port || QA_MODEL_CACHE !== "1" || TOOLDRAWER_DIAGNOSTICS !== "audit" ||
      E2E_PROD || QA_DIRECTORY_ORIGIN || QA_CHROME_PATH || process.platform !== "darwin")
    refuse("Use local macOS QA with a separate QA_PORT, QA_MODEL_CACHE=1, audit diagnostics and no browser or origin override.", import.meta);
  try { process.exitCode = await replay(folder, Number(port), command); }
  catch (e) { console.error("runtime-replay:", e.message); process.exitCode = 1; }
}
