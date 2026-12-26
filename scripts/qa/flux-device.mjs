// Check desktop browser support for local image generation without downloading a model.
// Run node scripts/qa/flux-device.mjs and open the printed loopback URL. Ctrl+C stops it.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { isMain, readArgs } from "../args.mjs";
import { handheld } from "../../src/tools/device.js";

const page = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Image Generator · Browser check</title>
<main>
<h1>Can this browser try Image Generator?</h1>
<p>Check space for a fresh 16 GB download, write and remove a tiny test file in browser storage
and run a small graphics calculation. No model download or image generation.</p>
<button type="button" disabled>Check this browser</button>
<p role="status"></p>
<p>Only share the report below if you choose. Nothing is submitted.</p>
<pre></pre>
</main><script src="/check.js"></script></html>`;

function checkPage() {
  const button = document.querySelector("button");
  const status = document.querySelector("[role=status]");
  const report = document.querySelector("pre");
  const ua = navigator.userAgent;
  const mobile = handheld(navigator);
  const os = mobile ? "mobile" : /Windows NT/.test(ua) ? "Windows" : /Macintosh/.test(ua) ? "macOS" : "other";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" :
    /Chrome\//.test(ua) ? "Chromium" : /Version\/.*Safari\//.test(ua) ? "Safari" : "other";

  button.disabled = false;
  button.onclick = () => {
    button.disabled = true;
    status.textContent = "Checking this browser…";
    report.textContent = "";
    let worker, done = false;
    const timer = setTimeout(() => finish(), 20000);
    function finish(result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      worker?.terminate();
      const codes = ["ok", "desktop", "inventory", "size", "low_memory", "opfs", "quota", "quota_unknown",
        "webgpu", "gpu_limit", "gpu_size", "gpu_test", "gpu_memory", "timeout", "unavailable"];
      const code = codes.includes(result?.code) ? result.code : "worker";
      status.textContent = code === "worker" ? "The check couldn't finish. Try another desktop browser." : result.message;
      report.textContent = JSON.stringify({ os, browser, size: 512, code }, null, 2);
      button.disabled = false;
    }
    try {
      worker = new Worker("/probe.js");
      worker.onerror = worker.onmessageerror = () => finish();
      worker.onmessage = event => finish(event.data);
      worker.postMessage(mobile);
    } catch {
      finish();
    }
  };
}

export function diagnostics() {
  const read = file => readFileSync(new URL("../../public/flux/" + file, import.meta.url), "utf8");
  const total = Object.values(JSON.parse(read("manifest.json")).files).reduce((sum, file) => sum + file.bytes, 0);
  if (!Number.isSafeInteger(total) || total <= 0) throw Error("Invalid model inventory");
  const routes = new Map([
    ["/", page],
    ["/check.js", `const handheld = ${handheld};\n(${checkPage})();`],
    ["/probe.js", `${read("device.js")}
self.onmessage = async event => {
  const result = await self.probeFluxDevice({ handheld: event.data, size: 512, total: ${total}, stored: 0 });
  self.postMessage({ code: result.code, message: result.message });
};`],
  ]);
  return (req, res) => {
    if (req.headers.host !== "127.0.0.1:" + req.socket.localPort || req.method !== "GET" || !routes.has(req.url)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": (req.url === "/" ? "text/html" : "text/javascript") + "; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; worker-src 'self'; frame-ancestors 'none'",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": "no-store",
    }).end(routes.get(req.url));
  };
}

if (isMain(import.meta)) {
  readArgs(null, import.meta);
  const server = createServer(diagnostics());
  server.listen(0, "127.0.0.1", () => console.log("Open http://127.0.0.1:" + server.address().port + "/"));
}
