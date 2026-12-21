// Real-user fix, end to end. Production showed script-stage errors with no thrown value on
// Voice, only from Firefox on iPhone, in visits whose runs all finished. This proof loads Voice
// in WebKit (the engine Firefox on iPhone uses) through the local Worker, lets a cross-origin
// script throw, throws one error of our own, and reads what the page sent from the score records
// the flow writes. Then it puts the finding through the loop ledger in a scratch home: --record,
// then --mark fixed, and reads the ledger status back.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check } from "../contract.mjs";

const SPEC = "tests/qa/foreign-script-errors.spec.mjs";
const PORT = "9347";
const FINDING = {
  v: 1, id: "diag.error_rate.browser:firefox", metric: "error_rate", cohort: { browser: "firefox" },
  current: 1, baseline: null, lower: null, upper: null, n: 4, severity: "low", direction: "new",
  window: { from: "2026-12-18T13:33:00Z", to: "2026-12-18T14:13:00Z" }, repro: { qa_flow: "telemetry", url_path: "/voice" },
};

function scoresSince(root, since) {
  const dir = join(root, "dist/scores");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => f.endsWith(".jsonl"))
    .flatMap(f => readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)))
    .filter(r => r.check === "qa.foreign-script" && Date.parse(r.at) >= since);
}

export const proof = {
  id: "muted-script-errors",
  title: "Muted cross-origin script errors are not reported as Voice failures; the finding goes through the ledger",
  needs: ["slot"],
  mutations: [
    {
      id: "report-muted",
      describe: "The window error listener reports muted script errors again",
      patch: [{ file: "src/ui/metrics.js", find: `      if (event === "error" && mutedScriptError(e)) return;\n`, replace: "" }],
    },
    {
      id: "record-drops",
      describe: "loop:triage --record validates findings but never writes them to the ledger",
      patch: [{ file: "scripts/loop/triage.mjs", find: "    entries.set(f.id, e);", replace: "" }],
    },
  ],
  async run(ctx) {
    const checks = [];
    const since = Date.now();
    ctx.log("Voice in WebKit with a throwing cross-origin script, QA_PORT " + PORT);
    const qa = spawnSync(process.execPath, ["scripts/qa/run.mjs", SPEC, "--reporter=line"], {
      cwd: ctx.root, encoding: "utf8", env: { ...ctx.env, QA_PORT: PORT }, timeout: 20 * 60000,
    });
    const results = join(ctx.root, "dist/qa-" + PORT, "results.json");
    if (existsSync(results)) cpSync(results, join(ctx.outDir, "qa-results.json"));
    rmSync(join(ctx.root, "dist/qa-" + PORT), { recursive: true, force: true });
    rmSync(join(ctx.root, "dist/qa-worker-" + PORT), { recursive: true, force: true });
    const scores = Object.fromEntries(scoresSince(ctx.root, since).map(r => [r.metric, r.value]));
    checks.push(check("WebKit flow exit code", qa.status === 0, 0, qa.status));
    checks.push(check("muted cross-origin errors sent as td_error", scores.muted_errors_reported === 0, 0, scores.muted_errors_reported));
    checks.push(check("td_issue script events (our own error only)", scores.script_issues === 1, 1, scores.script_issues));
    checks.push(check("our own script error still reported", scores.own_errors_reported === 1, 1, scores.own_errors_reported));

    const home = mkdtempSync(join(tmpdir(), "proof-ledger-"));
    try {
      const file = join(home, "findings.json");
      writeFileSync(file, JSON.stringify({ findings: [FINDING] }));
      const env = { ...ctx.env, TOOLDRAWER_LOOP_HOME: home };
      const head = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ctx.root, encoding: "utf8" }).stdout.trim();
      const rec = spawnSync(process.execPath, ["scripts/loop/triage.mjs", "--record", file], { cwd: ctx.root, encoding: "utf8", env });
      const mark = spawnSync(process.execPath, ["scripts/loop/triage.mjs", "--mark", FINDING.id, "fixed", "--commit", head],
        { cwd: ctx.root, encoding: "utf8", env });
      const ledger = join(home, "ledger.jsonl");
      // Dropping the only record leaves an empty ledger. Let the status and commit checks
      // report the missing entry while still rejecting malformed nonempty JSON.
      const lines = existsSync(ledger) ? readFileSync(ledger, "utf8").split("\n") : [];
      const last = lines.filter(l => l.trim()).map(l => JSON.parse(l)).findLast(r => r.id === FINDING.id);
      checks.push(check("loop:triage --record exit code", rec.status === 0, 0, rec.status));
      checks.push(check("loop:triage --mark exit code", mark.status === 0, 0, mark.status));
      checks.push(check("ledger status after --mark fixed", last?.status === "merged", "merged", last?.status ?? "no entry"));
      checks.push(check("ledger fix commit", last?.fix_commit === head, head, last?.fix_commit ?? "none"));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
    return { checks, evidence: { spec: SPEC, qa_port: Number(PORT), scores, finding: FINDING.id } };
  },
};
