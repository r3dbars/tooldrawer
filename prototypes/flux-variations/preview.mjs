// Run as a separate process only when the Original preview's port is free.
// An origin change would hide the browser's existing model cache.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import { isMain } from "../../scripts/args.mjs";
import { variationWorker } from "./worker-source.mjs";

const base = new URL("../../", import.meta.url);
const page = "/prototypes/flux-variations/index.html?td_probe=audit";
const host = "127.0.0.1:60948";
const assets = new Map();
const read = path => readFileSync(new URL(path, base), "utf8");

// Only expose the panel's actual static imports and the required runtime files.
// No directory serving, model routes, writes, proxies or reporting endpoint.
const hook = registerHooks({
  load(url, context, next) {
    const module = next(url, context);
    if (url.startsWith(base.href)) assets.set("/" + url.slice(base.href.length), module.source);
    return module;
  },
});
try {
  await import("./panel.mjs");
} finally {
  hook.deregister();
}
assets.set(page, read("prototypes/flux-variations/index.html"));
assets.set("/prototypes/flux-variations/start.mjs", read("prototypes/flux-variations/start.mjs"));
for (const file of ["manifest.json", "shapes.json", "edit.js", "kernels.js"])
  assets.set("/flux/" + file, read("public/flux/" + file));
assets.set("/flux/variation-worker.js", variationWorker(read("public/flux/engine.js")));

export function serve(request, response) {
  const path = request.url;
  if (request.headers.host !== host || request.method !== "GET" || !assets.has(path))
    return response.writeHead(404).end();
  response.writeHead(200, {
    "Content-Type": path === page ? "text/html; charset=utf-8"
      : path.endsWith(".json") ? "application/json" : "text/javascript; charset=utf-8",
    "Cache-Control": "no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Security-Policy": "default-src 'self'; img-src blob:; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'",
  });
  response.end(assets.get(path));
}

if (isMain(import.meta)) {
  createServer(serve).listen(60948, "127.0.0.1", () => console.log("http://" + host + page));
}
