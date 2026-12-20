// Local Wrangler entry for audit traffic only (npm run loop:audit-traffic). Never deployed:
// wrangler.toml's main stays src/worker/index.js. It wraps the real Worker and changes two things:
//
// 1. Telemetry goes to a local sink. Every request the Worker would send to PostHog is posted to
//    AUDIT_SINK (a loopback URL the generator listens on) instead, and Sentry deliveries are
//    dropped. Without a loopback AUDIT_SINK the entry refuses every request, so a misconfigured
//    run can never reach a real analytics project.
// 2. An optional planted fault. AUDIT_FAULT names one, such as "mcp-error:redact" or
//    "mcp-error:redact:0.5" (that share of calls fails). It applies to audit-marked requests only,
//    through the DEV_FAULT hook (src/worker/dev-fault.js), so the Worker's own telemetry records
//    the failure exactly as it would record a real one.
import worker from "../../src/worker/index.js";
import { DEV_FAULT } from "../../src/worker/dev-fault.js";
import { tagReply } from "../../src/worker/observability.js";

const LOOPBACK = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{2,5}\/[\w/.-]*$/;
const POSTHOG_HOST = /(?:^|\.)posthog\.com$/;
const SENTRY_HOST = /(?:^|\.)sentry\.io$/;
const realFetch = globalThis.fetch;
let sink = null;
let dropped = 0;

globalThis.fetch = async function auditFetch(input, init) {
  const url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
  if (POSTHOG_HOST.test(url.hostname)) {
    if (!sink) throw Error("audit sink missing");
    const body = init?.body ?? (typeof input === "object" && input.body ? await input.text() : "");
    await realFetch(sink, { method: "POST", body, headers: { "Content-Type": "application/json", "X-Audit-Sink": "posthog" } });
    return new Response("{}", { status: 200 });
  }
  if (SENTRY_HOST.test(url.hostname)) {
    dropped++;
    return new Response("{}", { status: 200 });
  }
  return realFetch(input, init);
};

// "mcp-error:<mcp tool name>[:<share 0-1>]" → a function the Worker calls before handling each
// JSON-RPC message. It returns a JSON-RPC internal error for the named tool, or undefined.
export function parseFault(spec) {
  if (!spec) return null;
  const m = /^mcp-error:([a-z][a-z0-9_]{1,40})(?::(0(?:\.\d+)?|1(?:\.0+)?))?$/.exec(spec);
  if (!m) throw Error("Unknown AUDIT_FAULT");
  const tool = m[1], share = m[2] === undefined ? 1 : Number(m[2]);
  let n = 0;
  // Deterministic share: every k-th call fails, so two runs with one seed fail the same calls.
  const every = share > 0 ? 1 / share : Infinity;
  return (message) => {
    if (message?.method !== "tools/call" || message.params?.name !== tool) return undefined;
    n++;
    if (!(share > 0) || Math.floor(n / every) === Math.floor((n - 1) / every)) return undefined;
    const body = JSON.stringify({ jsonrpc: "2.0", id: message.id ?? null, error: { code: -32603, message: "Internal error" } });
    return tagReply(new Response(body, { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }), null, -32603);
  };
}

const isAudit = (request) => {
  if (request.headers.get("X-ToolDrawer-Probe") === "audit") return true;
  const url = new URL(request.url);
  return url.searchParams.get("td_probe") === "audit";
};

let faultSpec, fault;

export default {
  async fetch(request, env, ctx) {
    if (!LOOPBACK.test(env.AUDIT_SINK || "")) return new Response("audit worker needs a loopback AUDIT_SINK", { status: 500 });
    sink = env.AUDIT_SINK;
    if (new URL(request.url).pathname === "/__audit_worker") {
      return Response.json({ ok: true, fault: env.AUDIT_FAULT || null, sentry_dropped: dropped });
    }
    if (env.AUDIT_FAULT !== faultSpec) { faultSpec = env.AUDIT_FAULT; fault = parseFault(faultSpec); }
    if (fault && isAudit(request)) env = Object.assign(Object.create(env), { [DEV_FAULT]: fault });
    return worker.fetch(request, env, ctx);
  },
};
