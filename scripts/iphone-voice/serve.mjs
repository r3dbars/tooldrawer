// Local-only test behind an authenticated Tailscale Serve proxy on port 19445.
import { createServer } from "node:http";
import { readFileSync, mkdirSync, appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const tail = JSON.parse(execFileSync("tailscale", ["status", "--json"]));
const owner = tail.User[tail.Self.UserID].LoginName;
if (!owner) throw Error("No Tailscale identity");
const base = "https://" + tail.Self.DNSName.slice(0,-1) + ":19445";
const path = "/" + randomUUID() + "/";
const files = new Map([["", "index.html"], ["trial.js","trial.js"]]);
for (const name of ["engine.js","engine-runtime.js","delivery.js","model-files.json","voice-pcm.js","encode-wav.js",
    "kokoro-patch.js","kokoro-compact.js","kokoro-original-guard.js"]) {
  files.set(name, "../../src/tools/" + name);
}
const reports = new Set(["started","cpu","gpu","fallback","unverified","failed","unavailable","played","finished","interrupted"]);
mkdirSync("dist/iphone-voice", {recursive:true});
const server = createServer((req,res) => {
  const reject = () => res.writeHead(404).end();
  if (req.headers["tailscale-user-login"] !== owner || !req.url.startsWith(path)) return reject();
  const name = req.url.slice(path.length);
  if (req.method === "POST" && name === "result" && req.headers.origin === base) {
    let raw = "";
    req.on("data", data => { raw += data; if (raw.length > 512) req.destroy(); });
    req.on("end", () => {
      let r;
      try { r = JSON.parse(raw); } catch { return reject(); }
      if (!reports.has(r?.step) || !/^[a-f0-9]{12}$/.test(r.run) ||
          !Array.isArray(r.values) || r.values.length > 8 || !r.values.every(Number.isFinite)) return reject();
      const record = {time:new Date(), iphone:/iPhone/.test(req.headers["user-agent"]), run:r.run, step:r.step, values:r.values};
      appendFileSync("dist/iphone-voice/results.jsonl", JSON.stringify(record)+"\n", {mode:0o600});
      res.writeHead(204).end();
    });
    return;
  }
  if (req.method !== "GET" || !files.has(name)) return reject();
  const type = !name ? "text/html" : name.endsWith(".json") ? "application/json" : "text/javascript";
  res.writeHead(200, {"Content-Type":type+"; charset=utf-8", "Cache-Control":"no-store", "Referrer-Policy":"no-referrer",
    "Cross-Origin-Opener-Policy":"same-origin", "Cross-Origin-Embedder-Policy":"require-corp", "X-Frame-Options":"DENY"});
  res.end(readFileSync(new URL(files.get(name), import.meta.url)));
});
server.listen(19525,"127.0.0.1",()=>console.log(base+path));
setTimeout(()=>server.close(), 2*60*60*1000);
