// Preloaded into a CLI process by scripts/qa/telemetry-coverage-cli.mjs (node --import). Answers
// the diagnostics report locally instead of sending it: the request's headers and body go to the
// file named by TD_COVERAGE_CAPTURE, one JSON line each.
import { appendFileSync } from "node:fs";

const out = process.env.TD_COVERAGE_CAPTURE;
const real = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  if (out && String(url) === "https://tooldrawer.app/api/local-events") {
    const headers = Object.fromEntries(new Headers(init.headers ?? {}));
    appendFileSync(out, JSON.stringify({ method: init.method ?? "GET", headers, body: String(init.body ?? "") }) + "\n");
    return new Response(null, { status: 204 });
  }
  // --offline also suppresses diagnostics. Keep real reports and loopback video requests,
  // but never download a model if a cache entry disappears after the parent's check.
  if (out && process.env.QA_MODEL_CACHE === "1") {
    const { hostname } = new URL(url instanceof Request ? url.url : url);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname)) throw Error("CLI coverage requires cached models");
    return real(url, { ...init, redirect: "error" });
  }
  return real(url, init);
};
