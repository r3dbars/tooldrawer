// Identity checks for a dedicated, already configured Tailscale Serve preview.
// Only the private runner supplies a target. Production callers retain their defaults.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { qaRunHeaders, qaRunUrl } from "./loop/qa-run.mjs";
import { sourceHash } from "./ui-sources.mjs";

export function privateOrigin(url, serve) {
  const u = new URL(url);
  assert(url === u.origin && u.protocol === "https:" && u.hostname.endsWith(".ts.net"), "Expected a private HTTPS Tailscale origin");
  const host = u.hostname + ":" + (u.port || "443");
  const proxy = serve.Web?.[host]?.Handlers?.["/"]?.Proxy;
  assert(/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(proxy) && !serve.AllowFunnel?.[host], "Require private Serve to loopback without Funnel");
  return url;
}

export async function checkout(origin, sha) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
  assert.match(sha, /^[a-f0-9]{40}$/);
  assert(git("rev-parse", "HEAD") === sha && !git("status", "--porcelain"), "Expected clean candidate HEAD");
  const serve = JSON.parse(execFileSync("tailscale", ["serve", "status", "--json"], { encoding: "utf8" }));
  privateOrigin(origin, serve);
  const { APP_BUILD, JS_VERSION } = await import("../src/worker/html.generated.js?t=" + Date.now());
  assert.equal(APP_BUILD, sourceHash(process.cwd()), "Rebuild the candidate UI");
  return { origin, sha, app: APP_BUILD, js: JS_VERSION };
}

export async function verifyBuild(target, run) {
  const get = async path => {
    const response = await fetch(qaRunUrl(target.origin + path, run), {
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15000), headers: qaRunHeaders(run),
    });
    assert(response.ok, "Candidate request failed");
    return response;
  };
  const health = await (await get("/health")).json();
  assert(health.ok && health.release === target.sha && health.app_build === target.app, "Wrong candidate build");
  const status = await (await get("/api/status")).json();
  assert(status.release === target.sha && status.app_build === target.app, "Mixed status build");
  assert.deepEqual(status.metrics, { app: "off", mcp: "off", posthog: "off" }, "Disable preview metrics");
  const bytes = await (await get("/tools.js?v=" + target.js)).arrayBuffer();
  assert.equal(createHash("sha256").update(new Uint8Array(bytes)).digest("hex").slice(0, 12), target.js, "Wrong candidate script");
  return health.release;
}

export class CandidateMismatch extends Error {}

export function bindPhone(s, target, run) {
  if (!target) return s;
  const caps = s.capabilities;
  assert(caps["safari:useSimulator"] === false && caps["safari:deviceType"] === "iPhone" &&
    String(caps.platformName).toLowerCase() === "ios", "Expected a physical iPhone");
  const navigate = s.navigate;
  s.target = target;
  s.navigate = async url => {
    const u = new URL(url);
    assert(u.origin === target.origin && u.searchParams.get("td_probe") === "audit" &&
      u.searchParams.get("td_qa_run") === run, "Wrong navigation target or audit run");
    await navigate(url);
    if (await s.js("return location.href") !== url) throw new CandidateMismatch("Unexpected Safari redirect");
  };
  s.verifyPage = async tool => {
    const ok = await s.jsAsync(`const [origin, tool, run, sha, app, js] = arguments;
      const valid = () => location.origin === origin && location.pathname === "/" + tool &&
        sessionStorage.getItem("td-probe") === "audit" && sessionStorage.getItem("td-qa-run") === run &&
        document.querySelector('script[type=module][src="/tools.js?v=' + js + '"]')?.src === origin + "/tools.js?v=" + js &&
        !performance.getEntriesByType("resource").some(e => {
          const u = new URL(e.name);
          // Pinned runtime modules and model files have independent delivery hosts.
          if (["cdn.jsdelivr.net", "fastly.jsdelivr.net", "models.tooldrawer.app"].includes(u.hostname)) return false;
          return /^https?:$/.test(u.protocol) && u.origin !== origin &&
            (u.hostname === "tooldrawer.app" || e.initiatorType === "script" || /\\.m?js$/.test(u.pathname));
        });
      fetch("/health?td_probe=audit&td_qa_run=" + run, {cache:"no-store",redirect:"error"})
        .then(r => r.ok && r.json()).then(h => done(h.release === sha && h.app_build === app && valid())).catch(() => done(false));`,
    [target.origin, tool, run, target.sha, target.app, target.js]);
    if (!ok) throw new CandidateMismatch("Mixed origin, build or audit state in Safari");
  };
  return s;
}
