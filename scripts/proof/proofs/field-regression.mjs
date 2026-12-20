// Proof: a planted field regression goes through the real triage loop end to end.
//
// Every run starts from nothing: synthetic exports in the shape `npm run telemetry:pull` writes
// ({columns, results} plus a meta file), a temporary TOOLDRAWER_LOOP_HOME so the real ledger is
// never touched, and a scratch Git repo whose dated live-* tag is the release that ships the fix.
// The triage runner, the find step (analytics:report), the repro mapper and the ledger all run
// from ctx.root as subprocesses, so a mutation in a scratch worktree is what actually runs.
//
// Stages:
//   1. find, repro, brief, remember: one tool on one browser fails far more often; it is briefed
//      at high severity and no healthy cohort is.
//      A second, moderate rise (voice on Safari) is a medium finding and is not briefed.
//   2. remembered: the same data again writes no second brief. With --min-severity medium the
//      medium rises are briefed; when voice on the web then turns high, it is briefed again as escalated.
//   3. fixed and verified: --mark fixed; a healthy window that started before the live-* release
//      leaves it pending; a healthy window after the release verifies it.
//   4. reopened: a later window after that release regresses again; a new brief says the fix did not hold.
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { spawnSync, execFileSync } from "node:child_process";
import { join } from "node:path";
import { check } from "../contract.mjs";

const DAY = 86400000;
// Fixed anchor so every run sees the same windows and the same release ordering.
const T0 = Date.parse("2026-03-02T00:00:00Z");
const at = days => new Date(T0 + days * DAY).toISOString().replace(/\.\d+Z$/, "Z");
const RELEASE = "0a1b2c3";

// The planted cohort: transcribe on Firefox. A moderate rise on voice on Safari sits below the
// high bar. Everything else stays healthy.
const PLANTED = { tool: "transcribe", browser: "firefox" };
const MODERATE = { tool: "voice", browser: "safari" };
const TOOLS = ["transcribe", "voice"];
const BROWSERS = ["chrome", "firefox", "safari"];
const RUNS = 60, GROUPS = 12;
const COLUMNS = ["uuid", "timestamp", "distinct_id", "event", "release", "surface", "tool", "action", "run", "browser", "problem", "backend", "ms"];

// One window of web runs: RUNS per tool and browser, spread across GROUPS temporary groups, with
// `failed(tool, browser)` of them failing. Failures are spread over the groups so no single group
// carries the rise. Labels, counts and timings only.
function window(tag, fromDay, failed) {
  const results = [];
  let seq = 0;
  for (const tool of TOOLS) for (const browser of BROWSERS) {
    const k = failed(tool, browser);
    for (let i = 0; i < RUNS; i++) {
      seq++;
      const id = `${tag}-${seq}`;
      // Run i belongs to group i % GROUPS, so the first k runs spread their failures over every group.
      const fail = i < k;
      const ts = new Date(T0 + fromDay * DAY + (seq * 6 * DAY) / (TOOLS.length * BROWSERS.length * RUNS)).toISOString();
      results.push([`00000000-0000-4000-8000-${tag.padStart(4, "0")}${String(seq).padStart(8, "0")}`, ts,
        `group-${tag}-${tool}-${browser}-${i % GROUPS}`, "td_run_finished", RELEASE, "web", tool,
        fail ? "failed" : "ready", "run-" + id, browser, fail ? "model_load" : null, "wasm", 1200 + (i % 7) * 50]);
    }
  }
  return { columns: COLUMNS, results };
}

const healthy = () => 1;
const is = (c, tool, browser) => tool === c.tool && browser === c.browser;
const regressed = (tool, browser) => is(PLANTED, tool, browser) ? 30 : is(MODERATE, tool, browser) ? 13 : 1;
const escalating = (tool, browser) => is(PLANTED, tool, browser) || is(MODERATE, tool, browser) ? 30 : 1;

function writeExports(dir, current, baseline) {
  mkdirSync(dir, { recursive: true });
  for (const [ds, data] of [["agent-current", current], ["agent-baseline", baseline]]) {
    writeFileSync(join(dir, ds + ".json"), JSON.stringify(data));
    const times = data.results.map(r => r[1]).sort();
    writeFileSync(join(dir, ds + ".meta.json"), JSON.stringify({ dataset: ds, complete: true, rows: data.results.length,
      window: { from: times[0], to: times.at(-1) }, source: "synthetic" }));
  }
  return dir;
}

function scratchRepo(dir) {
  mkdirSync(dir, { recursive: true });
  const g = (args, date) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_AUTHOR_NAME: "Proof", GIT_AUTHOR_EMAIL: "proof@example.com", GIT_COMMITTER_NAME: "Proof",
      GIT_COMMITTER_EMAIL: "proof@example.com", ...(date && { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }) } }).trim();
  g(["init", "-q", "-b", "dev"]);
  g(["config", "commit.gpgsign", "false"]);
  g(["config", "tag.gpgsign", "false"]);
  g(["commit", "-q", "--allow-empty", "-m", "base"], at(-1));
  g(["commit", "-q", "--allow-empty", "-m", "fix"], at(15));
  const fix = g(["rev-parse", "HEAD"]);
  // An annotated tag's creator date is its tagger date: the release goes out on day 16.
  g(["tag", "-a", "live-proof-1", "-m", "release"], at(16));
  return { dir, fix };
}

export const proof = {
  id: "field-regression",
  title: "Planted field regression goes through triage: briefed once, escalated, fixed, verified, reopened",
  needs: [],
  mutations: [
    { id: "no-reopen", describe: "The triage runner never reopens a fixed finding",
      patch: [{ file: "scripts/loop/triage.mjs",
        find: `const fixFailed = status === "verified_in_field" || shipping(prev ?? {}) && releases.get(f.id)?.live;`,
        replace: "const fixFailed = false;" }] },
    { id: "severity-bound", describe: "The find step's high-severity bound is off by ten, so the regression is not flagged high",
      patch: [{ file: "scripts/analytics/findings.mjs", find: "export const HIGH_BOUND = 0.05;", replace: "export const HIGH_BOUND = 0.5;" }] },
    { id: "screen-sign", describe: "The regression screen skips rises instead of falls",
      patch: [{ file: "scripts/analytics/regressions.mjs", find: "if (r1 <= r0 || k1 < o.minCount) continue;", replace: "if (r1 >= r0 || k1 < o.minCount) continue;" }] },
    { id: "ledger-forgets-briefs", describe: "The ledger forgets briefed findings, so a finding is briefed twice",
      patch: [{ file: "scripts/loop/ledger.mjs", find: "    const m = migrateRecord(r);", replace: '    const m = migrateRecord(r); if (m.entry?.status === "brief_written") return;'  }] },
    { id: "release-ignored", describe: "The runner never finds the release that contains a fix",
      patch: [{ file: "scripts/loop/triage.mjs", find: `["tag", "--contains", commit, "--list", "live-*",`, replace: `["tag", "--contains", commit, "--list", "never-*",` }] },
    { id: "verify-before-release", describe: "The runner verifies a fix on a window that started before the release",
      patch: [{ file: "scripts/loop/triage.mjs", find: "live: Date.parse(rel.at) <= windowFrom", replace: "live: true" }] },
    { id: "high-bound-loose", describe: "The high-severity bound is four times too loose, so a 9-point rise is only medium",
      patch: [{ file: "scripts/analytics/findings.mjs", find: "export const HIGH_BOUND = 0.05;", replace: "export const HIGH_BOUND = 0.2;" }] },
    { id: "brief-every-severity", describe: "The runner briefs findings below --min-severity",
      patch: [{ file: "scripts/loop/triage.mjs", find: "const due = SEV_RANK[f.severity] >= SEV_RANK[minSeverity];", replace: "const due = true;" }] },
    { id: "no-escalation", describe: "A briefed finding that gets worse is never briefed again",
      patch: [{ file: "scripts/loop/triage.mjs", find: "const escalated = status === \"brief_written\" && SEV_RANK[f.severity] > SEV_RANK[prev.severity];", replace: "const escalated = false;" }] },
  ],

  async run(ctx) {
    const work = ctx.outDir;
    const home = join(work, "loop-home");
    const env = { ...ctx.env, TOOLDRAWER_LOOP_HOME: home };
    const ledgerFile = join(home, "ledger.jsonl");
    const checks = [];
    const add = (...a) => { checks.push(check(...a)); return checks.at(-1).pass; };
    const evidence = { work, ledger: ledgerFile, stages: {} };

    const triage = (stage, exportsDir, extra = []) => {
      const out = join(work, stage, "loop");
      const r = spawnSync(process.execPath, ["scripts/loop/triage.mjs", "--json", "--exports", exportsDir, "--out", out,
        "--release-repo", repo.dir, ...extra], { cwd: ctx.root, env, encoding: "utf8", timeout: 10 * 60000, maxBuffer: 64 << 20 });
      let json = null;
      try { json = JSON.parse(r.stdout); } catch {}
      const briefsDir = join(out, "briefs");
      const briefs = existsSync(briefsDir) ? readdirSync(briefsDir).filter(f => f.endsWith(".md")).map(f => f.slice(0, -3)) : [];
      let findings = [];
      try { findings = JSON.parse(readFileSync(join(out, "findings.json"), "utf8")).findings; } catch {}
      evidence.stages[stage] = { exit: r.status, briefs: briefs.length, findings: findings.length,
        steps: (json?.steps || []).map(s => s.step + ":" + s.state) };
      if (r.status !== 0 && r.status !== 1) ctx.log(stage + " stderr: " + String(r.stderr).trim().split("\n").slice(-3).join(" | "));
      return { code: r.status, json, out, briefs, findings, brief: id => readFileSync(join(briefsDir, id + ".md"), "utf8") };
    };
    const ledger = () => {
      const byId = new Map(), all = [];
      if (existsSync(ledgerFile)) for (const l of readFileSync(ledgerFile, "utf8").split("\n").filter(Boolean)) {
        const r = JSON.parse(l); all.push(r); byId.set(r.id, r);
      }
      return { byId, all };
    };
    const matches = P => c => Object.keys(P).every(k => c?.[k] === P[k]) && Object.keys(c).length === Object.keys(P).length;
    const matchesPlanted = matches(PLANTED);
    // A cohort a planted rise can legitimately reach: every label it names is the planted one, or the web surface.
    const relatedTo = P => c => Object.entries(c || {}).every(([k, v]) => P[k] === v || k === "surface" && v === "web");
    const related = c => relatedTo(PLANTED)(c) || relatedTo(MODERATE)(c);
    const label = c => Object.entries(c || {}).filter(([k]) => k !== "surface").map(([k, v]) => k + "=" + v).join(" ") || "all";

    // The repro mapper lists QA flows through Playwright, which needs the built UI. A fresh
    // checkout (and every mutation's scratch worktree) has none, so build it first.
    if (!existsSync(join(ctx.root, "src/worker/html.generated.js"))) {
      const b = spawnSync("npm", ["run", "--silent", "build:ui"], { cwd: ctx.root, env: ctx.env, encoding: "utf8", timeout: 5 * 60000 });
      evidence.built_ui = b.status === 0;
      if (b.status !== 0) throw Error("npm run build:ui failed: " + String(b.stderr).trim().split("\n").slice(-2).join(" | "));
    }

    const repo = scratchRepo(join(work, "release-repo"));
    evidence.release = { tag: "live-proof-1", at: at(16) };

    // ---- Stage 1: plant, find, repro, brief, remember ----
    const ex1 = writeExports(join(work, "exports-1"), window("1", 7, regressed), window("0", 0, healthy));
    const s1 = triage("1-find", ex1);
    add("stage 1: triage exits 1 (new brief)", s1.code === 1, 1, s1.code);
    const steps1 = s1.json?.steps || [];
    add("stage 1: real find and repro steps ran", ["find", "repro"].every(n => steps1.some(s => s.step === n && s.state === "ok")),
      "find:ok, repro:ok", steps1.map(s => s.step + ":" + s.state).join(", "));
    const planted = s1.findings.find(f => matchesPlanted(f.cohort) && f.direction === "regressed");
    evidence.finding = planted ? { id: planted.id, metric: planted.metric, severity: planted.severity, current: planted.current,
      baseline: planted.baseline, lower: planted.lower, n: planted.n } : null;
    add("stage 1: planted cohort is a regressed finding", !!planted, "regressed transcribe x firefox",
      s1.findings.map(f => f.direction + " " + JSON.stringify(f.cohort)).join("; ") || "no findings");
    if (!planted) return { checks, evidence };
    const id = planted.id;
    add("stage 1: planted finding is high severity on failed_rate", planted.severity === "high" && planted.metric === "failed_rate",
      "high failed_rate", planted.severity + " " + planted.metric);
    add("stage 1: planted finding's bound is above 5 points", planted.lower >= 0.05, ">= 0.05", planted.lower);
    add("stage 1: brief written for the planted finding", s1.briefs.includes(id), id, s1.briefs.join(", ") || "none");
    const b1 = s1.briefs.includes(id) ? s1.brief(id) : "";
    add("stage 1: brief names the cohort", b1.includes("| cohort.tool | `transcribe` |") && b1.includes("| cohort.browser | `firefox` |"),
      "cohort.tool transcribe, cohort.browser firefox", b1 ? b1.split("\n").filter(l => l.startsWith("| cohort.")).join(" ") : "no brief");
    add("stage 1: brief carries the repro plan from repro.mjs", /Coverage: \*\*(local|partial|manual|none)\*\*/.test(b1) && !b1.includes("Repro mapping step unavailable"),
      "Coverage: **<status>** from the mapper", (b1.match(/Coverage: \*\*\w+\*\*/) || ["no coverage line"])[0]);
    add("stage 1: brief sets the score compare bar", b1.includes("npm run score -- compare <base> <head>"), "npm run score -- compare", b1.includes("score -- compare") ? "present" : "missing");
    const l1 = ledger().byId.get(id);
    add("stage 1: ledger says brief_written", l1?.status === "brief_written", "brief_written", l1?.status ?? "no entry");
    const healthyRegressed = s1.findings.filter(f => f.direction === "regressed" && !related(f.cohort));
    add("stage 1: no healthy cohort regressed", healthyRegressed.length === 0, 0, healthyRegressed.map(f => JSON.stringify(f.cohort)).join("; ") || 0);
    const byId1 = new Map(s1.findings.map(f => [f.id, f]));
    const strayBriefs = s1.briefs.filter(b => !related(byId1.get(b)?.cohort ?? { unknown: b }));
    add("stage 1: no healthy cohort briefed", strayBriefs.length === 0, 0, strayBriefs.join(", ") || 0);
    // The data are fixed, so the briefs are too: the planted cohort and its two parents (transcribe on
    // the web, Firefox), each with a bound of 9 points or more, and nothing below the high bar.
    const briefed = s1.briefs.map(b => label(byId1.get(b)?.cohort)).sort();
    add("stage 1: briefs exactly the planted cohort and its two parents, all high",
      briefed.join("; ") === "browser=firefox; tool=transcribe; tool=transcribe browser=firefox" && s1.briefs.every(b => byId1.get(b)?.severity === "high"),
      "browser=firefox; tool=transcribe; tool=transcribe browser=firefox", briefed.join("; ") || "none");
    const moderate = s1.findings.find(f => matches(MODERATE)(f.cohort) && f.direction === "regressed");
    add("stage 1: the moderate rise is a medium finding and is not briefed", moderate?.severity === "medium" && !s1.briefs.includes(moderate.id),
      "medium, no brief", moderate ? moderate.severity + (s1.briefs.includes(moderate.id) ? ", briefed" : ", no brief") : "no finding");

    // ---- Stage 2: the same data again is remembered ----
    const s2 = triage("2-remembered", ex1);
    add("stage 2: triage exits 0 on the same data", s2.code === 0, 0, s2.code);
    add("stage 2: no second brief", s2.briefs.length === 0 && (s2.json?.briefs?.length ?? -1) === 0, 0, s2.briefs.length);
    add("stage 2: ledger still brief_written", ledger().byId.get(id)?.status === "brief_written", "brief_written", ledger().byId.get(id)?.status);
    // Asked for medium findings too, the moderate rise and its voice-on-the-web parent are briefed.
    // When voice fails as often as transcribe, the parent turns high and is briefed again as escalated.
    const voiceWeb = s1.findings.find(f => matches({ tool: "voice", surface: "web" })(f.cohort) && f.direction === "regressed");
    const s2b = triage("2b-medium", ex1, ["--min-severity", "medium"]);
    const why = (r, f) => (r.json?.briefs || []).filter(b => b.id === f?.id).map(b => b.why).join(", ") || "none";
    add("stage 2: --min-severity medium briefs the two medium rises", s2b.code === 1 && voiceWeb?.severity === "medium" && why(s2b, moderate) === "new" && why(s2b, voiceWeb) === "new",
      "exit 1, voice on Safari new, voice on the web (medium) new", `${s2b.code}, voice on Safari ${why(s2b, moderate)}, voice on the web (${voiceWeb?.severity ?? "no finding"}) ${why(s2b, voiceWeb)}`);
    const ex2c = writeExports(join(work, "exports-2c"), window("2c", 7, escalating), window("0", 0, healthy));
    const s2c = triage("2c-escalated", ex2c);
    const worse = s2c.findings.find(f => f.id === voiceWeb?.id && f.direction === "regressed");
    add("stage 2: a briefed medium rise that turns high is briefed again as escalated", worse?.severity === "high" && why(s2c, worse) === "escalated",
      "voice on the web: high, escalated", (worse?.severity ?? "no finding") + ", " + why(s2c, worse));
    add("stage 2: the planted finding is not briefed again", !s2b.briefs.includes(id) && !s2c.briefs.includes(id), "no brief", [s2b, s2c].map(r => r.briefs.includes(id) ? "briefed" : "no brief").join(", "));

    // ---- Stage 3: fixed, released, verified in the field ----
    const mark = spawnSync(process.execPath, ["scripts/loop/triage.mjs", "--mark", id, "fixed", "--commit", repo.fix],
      { cwd: ctx.root, env, encoding: "utf8" });
    const l3a = ledger().byId.get(id);
    add("stage 3: --mark fixed records merged", mark.status === 0 && l3a?.status === "merged" && l3a?.fix_commit === repo.fix,
      "exit 0, merged", mark.status + ", " + (l3a?.status ?? "no entry"));
    // A healthy window from day 10 to 16 started before the day-16 release: some of it ran the old code.
    const ex3a = writeExports(join(work, "exports-3a"), window("2", 10, healthy), window("0", 0, healthy));
    const s3a = triage("3a-before-release", ex3a);
    const l3b = ledger().byId.get(id);
    add("stage 3: a window that started before the release does not verify the fix", s3a.code === 0 && l3b?.status === "released" && l3b?.release === "live-proof-1",
      "exit 0, released, release live-proof-1", s3a.code + ", " + (l3b?.status ?? "no entry") + ", release " + (l3b?.release ?? "none"));
    // A healthy window from day 20, after the day-16 release.
    const ex3 = writeExports(join(work, "exports-3"), window("3", 20, healthy), window("0", 0, healthy));
    const s3 = triage("3-verified", ex3);
    const l3 = ledger().byId.get(id);
    add("stage 3: triage exits 0 on a healthy window", s3.code === 0, 0, s3.code);
    add("stage 3: ledger says verified_in_field", l3?.status === "verified_in_field", "verified_in_field", l3?.status ?? "no entry");
    add("stage 3: release found from the live-* tag", l3?.release === "live-proof-1", "live-proof-1", l3?.release ?? "none");
    add("stage 3: no brief on a healthy window", s3.briefs.length === 0, 0, s3.briefs.length);

    // ---- Stage 4: regressed again after the release: reopened ----
    const ex4 = writeExports(join(work, "exports-4"), window("4", 28, regressed), window("3", 20, healthy));
    const s4 = triage("4-reopened", ex4);
    const l4 = ledger().byId.get(id);
    add("stage 4: triage exits 1 (reopened brief)", s4.code === 1, 1, s4.code);
    add("stage 4: ledger shows it reopened and briefed", l4?.status === "brief_written" && !!l4?.reopened, "brief_written with reopened",
      (l4?.status ?? "no entry") + (l4?.reopened ? " reopened" : ""));
    add("stage 4: runner reports the brief as reopened", (s4.json?.briefs || []).some(b => b.id === id && b.why === "reopened"), "reopened",
      (s4.json?.briefs || []).filter(b => b.id === id).map(b => b.why).join(", ") || "none");
    const b4 = s4.briefs.includes(id) ? s4.brief(id) : "";
    add("stage 4: new brief says the fix did not hold", b4.includes("Reopened:") && b4.includes(repo.fix) && b4.includes("live-proof-1") && b4.includes("still regressed"),
      "Reopened: fix shipped in live-proof-1, still regressed", b4 ? (b4.match(/^Reopened:.*$/m)?.[0] ?? "no reopen note").replace(repo.fix, "<fix>") : "no brief");
    // The entry's history: briefed, merged, released, verified in the field, then briefed again.
    const moves = (l4?.history ?? []).map(h => h.status);
    add("stage 4: history shows briefed twice (first, then reopened)", moves.filter(m => m === "brief_written").length === 2,
      2, moves.join(" > ") || "no history");
    const lifecycle = ["brief_written", "merged", "released", "verified_in_field", "brief_written"];
    let step = 0;
    for (const m of moves) if (m === lifecycle[step]) step++;
    add("stage 4: history walks the whole lifecycle in order", step === lifecycle.length, lifecycle.join(" > "), moves.join(" > ") || "no history");

    return { checks, evidence };
  },
};
