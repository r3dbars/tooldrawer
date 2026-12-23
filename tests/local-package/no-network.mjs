// Preloaded with `node --import` by scripts/verify-local-package.mjs.
//
// TD_VERIFY_NET_MODE=block (default): every outbound connection fails.
// TD_VERIFY_NET_MODE=observe: connections go through and are only recorded.
//
// Each attempt is appended to $TD_VERIFY_NET_LOG, so a tool that swallows the
// error is still caught. Local pipes (IPC, stdio) are untouched. Worker
// threads get the same preload, since NODE_OPTIONS preloads skip them.
import { appendFileSync } from "node:fs";
import dns from "node:dns";
import { createRequire, syncBuiltinESMExports } from "node:module";
import net from "node:net";

const require = createRequire(import.meta.url);
const logPath = process.env.TD_VERIFY_NET_LOG;
const observeOnly = process.env.TD_VERIFY_NET_MODE === "observe";

function record(kind, target) {
  if (!logPath) return;
  try {
    appendFileSync(logPath, JSON.stringify({ kind, target: String(target), pid: process.pid, mode: observeOnly ? "observe" : "block" }) + "\n");
  } catch {
    // Best effort: in block mode the caller still gets an error.
  }
}

function blocked(kind, target) {
  record(kind, target);
  const error = new Error(`Network blocked during offline verification (${kind} ${target})`);
  error.code = "ENETUNREACH";
  return error;
}

const describe = (input) => (typeof input === "string" ? input : input?.url ?? input?.href ?? String(input));

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  if (observeOnly) {
    record("fetch", describe(input));
    return originalFetch(input, init);
  }
  throw blocked("fetch", describe(input));
};

const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connect(...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const isPipe =
    (first && typeof first === "object" && typeof first.path === "string") ||
    (typeof first === "string" && !/^\d+$/.test(first));
  if (isPipe) return originalConnect.apply(this, args);
  const target = first && typeof first === "object" ? `${first.host ?? "localhost"}:${first.port}` : `${args[1] ?? "localhost"}:${first}`;
  if (observeOnly) {
    record("socket", target);
    return originalConnect.apply(this, args);
  }
  const error = blocked("socket", target);
  process.nextTick(() => this.destroy(error));
  return this;
};

const originalLookup = dns.lookup;
dns.lookup = function lookup(hostname, options, callback) {
  // Node calls lookup even for server.listen(0, "127.0.0.1"). A literal IP
  // uses no DNS. All outbound sockets (including to that IP) stay guarded.
  if (hostname === "127.0.0.1") return originalLookup.call(this, hostname, options, callback);
  if (observeOnly) {
    record("dns", hostname);
    return originalLookup.call(this, hostname, options, callback);
  }
  const cb = typeof options === "function" ? options : callback;
  const error = blocked("dns", hostname);
  process.nextTick(() => cb(error));
};
const originalPromiseLookup = dns.promises.lookup;
dns.promises.lookup = async function lookup(hostname, options) {
  if (observeOnly) {
    record("dns", hostname);
    return originalPromiseLookup.call(this, hostname, options);
  }
  throw blocked("dns", hostname);
};

const workerThreads = require("node:worker_threads");
const OriginalWorker = workerThreads.Worker;
const self = import.meta.url;
workerThreads.Worker = class GuardedWorker extends OriginalWorker {
  constructor(file, options = {}) {
    if (options.eval && typeof file === "string") {
      // Node skips --import for eval workers, so load the guard first.
      super(`import(${JSON.stringify(self)}).then(() => eval(${JSON.stringify(file)}))`, options);
      return;
    }
    const execArgv = [...(options.execArgv ?? process.execArgv), "--import", self];
    super(file, { ...options, execArgv });
  }
};
syncBuiltinESMExports();
