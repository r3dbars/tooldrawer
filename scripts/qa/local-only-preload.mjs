// Usage: node scripts/qa/local-only.mjs -- command [args...]
// Loaded through NODE_OPTIONS by the launcher. Refuse nonlocal targets before
// lookup and keep fetch replaceable for the Worker and CLI in-memory sinks.
// The OS policy still applies to redirects, native code and children without JS hooks.
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { guardArgs, isMain, refuse } from "../args.mjs";

if (isMain(import.meta)) {
  guardArgs(null, import.meta);
  refuse("Use the launcher to apply OS containment.", import.meta);
}

const ports = new Set(process.env.TD_LOCAL_PORTS.split(",").filter(Boolean));
const hosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function deny() {
  throw Object.assign(Error("Network refused by local-only QA"), { code: "LOCAL_ONLY" });
}

function check(host, port) {
  if (!hosts.has(host) || !ports.has(String(port))) deny();
}

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, ...rest) => {
  const url = new URL(input?.url ?? input);
  if (url.protocol !== "data:" && url.protocol !== "blob:") check(url.hostname, url.port);
  return originalFetch(input, ...rest);
};

// Node passes normalized options in an array for net.connect() and plain
// arguments for socket.connect(). Leave pipe handling to the sandbox.
for (const [prototype, method] of [[net.Socket.prototype, "connect"], [net.Server.prototype, "listen"]]) {
  const original = prototype[method];
  prototype[method] = function (...args) {
    const [first, second] = Array.isArray(args[0]) ? args[0] : args;
    const fallback = method === "connect" ? "localhost" : undefined;
    if (first && typeof first === "object") {
      if (!first.path) check(first.host ?? fallback, first.port);
    } else if (typeof first === "number" || /^\d+$/.test(first)) {
      check(typeof second === "string" ? second : fallback, first);
    }
    return original.apply(this, args);
  };
}

for (const api of [dns, dns.promises]) {
  const lookup = api.lookup;
  api.lookup = function (host, ...args) {
    if (!hosts.has(host)) deny();
    return lookup.call(this, host === "localhost" ? "127.0.0.1" : host, ...args);
  };
  for (const key of Object.keys(api)) {
    if (!/^(resolve|reverse|lookupService)/.test(key)) continue;
    api[key] = deny;
    if (key in api.Resolver.prototype) api.Resolver.prototype[key] = deny;
  }
}
syncBuiltinESMExports();
