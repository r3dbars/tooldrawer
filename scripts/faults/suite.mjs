// The fault suite: inject each fault through the real code, pull the telemetry it produced in the
// shapes telemetry:pull writes, run the readers and the agent report, and check that the report
// names the fault, its cohort and its stage, and blames nothing else. See docs/telemetry.md
// (Fault suite). Run it with `npm run faults`; tests/fault-diagnosis.test.mjs runs it too.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALL_TEMPLATES, BASELINE, FAULTS, template } from "./catalog.mjs";
import { captureTemplates } from "./capture.mjs";
import { pullAll, agentExport } from "./shapes.mjs";
import { diagnosticsSummary, EVENTS as DIAG_EVENTS } from "../analytics/diagnostics-summary.mjs";
import { sentryFindings } from "../analytics/sentry-issues.mjs";
import { mcpEdgeFindings } from "../analytics/mcp-edge.mjs";
import { readPulled } from "../analytics/edge-findings.mjs";
import { report } from "../agent-report.mjs";
import { FAULTS as SIGNATURE_FAULTS } from "../analytics/fault-signatures.mjs";

// The row export is only the report's window and run readers; causes come from the diagnostics
// aggregate and the edge datasets, which keep full counts. Thin it to keep the suite quick.
const EXPORT_THIN = 10;

// Which property of a delivered event carries a cohort key.
const PROP = { model: ["model_id"], client: ["client", "agent"] };
const OS = { darwin: "mac", win32: "windows", linux: "linux" };
// Does every injected visit carry this cohort value? A named value that some injected visit
// lacks would be a wrong cohort.
function carried(capture, key, value) {
  for (const e of capture.posthog) {
    const p = e.properties ?? {};
    // Versions arrive as numbers; the aggregate reads them as labels.
    if ((PROP[key] ?? [key]).some(k => p[k] != null && String(p[k]) === value)) return true;
    if (key === "platform" && e.event === "tooldrawer_local_run" && OS[p.os] === value) return true;
  }
  for (const s of capture.sentry) if (s.tags?.[key] === value || (key === "release" && s.release === value)) return true;
  for (const pt of capture.ae) {
    if (key === "client" && pt.blobs[4] === value) return true;
    // The method as the edge reader names it in a metric (mcp.<method>.*).
    if (key === "method" && String(pt.blobs[0]).replace(/[^a-z0-9_.:-]/g, "_") === value) return true;
    if (key === "tool" && pt.blobs[2] === value) return true;
    if (key === "surface" && value === "mcp" && pt.indexes[0] !== "server") return true;
  }
  return false;
}

// The failure signals a fault's visits emitted, as fixed labels.
function emitted(captures, ids) {
  const out = new Set();
  for (const id of ids) {
    const c = captures.get(id);
    for (const e of c.posthog) {
      const p = e.properties ?? {};
      if (!DIAG_EVENTS.includes(e.event) && e.event !== "td_server_error") continue;
      const bits = [p.err_code && "err_code=" + p.err_code, p.fallback_reason && "fallback_reason=" + p.fallback_reason,
        p.cpu_reason && /no_webgpu|no_adapter/.test(p.cpu_reason) && "cpu_reason=" + p.cpu_reason,
        // A compact file that could not be used (used, cached and off are not failures).
        p.compact && !["used", "cached", "off"].includes(p.compact) && "compact=" + p.compact,
        e.event === "tooldrawer_local_run" && p.ok === false && "ok=false",
        e.event === "td_delivery_failures" && Object.keys(p).filter(k => /^(sentry|posthog)_/.test(k)).join(",")].filter(Boolean);
      const failing = bits.length || ["failed", "handshake_failed", "handshake_timeout", "reload"].includes(p.action);
      if (failing && e.event !== "td_run_started") out.add(["posthog", e.event, p.action, ...bits].filter(Boolean).join(" "));
    }
    for (const s of c.sentry) out.add("sentry " + s.level + " [" + s.fingerprint.join(", ") + "]");
    for (const pt of c.ae) if (!["ok", "matches", "panel_offered", "search"].includes(pt.blobs[3]))
      out.add("analytics_engine " + pt.indexes[0] + " " + pt.blobs[0] + " " + pt.blobs[1] + " " + pt.blobs[3]);
  }
  return [...out].sort();
}

function judge(fault, causes, captures) {
  const named = causes.find(c => c.fault === fault.fault) ?? null;
  const false_causes = causes.filter(c => c.fault !== fault.fault).map(c => c.fault);
  const injected = fault.inject.map(([id]) => captures.get(id));
  const checks = {
    named: !!named,
    stage: named?.stage === fault.stage,
    cohort: !!named && Object.entries(fault.cohort).every(([k, v]) => named.cohort[k] === v),
    cohort_true: !!named && Object.entries(named.cohort).every(([k, v]) => injected.every(c => carried(c, k, v))),
    no_false_cause: false_causes.length === 0,
  };
  return { named, false_causes, checks, traced: Object.values(checks).every(Boolean) };
}

// Run the suite. `only`: fault labels to run. Returns the matrix.
export async function runSuite({ only, dir: outDir } = {}) {
  const faults = only?.length ? FAULTS.filter(f => only.includes(f.fault)) : FAULTS;
  if (only?.length && faults.length !== only.length) throw Error("Unknown fault in --only: " + only.filter(o => !FAULTS.some(f => f.fault === o)).join(", "));
  const needed = new Set([...BASELINE.map(([id]) => id), ...faults.flatMap(f => f.inject.map(([id]) => id))]);
  for (const id of [...needed]) if (template(id).via) needed.add(template(id).via);
  // Outage templates last: they leave the Worker's failure counts behind.
  const templates = ALL_TEMPLATES.filter(t => needed.has(t.id)).sort((a, b) => (a.kind === "delivery") - (b.kind === "delivery"));
  const started = Date.now();
  const captures = await captureTemplates(templates);
  const dir = outDir ?? mkdtempSync(join(tmpdir(), "td-fault-pulls-"));
  const agentBaseline = agentExport(BASELINE, captures, { previous: true, thin: EXPORT_THIN });

  const diagnose = async (name, current) => {
    const pulled = await pullAll({ current, baseline: BASELINE, captures, dir: join(dir, name) });
    const diagnostics = diagnosticsSummary(pulled.read("diagnostics-current"), pulled.read("diagnostics-baseline"));
    const edge = [...sentryFindings(readPulled(pulled.files["sentry-issues"])).findings,
      ...mcpEdgeFindings(readPulled(pulled.files["cf-mcp"])).findings];
    const r = report(agentExport(current, captures, { thin: EXPORT_THIN }), agentBaseline, { diagnostics, edge });
    return { causes: r.causes, pulled, findings: r.findings.length };
  };
  try {
    // Control: the same mix in both windows must name nothing.
    const control = await diagnose("control", BASELINE);
    const rows = [];
    for (const f of faults) {
      const { causes, pulled } = await diagnose(f.fault, [...BASELINE, ...f.inject]);
      const verdict = judge(f, causes, captures);
      rows.push({
        fault: f.fault, injection: { method: f.method, path: f.path, visits: f.inject.reduce((n, [, w]) => n + w, 0) },
        emitted: emitted(captures, f.inject.map(([id]) => id)),
        expected: { stage: f.stage, cohort: f.cohort },
        named: verdict.named && { stage: verdict.named.stage, cohort: verdict.named.cohort, sources: verdict.named.sources,
          ...(verdict.named.current && { current: verdict.named.current, baseline: verdict.named.baseline, lower: verdict.named.lower }),
          evidence: verdict.named.evidence.map(e => e.source + ":" + e.metric), ...(verdict.named.err_code && { err_code: verdict.named.err_code }) },
        false_causes: verdict.false_causes, checks: verdict.checks, traced: verdict.traced,
        pulled: Object.fromEntries(Object.entries(pulled.meta).map(([k, m]) => [k, { rows: m.rows, complete: m.complete }])),
      });
    }
    const traced = rows.filter(r => r.traced).length;
    return {
      v: 1, generated_at: new Date().toISOString(), elapsed_ms: Date.now() - started,
      signatures: SIGNATURE_FAULTS.length, faults: rows.length, traced, traced_rate: rows.length ? traced / rows.length : 0,
      real_path: rows.filter(r => r.injection.method === "real").length,
      control: { causes: control.causes.map(c => c.fault) },
      matrix: rows,
    };
  } finally {
    if (!outDir) rmSync(dir, { recursive: true, force: true });
  }
}
