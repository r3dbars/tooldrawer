// Preloaded into a CLI process by scripts/qa/telemetry-coverage-cli.mjs (node --import). Answers
// the diagnostics report locally instead of sending it: the request's headers and body go to the
// file named by TD_COVERAGE_CAPTURE, one JSON line each. Every other request is left alone.
import { appendFileSync } from "node:fs";

const out = process.env.TD_COVERAGE_CAPTURE;
const real = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  if (out && String(url) === "https://tooldrawer.app/api/local-events") {
    const headers = Object.fromEntries(new Headers(init.headers ?? {}));
    appendFileSync(out, JSON.stringify({ method: init.method ?? "GET", headers, body: String(init.body ?? "") }) + "\n");
    return new Response(null, { status: 204 });
  }
  return real(url, init);
};
