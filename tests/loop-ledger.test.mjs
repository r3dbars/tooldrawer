import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, mkdirSync, existsSync, readdirSync, utimesSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loopTemp } from "./loop-temp.mjs";
import {
  STATUSES, TRANSITIONS, canMove, waitingOn, readLedger, migrate, updateLedger, transition, applyTransition, newEntry,
  recordFixRun, syncLedger, listEntries, formatList, formatShow, trackTarget, acquireLock, main, validateEntry,
  scanLedger, migrateRecord, unreadableLines, recordScoreTarget,
} from "../scripts/loop/ledger.mjs";
import { score } from "../scripts/loop/contracts.mjs";

const NOW = new Date("2026-12-18T12:00:00Z");
const MERGE = "1111111111111111111111111111111111111111";
const PARENT = "2222222222222222222222222222222222222222";
const RELEASED = "3333333333333333333333333333333333333333";
const LATER = "4444444444444444444444444444444444444444";
const ledgerModule = fileURLToPath(new URL("../scripts/loop/ledger.mjs", import.meta.url));

const home = () => { const dir = loopTemp("ledger-"); return { dir, ledger: join(dir, "ledger.jsonl") }; };
const seed = (ledger, ...entries) => updateLedger(ledger, m => { for (const e of entries) m.set(e.id, e); });
const finding = (id = "voice-run-failed-phone", over = {}) => ({ ...newEntry({ id, now: new Date("2026-12-10T00:00:00Z"), by: "triage", ref: "window:a/b" }),
  metric: "run_failed_rate", cohort: { tool: "voice" }, severity: "high", ...over });

test("statuses: every status has its moves, and the lifecycle is reachable end to end", () => {
  assert.deepEqual(Object.keys(TRANSITIONS).sort(), [...STATUSES].sort());
  for (const [from, list] of Object.entries(TRANSITIONS)) for (const to of list) assert.ok(STATUSES.includes(to), from + " -> " + to);
  const path = ["open", "brief_written", "fix_pr_open", "merged", "released", "verified_in_field"];
  for (let i = 1; i < path.length; i++) assert.ok(canMove(path[i - 1], path[i]), path[i - 1] + " -> " + path[i]);
  assert.ok(canMove("released", "verified"));
  assert.ok(canMove("fix_pr_open", "brief_written"), "a closed pull request goes back to the brief");
  assert.ok(canMove("fix_pr_open", "reverted") && canMove("reverted", "fix_pr_open"));
});

test("transitions append time-stamped evidence and refuse illegal moves", () => {
  const { ledger } = home();
  seed(ledger, finding());
  const e1 = transition(ledger, "voice-run-failed-phone", "brief_written", "brief:voice-run-failed-phone", { now: NOW, by: "triage" });
  assert.equal(e1.status, "brief_written");
  assert.deepEqual(e1.history.at(-1), { status: "brief_written", at: NOW.toISOString(), ref: "brief:voice-run-failed-phone", by: "triage" });
  // Skipping review and merge straight to a release is refused, and so is a move without evidence.
  assert.throws(() => transition(ledger, "voice-run-failed-phone", "released", "live-20261218-abc1234"), /cannot move from brief_written to released/);
  assert.throws(() => transition(ledger, "voice-run-failed-phone", "fix_pr_open", ""), /needs evidence/);
  assert.throws(() => transition(ledger, "voice-run-failed-phone", "fix_pr_open", "pr#1 has spaces"), /needs evidence/);
  assert.throws(() => transition(ledger, "voice-run-failed-phone", "done", "x"), /Unknown status/);
  assert.throws(() => transition(ledger, "nope", "open", "x"), /No ledger entry/);
  // Field findings end verified_in_field; score targets end verified.
  const t = { ...newEntry({ id: "t1", kind: "target", now: NOW }), status: "released" };
  assert.throws(() => applyTransition(t, "verified_in_field", "window:a/b"), /Only a field finding/);
  assert.throws(() => applyTransition({ ...finding(), status: "released" }, "verified", "scores:abc1234"), /Only a score target/);
  // Notes are fixed text only.
  assert.throws(() => transition(ledger, "voice-run-failed-phone", "wont_fix", "manual", { note: "user said <script>" }), /fixed text/);
  // The refused moves wrote nothing.
  assert.equal(readLedger(ledger).get("voice-run-failed-phone").history.length, 2);
  // A compare-and-set guard skips the move when the entry already moved on.
  assert.equal(transition(ledger, "voice-run-failed-phone", "wont_fix", "manual", { from: "open" }), null);
  assert.equal(readLedger(ledger).get("voice-run-failed-phone").status, "brief_written");
});

test("migration: old statuses keep working and fixed_pending_release becomes merged", () => {
  const { ledger } = home();
  const old = (id, status, extra = {}) => JSON.stringify({ v: 1, id, status, metric: "run_failed_rate", cohort: { tool: "voice" },
    severity: "high", first_seen: "2026-12-01T00:00:00.000Z", last_seen: "2026-12-05T00:00:00.000Z", ...extra });
  writeFileSync(ledger, [
    old("a-open", "open"),
    old("b-brief", "brief_written", { brief: "dist/loop/briefs/b-brief.md" }),
    old("c-fixed", "fixed_pending_release", { fix_commit: "abc1234", marked: "2026-12-06T00:00:00.000Z" }),
    old("c-fixed", "fixed_pending_release", { fix_commit: "abc1234", marked: "2026-12-06T00:00:00.000Z", release: "live-20261207-abc1234", release_at: "2026-12-07T00:00:00.000Z",
      fix_run: { at: "2026-12-06T00:00:00.000Z", verdict: "keep", pr: 4 } }),
    old("d-verified", "verified_in_field", { verified: "2026-12-12T00:00:00.000Z" }),
    old("e-wont", "wont_fix"),
    "not json",
    old("Bad Id", "open"),
    old("f-unknown", "pondering"),
    JSON.stringify({ v: 9, id: "g-future", status: "open" }),
  ].join("\n") + "\n");
  const m = readLedger(ledger);
  assert.deepEqual([...m.keys()].sort(), ["a-open", "b-brief", "c-fixed", "d-verified", "e-wont"]);
  const c = m.get("c-fixed");
  assert.equal(c.status, "merged", "the last line for an id wins and fixed_pending_release maps to merged");
  assert.equal(c.kind, "finding");
  assert.equal(c.merge_commit, "abc1234");
  assert.equal(c.release, "live-20261207-abc1234");
  assert.deepEqual(c.history, [{ status: "merged", at: "2026-12-06T00:00:00.000Z", ref: "legacy:fixed_pending_release", by: "migrate" }]);
  assert.equal(c.fix_runs.length, 1);
  assert.equal(waitingOn(c), "release");
  assert.equal(m.get("d-verified").history[0].at, "2026-12-12T00:00:00.000Z");
  assert.equal(migrate({ v: 1, id: "x", status: "open" }).kind, "finding");

  // Lines no migration can read are reported with a reason, never dropped.
  assert.deepEqual(scanLedger(ledger).unreadable.map(u => [u.line, u.id, u.reason]), [
    [7, null, "not JSON"], [8, null, "id is not a label"], [9, "f-unknown", "unknown status pondering"],
    [10, "g-future", "written by a newer ledger (v9)"]]);

  // The next write rewrites the file in today's shape: one line per entry, lifecycle order, then the
  // unreadable lines exactly as they were.
  transition(ledger, "b-brief", "fix_pr_open", "pr#9", { now: NOW, patch: { pr: 9 } });
  const raw = readFileSync(ledger, "utf8").trim().split("\n");
  assert.deepEqual(raw.slice(5), ["not json", old("Bad Id", "open"), old("f-unknown", "pondering"), JSON.stringify({ v: 9, id: "g-future", status: "open" })]);
  const lines = raw.slice(0, 5).map(l => JSON.parse(l));
  assert.deepEqual(lines.map(l => l.id), ["a-open", "b-brief", "c-fixed", "d-verified", "e-wont"]);
  assert.deepEqual(lines.map(l => l.status), ["open", "fix_pr_open", "merged", "verified_in_field", "wont_fix"]);
  lines.forEach(validateEntry);
  // A second write keeps them too.
  transition(ledger, "a-open", "wont_fix", "manual", { now: NOW });
  assert.equal(scanLedger(ledger).unreadable.length, 4);
  assert.ok(!readdirSync(join(ledger, "..")).some(f => f.includes(".tmp-") || f.endsWith(".lock")), "no temp file or lock left behind");
});

// The exact lines loop:auto wrote before the integrator changed target to an object: no kind, a bare
// catalog id in target, a single fix_run, and the id repeated on every append.
const OLD_TARGET = [
  { v: 1, id: "target.discovery-holdout-top1", status: "brief_written", metric: "holdout_top1_rate", cohort: {}, severity: "medium",
    first_seen: "2026-12-18T21:46:32.181Z", last_seen: "2026-12-18T21:46:32.181Z", source: "score", target: "discovery-holdout-top1",
    brief: "dist/loop/briefs/target.discovery-holdout-top1.md" },
  { v: 1, id: "target.discovery-holdout-top1", status: "brief_written", metric: "holdout_top1_rate", cohort: {}, severity: "medium",
    first_seen: "2026-12-18T21:46:32.181Z", last_seen: "2026-12-18T22:03:55.129Z", brief: "dist/loop/briefs/target.discovery-holdout-top1.md",
    fix_run: { at: "2026-12-18T21:46:32.750Z", run: "target-discovery-holdout-top1-20261218t214632z", verdict: "revert", step: "repro",
      base: "558d924c5d24eb9cfcca664e8058b96a2ceb8f35", head: "6898d44d0af249ae075e769d12aeb0c4b35b8982", branch: "loop/fix-target-discovery-holdout-top1" },
    source: "score", target: "discovery-holdout-top1" },
].map(r => JSON.stringify(r));

test("migration: a bare-string target, a single fix_run and no kind survive every write", async () => {
  const { ledger } = home();
  const first = JSON.stringify({ id: "voice-run-failed-phone", status: "fixed_pending_release", metric: "run_failed_rate", cohort: { tool: "voice" },
    severity: "high", first_seen: "2026-12-01T00:00:00.000Z", fix_commit: "abc1234", pr: "#12" });
  writeFileSync(ledger, [first, ...OLD_TARGET, "{\"v\":1,\"id\":\"half-a-line", "\u0000garbage\u0007"].join("\n") + "\n");
  const t = readLedger(ledger).get("target.discovery-holdout-top1");
  assert.equal(t.kind, "target");
  assert.equal(t.target_id, "discovery-holdout-top1");
  assert.equal(t.target, undefined, "a bare id is not a target object; sync reads check and metric from the catalog");
  assert.equal(t.status, "brief_written");
  assert.equal(t.fix_runs.length, 1);
  assert.equal(t.fix_runs[0].verdict, "revert");
  assert.equal(t.last_seen, "2026-12-18T22:03:55.129Z", "the last line wins");
  assert.deepEqual(migrateRecord(JSON.parse(OLD_TARGET[0])).entry.history.map(h => h.by), ["migrate"]);
  const f = readLedger(ledger).get("voice-run-failed-phone");
  assert.equal(f.status, "merged", "an entry with no v is the first ledger's shape");
  assert.equal(f.pr, 12);
  assert.equal(f.merge_commit, "abc1234");

  // The write that once deleted the bare-string target: a manual set on another entry.
  assert.equal(await main(["set", "voice-run-failed-phone", "wont_fix", "--ref", "manual"], { env: { TOOLDRAWER_LOOP_HOME: join(ledger, "..") },
    log: () => {}, error: () => {}, now: NOW }), 0);
  const after = scanLedger(ledger);
  assert.deepEqual([...after.entries.keys()].sort(), ["target.discovery-holdout-top1", "voice-run-failed-phone"]);
  assert.deepEqual(after.unreadable.map(u => u.reason), ["not JSON", "not JSON"]);
  assert.ok(readFileSync(ledger, "utf8").includes("\u0000garbage\u0007"), "the garbage line is kept byte for byte");

  // loop:auto refreshes the migrated target into today's object shape, keeping its fix run.
  const e = recordScoreTarget({ ledger, id: "target.discovery-holdout-top1", target_id: "discovery-holdout-top1",
    target: { check: "discovery", metric: "holdout_top1_rate", better: "higher" }, now: NOW });
  assert.deepEqual(e.target, { check: "discovery", metric: "holdout_top1_rate", better: "higher" });
  assert.equal(readLedger(ledger).get("target.discovery-holdout-top1").fix_runs.length, 1);
  assert.equal(scanLedger(ledger).unreadable.length, 2);
});

test("list shows unreadable lines with the reason; show and set name them instead of losing them", async () => {
  const { dir, ledger } = home();
  seed(ledger, finding());
  writeFileSync(ledger, readFileSync(ledger, "utf8") + JSON.stringify({ v: 1, id: "kept-oddity", status: "pondering" }) + "\nnot json\n");
  const out = [], err = [];
  const run = argv => main(argv, { env: { TOOLDRAWER_LOOP_HOME: dir }, log: s => out.push(s), error: s => err.push(s), now: NOW });
  assert.equal(await run(["list"]), 0);
  assert.match(out.at(-1), /unreadable\s+kept-oddity .*line 2: unknown status pondering/);
  assert.match(out.at(-1), /unreadable\s+line 3 .*line 3: not JSON/);
  assert.doesNotMatch(out.at(-1), /not json/, "the line itself is never printed");
  assert.equal(await run(["list", "--status", "open", "--json"]), 0);
  assert.deepEqual(JSON.parse(out.at(-1)).unreadable, [{ line: 2, id: "kept-oddity", reason: "unknown status pondering" }, { line: 3, reason: "not JSON" }]);
  assert.deepEqual(unreadableLines(ledger).map(u => u.line), [2, 3]);
  assert.equal(await run(["show", "kept-oddity"]), 2);
  assert.match(err.at(-1), /kept-oddity is kept on line 2 but cannot be read \(unknown status pondering\)/);
  assert.equal(await run(["set", "kept-oddity", "wont_fix", "--ref", "manual"]), 2);
  assert.match(err.at(-1), /cannot be read/);
  assert.equal(unreadableLines(ledger).length, 2, "a refused set changes nothing");
});

// The ledger is only read: listing never writes it, takes its lock or leaves a temp file.
test("list and show never write the ledger", async () => {
  const { dir, ledger } = home();
  writeFileSync(ledger, OLD_TARGET.join("\n") + "\nnot json\n");
  const before = readFileSync(ledger, "utf8"), files = readdirSync(dir);
  for (const argv of [["list"], ["list", "--json"], ["show", "target.discovery-holdout-top1"]])
    assert.equal(await main(argv, { env: { TOOLDRAWER_LOOP_HOME: dir }, log: () => {}, error: () => {}, now: NOW }), 0);
  assert.equal(readFileSync(ledger, "utf8"), before);
  assert.deepEqual(readdirSync(dir), files);
});

test("parallel writers in separate processes never lose an update", async () => {
  const { dir, ledger } = home();
  seed(ledger, finding("shared"));
  const script = join(dir, "writer.mjs");
  writeFileSync(script, `import { updateLedger, transition } from ${JSON.stringify(ledgerModule)};
const [ledger, who, n] = process.argv.slice(2);
for (let i = 0; i < Number(n); i++) {
  updateLedger(ledger, m => {
    const e = m.get("shared");
    m.set("shared", { ...e, touches: [...(e.touches ?? []), who + ":" + i] });
    m.set(who + "-" + i, { v: 1, id: who + "-" + i, kind: "finding", status: "open", history: [{ status: "open", at: new Date().toISOString(), ref: "w" }] });
  });
}
transition(ledger, who + "-0", "brief_written", "brief:" + who);
`);
  const writers = 8, each = 15;
  const codes = await Promise.all(Array.from({ length: writers }, (_, w) => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [script, ledger, "w" + w, String(each)], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", d => { err += d; });
    p.on("error", reject);
    p.on("exit", code => resolve({ code, err }));
  })));
  for (const c of codes) assert.equal(c.code, 0, c.err);
  const m = readLedger(ledger);
  assert.equal(m.get("shared").touches.length, writers * each, "every read-modify-write landed");
  assert.equal(m.size, 1 + writers * each);
  for (let w = 0; w < writers; w++) assert.equal(m.get(`w${w}-0`).status, "brief_written");
  assert.ok(!existsSync(ledger + ".lock"));
});

test("a lock left by a process that is gone is taken over; a live one times out", () => {
  const { ledger } = home();
  mkdirSync(ledger + ".lock", { recursive: true });
  writeFileSync(join(ledger + ".lock", "owner"), JSON.stringify({ pid: 2 ** 22 + 12345, host: hostname(), at: NOW.toISOString() }));
  const old = Date.now() / 1000 - 5;
  utimesSync(ledger + ".lock", old, old);
  const release = acquireLock(ledger, { timeoutMs: 2000 });
  release();
  assert.ok(!existsSync(ledger + ".lock"));
  // A lock held by a live process is respected until the timeout.
  const held = acquireLock(ledger);
  assert.throws(() => acquireLock(ledger, { timeoutMs: 50 }), /locked by another process/);
  held();
  // A lock older than staleMs is taken over whoever holds it.
  mkdirSync(ledger + ".lock");
  utimesSync(ledger + ".lock", old - 60, old - 60);
  acquireLock(ledger, { timeoutMs: 50 })();
});

test("recordFixRun: keep opens review, revert records why, broken changes nothing", () => {
  const { ledger } = home();
  seed(ledger, { ...finding(), status: "brief_written" });
  let e = recordFixRun({ ledger, id: "voice-run-failed-phone", now: NOW, run: { verdict: "revert", step: "compare", reason: "2 regressed, 0 missing" } });
  assert.equal(e.status, "reverted");
  assert.deepEqual(e.history.at(-1), { status: "reverted", at: NOW.toISOString(), ref: "revert:compare", by: "fix", note: "2 regressed, 0 missing" });
  e = recordFixRun({ ledger, id: "voice-run-failed-phone", now: NOW, run: { verdict: "broken", step: "agent", reason: "Error: /Users/someone/secret path" } });
  assert.equal(e.status, "reverted");
  assert.equal(e.fix_run.reason, undefined, "only a revert keeps its reason; a broken run's may hold an error message");
  e = recordFixRun({ ledger, id: "voice-run-failed-phone", now: NOW, run: { verdict: "keep", step: "done", pr: 12, base: PARENT } });
  assert.equal(e.status, "fix_pr_open");
  assert.equal(e.pr, 12);
  assert.equal(e.base_commit, PARENT);
  assert.equal(e.fix_runs.length, 3);
  assert.equal(waitingOn(e), "owner review");
  assert.throws(() => recordFixRun({ ledger, id: "voice-run-failed-phone", run: { verdict: "maybe" } }), /verdict/);
});

// ---- Sync with stubbed gh and git ----

function stubFacts({ prs = {}, releases = {}, scores = {}, window = null, ancestors = [], offDev = [], fetchOk = true } = {}) {
  const calls = [];
  return {
    calls,
    fetchTags: () => { calls.push("fetch"); return fetchOk; },
    pr: n => { calls.push("pr " + n); if (!prs[n]) throw Error(`gh pr view ${n} failed`); return prs[n]; },
    release: sha => (calls.push("tag " + sha.slice(0, 7)), releases[sha] ?? null),
    resolve: ref => ref === "live-20261218-3333333" ? RELEASED : null,
    parent: sha => sha === MERGE ? PARENT : null,
    isAncestor: (a, b) => ancestors.some(([x, y]) => x === a && y === b),
    onDev: c => !offDev.includes(c),
    scoreCommits: () => Object.keys(scores),
    scores: async c => scores[c] ?? [],
    fieldWindow: () => window,
  };
}
const merged = { number: 12, state: "MERGED", mergedAt: "2026-12-18T10:00:00Z", mergeCommit: { oid: MERGE }, baseRefName: "dev" };
const rel = { tag: "live-20261218-3333333", at: "2026-12-18T11:00:00.000Z", commit: RELEASED };
const scoreAt = (commit, value, over = {}) => score({ check: "discovery", metric: "top1_rate", value, unit: "ratio", better: "higher",
  threshold: { op: ">=", value: 0.9 }, git: { commit, dirty: false }, at: NOW.toISOString(), ...over });

test("sync: a merged pull request moves to merged, then released when a live tag contains it", async () => {
  const { ledger } = home();
  seed(ledger, { ...finding(), status: "fix_pr_open", pr: 12 });
  // Merged, no release yet: stops at merged, waiting on a release.
  let r = await syncLedger({ ledger, now: NOW, facts: stubFacts({ prs: { 12: merged } }) });
  assert.deepEqual(r.moves, [{ id: "voice-run-failed-phone", from: "fix_pr_open", to: "merged", ref: "merge:" + MERGE }]);
  let e = readLedger(ledger).get("voice-run-failed-phone");
  assert.equal(e.merge_commit, MERGE);
  assert.equal(e.merged_at, "2026-12-18T10:00:00.000Z");
  assert.equal(waitingOn(e), "release");
  // A live tag contains it: released, waiting on a full field window after the release.
  const window = { window: { from: "2026-12-11T00:00:00.000Z", to: "2026-12-18T00:00:00.000Z" }, regressed: [] };
  r = await syncLedger({ ledger, now: NOW, facts: stubFacts({ releases: { [MERGE]: rel }, window }) });
  assert.deepEqual(r.moves.map(m => m.to), ["released"]);
  assert.match(r.notes.join("\n"), /last field window began before live-20261218-3333333/);
  e = readLedger(ledger).get("voice-run-failed-phone");
  assert.equal(e.release_commit, RELEASED);
  assert.equal(waitingOn(e), "field window");
  // A window after the release in which the cohort is still regressed: not verified.
  const after = { v: 2, window: { from: "2026-12-19T00:00:00.000Z", to: "2026-12-26T00:00:00.000Z" }, regressed: ["voice-run-failed-phone"], still: [] };
  r = await syncLedger({ ledger, now: NOW, facts: stubFacts({ window: after }) });
  assert.deepEqual(r.moves, []);
  assert.match(r.notes[0], /still regressed after/);
  // Not regressed, but still reported as new or persistent (an issue firing at a steady rate): not verified.
  for (const still of [["voice-run-failed-phone"], undefined]) {
    r = await syncLedger({ ledger, now: NOW, facts: stubFacts({ window: { ...after, regressed: [], still } }) });
    assert.deepEqual(r.moves, []);
    assert.match(r.notes[0], still ? /still reported after live-20261218-3333333, so it is not verified/
      : /does not say what is still reported; run npm run loop:triage/, "a v1 window cannot verify");
  }
  // Quiet, but the finding's source did not run in that window: absence proves nothing.
  r = await syncLedger({ ledger, now: NOW, facts: stubFacts({ window: { ...after, regressed: [], sources: ["sentry"] } }) });
  assert.deepEqual(r.moves, []);
  assert.match(r.notes[0], /its source \(posthog\) did not run/);
  // The cohort is quiet in a window that began after the release: verified in the field.
  r = await syncLedger({ ledger, now: NOW, facts: stubFacts({ window: { ...after, regressed: [] } }) });
  assert.deepEqual(r.moves.map(m => [m.to, m.ref]), [["verified_in_field", "window:2026-12-19T00:00:00.000Z/2026-12-26T00:00:00.000Z"]]);
  assert.equal(waitingOn(readLedger(ledger).get("voice-run-failed-phone")), null);
  assert.deepEqual(readLedger(ledger).get("voice-run-failed-phone").history.map(h => h.by), ["triage", "sync", "sync", "sync"]);
});

test("sync: closed-unmerged goes back to brief_written; other bases, gh failures and open PRs stay put", async () => {
  const { ledger } = home();
  seed(ledger, { ...finding("a"), status: "fix_pr_open", pr: 1 }, { ...finding("b"), status: "fix_pr_open", pr: 2 },
    { ...finding("c"), status: "fix_pr_open", pr: 3 }, { ...finding("d"), status: "fix_pr_open", pr: 4 });
  const facts = stubFacts({ prs: { 1: { state: "CLOSED", baseRefName: "dev" }, 2: { ...merged, baseRefName: "main" }, 3: { state: "OPEN", baseRefName: "dev" } } });
  const r = await syncLedger({ ledger, now: NOW, facts });
  assert.deepEqual(r.moves, [{ id: "a", from: "fix_pr_open", to: "brief_written", ref: "pr#1" }]);
  assert.equal(readLedger(ledger).get("a").history.at(-1).note, "closed without merging");
  assert.equal(readLedger(ledger).get("a").pr, undefined, "the closed pull request stays in history only");
  assert.match(r.notes.join("\n"), /b: pr#2 merged into main, not dev/);
  assert.deepEqual(r.errors, ["d: gh pr view 4 failed"]);
  assert.equal(readLedger(ledger).get("c").status, "fix_pr_open");
  assert.ok(facts.calls.includes("fetch"));
  assert.ok(!facts.calls.some(c => /create|edit|merge|comment/.test(c)), "sync only reads");
});

test("sync: a score target is verified only when scores at or after the release pass and nothing regressed", async () => {
  const { ledger } = home();
  trackTarget({ ledger, id: "discovery-top1", target: { check: "discovery", metric: "top1_rate", better: "higher" }, now: NOW });
  updateLedger(ledger, m => m.set("discovery-top1", { ...m.get("discovery-top1"), status: "released", merge_commit: MERGE,
    release: rel.tag, release_at: rel.at, release_commit: RELEASED, history: [...m.get("discovery-top1").history,
      { status: "released", at: NOW.toISOString(), ref: rel.tag }] }));
  assert.equal(waitingOn(readLedger(ledger).get("discovery-top1")), "scores");

  // No scores at the release: waits.
  let r = await syncLedger({ ledger, now: NOW, facts: stubFacts() });
  assert.match(r.notes[0], /no stored scores at 3333333333 or a later dev commit/);
  // Scores at the release regress against the pre-fix base (the merge commit's parent): waits.
  r = await syncLedger({ ledger, now: NOW, facts: stubFacts({ scores: { [PARENT]: [scoreAt(PARENT, 0.95)], [RELEASED]: [scoreAt(RELEASED, 0.91)] } }) });
  assert.deepEqual(r.moves, []);
  assert.match(r.notes[0], /score compare: 1 regressed/);
  // Below the record's own threshold: waits even with no base.
  r = await syncLedger({ ledger, now: NOW, facts: stubFacts({ scores: { [RELEASED]: [scoreAt(RELEASED, 0.5)] } }) });
  assert.match(r.notes[0], /fails threshold/);
  // A passing commit that contains the release but is not on dev (a feature branch) does not count.
  const branchOnly = { [PARENT]: [scoreAt(PARENT, 0.92)], [LATER]: [scoreAt(LATER, 0.95)] };
  r = await syncLedger({ ledger, now: NOW, facts: stubFacts({ scores: branchOnly, ancestors: [[RELEASED, LATER]], offDev: [LATER] }) });
  assert.deepEqual(r.moves, []);
  assert.match(r.notes[0], /or a later dev commit/);
  // A later dev commit that contains the release passes and holds against the base: verified.
  const scores = { [PARENT]: [scoreAt(PARENT, 0.92)], [LATER]: [scoreAt(LATER, 0.95)], ["5555555"]: [scoreAt("5555555", 0.99)] };
  r = await syncLedger({ ledger, now: NOW, facts: stubFacts({ scores, ancestors: [[RELEASED, LATER]] }) });
  assert.deepEqual(r.moves.map(m => [m.to, m.ref]), [["verified", "scores:" + LATER]]);
  const e = readLedger(ledger).get("discovery-top1");
  assert.equal(e.verified_commit, LATER);
  assert.equal(waitingOn(e), null);
});

test("list and show answer where every entry is and what it waits on", async () => {
  const { dir, ledger } = home();
  seed(ledger, finding("a-open"), { ...finding("b-brief"), status: "brief_written" },
    { ...finding("c-review"), status: "fix_pr_open", pr: 7, history: [{ status: "fix_pr_open", at: "2026-12-16T12:00:00.000Z", ref: "pr#7", by: "fix" }] },
    { ...finding("d-merged"), status: "merged", merge_commit: MERGE }, { ...finding("e-done"), status: "verified_in_field" });
  trackTarget({ ledger, id: "z-target", target: { check: "discovery", metric: "top1_rate" }, now: NOW });
  const rows = listEntries(ledger, { now: NOW });
  assert.deepEqual(rows.map(r => [r.id, r.status, r.waiting_on]), [
    ["a-open", "open", "brief"], ["z-target", "open", "fixer"], ["b-brief", "brief_written", "fixer"],
    ["c-review", "fix_pr_open", "owner review"], ["d-merged", "merged", "release"], ["e-done", "verified_in_field", null]]);
  const review = rows.find(r => r.id === "c-review");
  assert.equal(review.pr, 7);
  assert.equal(review.age_hours, 48);
  assert.equal(review.since, "2026-12-16T12:00:00.000Z");
  assert.deepEqual(listEntries(ledger, { status: "merged", now: NOW }).map(r => r.id), ["d-merged"]);
  assert.deepEqual(listEntries(ledger, { kind: "target", now: NOW }).map(r => r.id), ["z-target"]);
  assert.match(formatList(rows), /fix_pr_open\s+c-review\s+finding\s+2d\s+owner review\s+#7\s+pr#7/);
  assert.match(formatShow(readLedger(ledger).get("c-review"), NOW), /status {7}fix_pr_open, waiting on owner review/);

  // CLI: JSON list for the status page, show, set and track.
  const out = [], err = [];
  const io = { log: s => out.push(s), error: s => err.push(s), env: { TOOLDRAWER_LOOP_HOME: dir }, now: NOW };
  assert.equal(await main(["list", "--json"], io), 0);
  const json = JSON.parse(out.pop());
  assert.equal(json.entries.length, 6);
  assert.deepEqual(Object.keys(json.entries.find(e => e.id === "c-review")).sort(),
    ["age_hours", "by", "fix_runs", "id", "kind", "metric", "pr", "ref", "severity", "since", "status", "tool", "waiting_on"]);
  assert.equal(await main(["set", "b-brief", "fix_pr_open", "--pr", "21"], io), 0);
  assert.equal(readLedger(ledger).get("b-brief").pr, 21);
  assert.equal(readLedger(ledger).get("b-brief").history.at(-1).ref, "pr#21");
  assert.equal(await main(["set", "a-open", "released", "--ref", "live-20261218-abc1234"], io), 2);
  assert.match(err.pop(), /cannot move from open to released/);
  assert.equal(await main(["list", "--status", "nope"], io), 2);
  assert.equal(await main(["show", "z-target"], io), 0);
  assert.match(out.pop(), /z-target {2}\(target\)/);
  assert.equal(await main(["track", "z-target", "--check", "discovery", "--metric", "top1_rate"], io), 2);
  assert.equal(await main(["frobnicate"], io), 2);
  // sync through the CLI with stubbed facts: exit 0 when every fact was readable, 2 when one was not.
  const prs = { 7: { state: "OPEN", baseRefName: "dev" }, 21: { state: "OPEN", baseRefName: "dev" } };
  assert.equal(await main(["sync"], { ...io, facts: stubFacts({ prs, releases: { [MERGE]: rel } }) }), 0);
  assert.match(out.join("\n"), /d-merged: merged -> released \(live-20261218-3333333\)/);
  assert.equal(await main(["sync"], { ...io, facts: stubFacts({ prs: { 7: prs[7] } }) }), 2);
  assert.match(err.pop(), /error b-brief: gh pr view 21 failed/);
});
