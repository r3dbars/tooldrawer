// The panel tells a chat host how a run ended, and nothing else (docs/mcp-tools.md#run-outcomes).
//
// Runs the real Playwright spec tests/qa/run-outcome.spec.mjs from ctx.root on its own QA_PORT: a
// local Worker built from that checkout, the MCP resource loaded into an iframe, and a simulated host
// that records every message the panel posts. After each case the spec attaches what the host
// received, reduced to labels, fixed sentences, method names and counts. This proof reads those
// attachments from the JSON report and checks them itself, against its own copy of the outcome
// contract, so a change to the panel's builder cannot also change what counts as correct.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { check } from "../contract.mjs";

// The contract, restated from docs/mcp-tools.md#run-outcomes.
const KEYS = ["tool", "status", "err_code", "stage", "ms_band", "output_kind", "saved"];
const STATUSES = ["ok", "failed", "cancelled"];
const MS_BANDS = ["under_1s", "1_5s", "5_30s", "30s_2m", "2_10m", "over_10m"];
const OUTPUT_KINDS = ["text", "audio", "image", "video", "file", "none"];
const LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const CASES = ["context", "no-context", "structured-failed", "privacy-signal", "diagnostics-off"];

function sentence(o) {
  const parts = ["time " + o.ms_band];
  if (o.err_code) parts.push("error " + o.err_code);
  if (o.stage) parts.push("stage " + o.stage);
  if (o.output_kind) parts.push("output " + o.output_kind);
  parts.push("saved " + o.saved);
  return `ToolDrawer ${o.tool} run ${o.status === "ok" ? "finished" : o.status} (${parts.join(", ")}). The result stays in the panel unless the person sends it.`;
}

// Why an outcome is not a well-formed, content-free outcome, or null.
function flaw(o, canaries, allowedKeys) {
  const run = o.run;
  if (!o.mark) return "missing _meta mark";
  if (!run || typeof run !== "object") return "no tooldrawer_run";
  const extra = Object.keys(run).filter(k => !KEYS.includes(k));
  if (extra.length) return "extra keys " + extra.join(",");
  const bad = Object.entries(run).filter(([, v]) => typeof v !== "string" || !LABEL.test(v));
  if (bad.length) return "non-label values for " + bad.map(([k]) => k).join(",");
  if (!STATUSES.includes(run.status) || !MS_BANDS.includes(run.ms_band) || !["yes", "no"].includes(run.saved)) return "value outside the fixed lists";
  if (run.output_kind && (run.status !== "ok" || !OUTPUT_KINDS.includes(run.output_kind))) return "output_kind on a non-ok run or unknown kind";
  if ((run.err_code || run.stage) && run.status !== "failed") return "err_code or stage on a run that did not fail";
  if (o.text !== null && o.text !== sentence(run)) return "text is not the fixed sentence for its labels";
  const strayKeys = o.structured_keys.filter(k => !allowedKeys.has(k));
  if (strayKeys.length) return "structuredContent carries " + strayKeys.join(",");
  const own = JSON.stringify([run, o.text]).toLowerCase();
  const hit = canaries.find(w => own.includes(w.toLowerCase()));
  return hit ? "carries a word from the script" : null;
}

async function freePort(preferred) {
  const ports = preferred ? [Number(preferred)] : [9351, 9352, 9353, 9354, 9355, 9356, 9357, 9358, 9359];
  for (const port of ports) {
    const ok = await new Promise(res => { const s = createServer().once("error", () => res(false)).listen(port, "127.0.0.1", () => s.close(() => res(true))); });
    if (ok) return port;
  }
  throw Error("No free QA_PORT in " + ports.join(", "));
}

// Every test in the JSON report with its status and the evidence it attached.
function readCases(report) {
  const out = [];
  const walk = suite => {
    for (const spec of suite.specs || []) for (const t of spec.tests || []) {
      const result = t.results?.at(-1) || {};
      const att = (result.attachments || []).find(a => a.name === "run-outcome-evidence");
      let ev = null;
      if (att?.body) try { ev = JSON.parse(Buffer.from(att.body, "base64").toString("utf8")); } catch {}
      out.push({ title: spec.title, status: result.status || "not run", ev });
    }
    for (const s of suite.suites || []) walk(s);
  };
  for (const s of report.suites || []) walk(s);
  return out;
}

export const proof = {
  id: "panel-outcome",
  title: "A panel run's outcome reaches the simulated host, content-free",
  needs: ["slot"],
  mutations: [
    { id: "outcome-not-sent", describe: "The panel builds the outcome but never posts ui/update-model-context",
      patch: [{ file: "src/ui/app.js", find: "    await app.updateModelContext(params, { timeout: 15000 });\n  } catch {}", replace: "  } catch {}" }] },
    { id: "wrong-status", describe: "A finished run is reported as failed",
      patch: [{ file: "src/ui/run-outcome.js", find: 'ready: "ok", step_complete', replace: 'ready: "failed", step_complete' }] },
    { id: "diagnostics-off-ignored", describe: "Turning off Card diagnostics, GPC or DNT no longer stops the outcome",
      patch: [{ file: "src/ui/metrics.js", find: "    if (outcomesBlocked()) return;\n", replace: "" }] },
    { id: "run-details-leak", describe: "The outcome carries the run's own details (model, backend, timings) beside its labels",
      patch: [{ file: "src/ui/run-outcome.js", find: "const outcome = { tool, status };", replace: "const outcome = { tool, status, ...info };" }] },
  ],
  async run(ctx) {
    const port = await freePort(ctx.env.PROOF_QA_PORT);
    const out = join(ctx.root, "dist", "qa-" + port);
    const results = join(out, "results.json");
    rmSync(out, { recursive: true, force: true });
    let code = 0;
    try {
      // The QA config's JSON reporter writes dist/qa-<QA_PORT>/results.json.
      execFileSync("node", ["scripts/qa/run.mjs", "tests/qa/run-outcome.spec.mjs"], {
        cwd: ctx.root, stdio: ["ignore", "ignore", "pipe"], timeout: 20 * 60000, maxBuffer: 1 << 26,
        env: { ...ctx.env, QA_PORT: String(port) },
      });
    } catch (err) { code = err.status ?? 1; }
    if (!existsSync(results)) throw Error("Playwright wrote no JSON report (exit " + code + ")");
    copyFileSync(results, join(ctx.outDir, "results.json"));
    const cases = readCases(JSON.parse(readFileSync(results, "utf8")));
    // Keep what this run made out of the checkout: the report copy is in ctx.outDir.
    rmSync(out, { recursive: true, force: true });
    rmSync(join(ctx.root, "dist", "qa-worker-" + port), { recursive: true, force: true });

    const checks = [];
    const byCase = Object.fromEntries(cases.filter(c => c.ev).map(c => [c.ev.case, c]));
    const seen = CASES.map(id => id + ":" + (byCase[id]?.status ?? "missing"));
    checks.push(check("Playwright ran every run-outcome case and each passed", code === 0 && CASES.every(id => byCase[id]?.status === "passed"),
      CASES.map(id => id + ":passed").join(" "), "exit " + code + " " + seen.join(" ")));
    const host = id => byCase[id]?.ev?.host || null;
    const canaries = byCase.context?.ev?.canaries || [];

    // A host that takes text and structured context hears how the run ended, then that it was saved.
    const ctxHost = host("context");
    const outcomes = ctxHost?.outcomes || [];
    const first = outcomes[0]?.run;
    checks.push(check("context host: first outcome after the run", !!first && first.tool === "voice" && first.status === "ok" && first.output_kind === "audio" && first.saved === "no" && MS_BANDS.includes(first.ms_band),
      "voice ok audio saved no, a fixed time band", first ? [first.tool, first.status, first.output_kind, "saved " + first.saved, first.ms_band].join(" ") : "no outcome"));
    checks.push(check("context host: text is the fixed sentence for those labels", !!first && outcomes[0].text === sentence(first) && outcomes[0].content_items === 1,
      first ? sentence(first).slice(0, 60) : "a sentence", outcomes[0]?.text ? outcomes[0].text.slice(0, 60) + " (" + outcomes[0].content_items + " item)" : "none"));
    const last = outcomes.at(-1)?.run;
    checks.push(check("context host: a host save turns the outcome to saved yes", ctxHost?.saves >= 1 && last?.saved === "yes" && last?.status === "ok",
      "save 1, last outcome ok saved yes", ctxHost ? "saves " + ctxHost.saves + ", last " + (last ? last.status + " saved " + last.saved : "none") : "no evidence"));
    const shareKeys = new Set(["tooldrawer_run", ...(ctxHost?.shares || []).flatMap(s => s.structured_keys)]);
    checks.push(check("context host: the person's Send stays a separate share", ctxHost?.shares?.length === 1 && outcomes.length >= 2,
      "1 share, 2 or more outcomes", ctxHost ? ctxHost.shares.length + " share, " + outcomes.length + " outcomes" : "no evidence"));

    // Every outcome any host received is well formed and content-free.
    const all = CASES.flatMap(id => (host(id)?.outcomes || []).map(o => ({ id, o })));
    const flaws = all.map(({ id, o }) => ({ id, why: flaw(o, canaries, shareKeys) })).filter(f => f.why);
    checks.push(check("every outcome holds fixed labels only, never the script", all.length > 0 && canaries.length > 0 && flaws.length === 0,
      all.length + " outcomes clean", flaws.length ? flaws.slice(0, 3).map(f => f.id + ": " + f.why).join("; ") : all.length + " clean"));

    const failed = host("structured-failed")?.outcomes?.at(-1);
    checks.push(check("structured-only host: failed run with a fixed code and no text", failed?.run?.tool === "cutout" && failed.run.status === "failed" && LABEL.test(failed.run.err_code || "") && failed.text === null && failed.content_items === 0,
      "cutout failed, err_code label, no content", failed ? [failed.run?.tool, failed.run?.status, failed.run?.err_code, failed.content_items + " content"].join(" ") : "no outcome"));

    const none = host("no-context");
    checks.push(check("host without model context gets nothing after a finished run", !!none && none.run_ended >= 1 && none.context_updates === 0 && !none.methods.includes("ui/update-model-context") && !none.methods.includes("ui/message"),
      "run ended, 0 context updates", none ? "runs ended " + none.run_ended + ", " + none.context_updates + " context updates" : "no evidence"));
    const gpc = host("privacy-signal");
    checks.push(check("Global Privacy Control: no outcome after a finished run", !!gpc && gpc.run_ended >= 1 && gpc.outcomes.length === 0,
      "run ended, 0 outcomes", gpc ? "runs ended " + gpc.run_ended + ", " + gpc.outcomes.length + " outcomes" : "no evidence"));
    const diag = host("diagnostics-off");
    const d = diag?.diagnostics || {};
    checks.push(check("Card diagnostics off: no outcome after a finished run", !!diag && d.off_runs >= 1 && d.off_outcomes === 0,
      "run ended while off, 0 outcomes", diag ? "runs ended " + d.off_runs + ", " + d.off_outcomes + " outcomes while off" : "no evidence"));
    checks.push(check("Card diagnostics on again: the next run's outcome arrives", !!diag && d.on_outcomes >= 1 && diag.outcomes[0]?.run?.status === "ok",
      "1 or more ok outcomes after turning on", diag ? d.on_outcomes + " outcomes, first " + (diag.outcomes[0]?.run?.status ?? "none") : "no evidence"));

    return { checks, evidence: {
      qa_port: port, playwright_exit: code, report: join(ctx.outDir, "results.json"),
      cases: Object.fromEntries(CASES.map(id => [id, { status: byCase[id]?.status ?? "missing", outcomes: host(id)?.outcomes?.length ?? null,
        labels: (host(id)?.outcomes || []).map(o => o.run && [o.run.tool, o.run.status, o.run.output_kind || o.run.err_code || "-", o.run.saved].join(" ")) }])),
    } };
  },
};
