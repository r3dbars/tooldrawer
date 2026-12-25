import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, utimesSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { loopTemp } from "./loop-temp.mjs";
import { collectStatus, renderHtml, renderText, parseOwner, readLedger, checksOf, appendRun, readRuns, parseArgs, ago, plain }
  from "../scripts/loop/status.mjs";
import { TASKS, packetMarkdown, scheduleTaskArgs, FIXER_BUDGET_USD, MAX_FIXES } from "../scripts/loop/schedule-packet.mjs";

const NOW = new Date("2026-12-18T12:00:00Z");
const ago_ = min => new Date(NOW.getTime() - min * 60000);
const iso = min => ago_(min).toISOString();
const BASE = "b1911b04db66c703ec8976aea03ad8405ee9fd4a", HEAD1 = "a248e01feb19bd563da2998fa8c1fc1ccd4dff60", HEAD2 = "1d28d10aa5aa5aa5aa5aa5aa5aa5aa5aa5aa5aa5";
const REPO = "https://github.com/example-org/example-repo";
const noGit = () => null;
const noGh = () => ({ ok: true, prs: [] });
const deadPid = 999999;
const alive = pid => pid !== deadPid;

function home() { return loopTemp("loop-status-"); }
const write = (file, data) => { mkdirSync(join(file, ".."), { recursive: true }); writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data, null, 2)); };
const ledgerLines = (h, records) => write(join(h, "ledger.jsonl"), records.map(r => JSON.stringify({ v: 1, ...r })).join("\n") + "\n");
const touch = (path, min) => utimesSync(path, ago_(min), ago_(min));

// A loop home with every kind of state the page shows. Synthetic labels only.
function fixture() {
  const h = home();
  const voice = { id: "run_failed_rate.voice-1a2b", metric: "run_failed_rate", severity: "high", cohort: { tool: "voice", backend: "webgpu", device_class: "phone" },
    first_seen: iso(3 * 1440), last_seen: iso(60) };
  ledgerLines(h, [
    { ...voice, status: "open" },
    { ...voice, status: "brief_written", brief: "dist/loop/briefs/x.md" },
    { ...voice, status: "brief_written", fix_run: { at: iso(600), run: "run_failed_rate-voice-1a2b-a", verdict: "revert", step: "compare", base: BASE, head: HEAD1,
      counts: { regressed: 2, unchanged: 40 } } },
    { id: "discovery_miss.speech-3f2a", metric: "discovery_miss.speech", severity: "low", cohort: {}, status: "fix_pr_open", first_seen: iso(1440), last_seen: iso(1440),
      fix_run: { at: iso(120), run: "discovery_miss-speech-3f2a-b", verdict: "keep", step: "done", base: BASE, head: HEAD2, pr: 41 } },
    { id: "ms_p95.cold.uncached.upscale-9c", metric: "ms_p95.cold.uncached", severity: "medium", cohort: { tool: "upscale" }, status: "merged", fix_commit: HEAD2,
      first_seen: iso(9 * 1440), history: [{ status: "open", at: iso(9 * 1440) }, { status: "merged", at: iso(2 * 1440), ref: "5f00ba1" }] },
    { id: "cutout.iou-target", source: "score", check: "bench.cutout", metric: "iou", severity: "medium", status: "needs_review_v9", first_seen: iso(200) },
    { id: "done.thing-1", metric: "failed_rate", severity: "low", status: "verified_in_field" },
    { id: "skip.thing-2", metric: "failed_rate", severity: "low", status: "wont_fix" },
  ]);
  // Fix-run summaries: one revert with score rows, one keep with a PR and an agent summary that must never show.
  write(join(h, "fix-runs/run_failed_rate-voice-1a2b-a/summary.json"), { id: voice.id, run: "run_failed_rate-voice-1a2b-a", verdict: "revert", step: "compare",
    reason: "2 regressed, 0 missing", base: BASE, head: HEAD1, branch: "loop/fix-run_failed_rate-voice-1a2b", pr: null,
    gates: { agent: { status: 0, turns: 14, cost_usd: 0.91 } }, agent_summary: "SECRET-AGENT-PROSE about Jane Example",
    compare: { verdict: "revert", counts: { regressed: 2, unchanged: 40 }, rows: [
      { key: "k1", check: "bench.voice", tool: "voice", metric: "first_ms", base: 820, head: 1010, delta: 190, status: "regressed" },
      { key: "k2", check: "bench.voice", tool: "voice", metric: "run_failed_rate", base: 0.2, head: 0.05, delta: -0.15, status: "improved" },
      { key: "k3", check: "discovery", tool: null, metric: "top1_rate", base: 0.9, head: 0.9, delta: 0, status: "unchanged" }] } });
  write(join(h, "fix-runs/discovery_miss-speech-3f2a-b/summary.json"), { id: "discovery_miss.speech-3f2a", run: "discovery_miss-speech-3f2a-b", verdict: "keep",
    step: "done", reason: "kept; pull request waits for the owner", base: BASE, head: HEAD2, branch: "loop/fix-discovery_miss-speech-3f2a",
    pr: { url: REPO + "/pull/41", number: 41 }, gates: { agent: { status: 0, turns: 11, cost_usd: 1.04 } },
    compare: { verdict: "keep", counts: { improved: 1, unchanged: 179 }, rows: [{ check: "discovery", tool: "voice", metric: "top1_rate", base: 0.8, head: 1, delta: 0.2, status: "improved" }] } });
  // A fixer running now (no summary, fresh files) and one that stalled.
  write(join(h, "fix-runs/cutout-iou-target-c/agent.log"), "{}\n");
  write(join(h, "fix-runs/old-run-d/agent.log"), "{}\n");
  touch(join(h, "fix-runs/old-run-d/agent.log"), 600);
  touch(join(h, "fix-runs/old-run-d"), 600);
  // A finished loop:auto pass, as scripts/loop/auto.mjs writes it.
  write(join(h, "fix-runs/auto-20261218t0230z/summary.json"), { run: "auto-20261218t0230z", pid: deadPid, host: "this-host", started: iso(500),
    finished: iso(400), status: "done", code: 0, picks: [{ id: voice.id, source: "finding", brief: null }, { id: "discovery_miss.speech-3f2a", source: "finding", brief: null }],
    results: [{ id: voice.id, run: "run_failed_rate-voice-1a2b-a", verdict: "revert" }, { id: "discovery_miss.speech-3f2a", run: "discovery_miss-speech-3f2a-b", verdict: "keep", pr: 41 }] });
  // Slots: one free, one live owner, one stale (dead pid, an hour old).
  write(join(h, "locks/slot-2/owner"), `goal-6 bench pid ${process.pid}\n`);
  write(join(h, "locks/slot-3/owner"), JSON.stringify({ thread: "goal-3 qa", pid: deadPid, host: "elsewhere-but-same", started: iso(60) }));
  // Worktrees: one kept for the revert, one orphan base, one with no run.
  mkdirSync(join(h, "worktrees/run_failed_rate-voice-1a2b-a"), { recursive: true });
  mkdirSync(join(h, "worktrees/run_failed_rate-voice-1a2b-a-base"), { recursive: true });
  mkdirSync(join(h, "worktrees/mystery-run"), { recursive: true });
  // Score store and run log.
  write(join(h, "scores", BASE + ".jsonl"), '{"a":1}\n{"a":2}\n');
  appendRun(h, { kind: "triage", at: iso(90), code: 1, findings: 3, regressed: 2, briefs: 1 });
  return h;
}

const ghPrs = () => ({ ok: true, prs: [
  { number: 41, title: "loop:fix discovery_miss.speech-3f2a: back toward baseline", url: REPO + "/pull/41", headRefName: "loop/fix-discovery_miss-speech-3f2a",
    baseRefName: "dev", createdAt: iso(120), isDraft: false, statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }] },
  { number: 42, title: "loop:fix other", url: REPO + "/pull/42", headRefName: "loop/fix-other", createdAt: iso(10), isDraft: false,
    statusCheckRollup: [{ status: "IN_PROGRESS", conclusion: "" }] },
] });

test("a loop fixture expires with its test and leaves other homes alone", async t => {
  const outer = home();
  let inner;
  await t.test("create a nested fixture", () => {
    inner = home();
    write(join(inner, "runs", "sample.json"), {});
  });
  assert.equal(existsSync(inner), false);
  assert.ok(existsSync(outer));
});

test("an empty loop home says plainly that nothing is waiting", () => {
  const h = home();
  const m = collectStatus({ home: h, now: NOW, gh: noGh, git: noGit });
  assert.deepEqual([m.waiting.length, m.in_flight.length, m.open.length, m.history.length, m.health.issues.length], [0, 0, 0, 0, 0]);
  assert.equal(m.health.ledger.present, false);
  const html = renderHtml(m);
  assert.match(html, /<strong>Nothing waiting on you<\/strong>/);
  assert.match(html, /<p class="empty">Nothing waiting on you\.<\/p>/);
  assert.match(html, /No open findings\./);
  assert.match(html, /No fixer runs yet\./);
  assert.match(html, /Last triage run<\/dt><dd>never/);
  assert.match(renderText(m), /^Nothing waiting on you\.$/m);
});

test("the unscheduled loop is an owner packet until the schedule is recorded", () => {
  const h = home();
  let m = collectStatus({ home: h, now: NOW, gh: noGh, git: noGit, scheduleTasks: TASKS });
  assert.equal(m.waiting.length, 1);
  assert.equal(m.waiting[0].kind, "packet");
  assert.deepEqual(m.waiting[0].tasks, ["daily-triage", "weekly-auto-fix"]);
  write(join(h, "schedule.json"), { v: 1, tasks: ["daily-triage", "weekly-auto-fix"], at: iso(5) });
  m = collectStatus({ home: h, now: NOW, gh: noGh, git: noGit, scheduleTasks: TASKS });
  assert.equal(m.waiting.length, 0);
  assert.deepEqual(m.health.schedule.tasks, ["daily-triage", "weekly-auto-fix"]);
});

test("sections sort each item to who it waits on", () => {
  const h = fixture();
  const m = collectStatus({ home: h, now: NOW, gh: ghPrs, git: noGit, alive, host: "this-host" });
  // Waiting on you: the green PR and the merged fix that needs a release.
  assert.deepEqual(m.waiting.map(w => [w.kind, w.pr ?? w.id]), [["review", 41], ["release", "ms_p95.cold.uncached.upscale-9c"]]);
  assert.equal(m.waiting[0].id, "discovery_miss.speech-3f2a");
  assert.equal(m.waiting[0].checks, "passing");
  // In flight: the running fixer and the PR whose checks still run.
  assert.deepEqual(m.in_flight.map(f => f.kind + ":" + (f.run ?? f.pr)), ["fixer:cutout-iou-target-c", "pr:42"]);
  assert.equal(m.in_flight[0].id, "cutout.iou-target");
  // Open findings: high first, closed ones left out, unknown status kept as-is.
  assert.deepEqual(m.open.map(e => e.id), ["run_failed_rate.voice-1a2b", "ms_p95.cold.uncached.upscale-9c", "cutout.iou-target", "discovery_miss.speech-3f2a"]);
  assert.equal(m.closed, 2);
  const unknown = m.open.find(e => e.id === "cutout.iou-target");
  assert.equal(unknown.status, "needs_review_v9");
  assert.equal(unknown.known_status, false);
  assert.equal(unknown.source, "score");
  assert.equal(m.open[0].age_days, 3);
  assert.deepEqual(m.open[0].cohort, { tool: "voice", backend: "webgpu", device_class: "phone" });
});

test("history lists KEEP and REVERT with reasons, score moves and PR links, newest first", () => {
  const m = collectStatus({ home: fixture(), now: NOW, gh: ghPrs, git: noGit, alive });
  assert.deepEqual(m.history.map(r => r.verdict), ["keep", "revert"]);
  const [keep, revert] = m.history;
  assert.equal(keep.pr, 41);
  assert.equal(keep.pr_url, REPO + "/pull/41");
  assert.equal(keep.cost_usd, 1.04);
  assert.equal(revert.reason, "2 regressed, 0 missing");
  assert.equal(revert.tool, "voice");
  // The finding's own metric comes first, then the worst moves; unchanged rows never show.
  assert.deepEqual(revert.moved.map(x => `${x.metric}:${x.base}->${x.head}:${x.status}`), ["run_failed_rate:0.2->0.05:improved", "first_ms:820->1010:regressed"]);
  assert.deepEqual(revert.counts, { regressed: 2, unchanged: 40 });
  // The ledger's copy of the same run is not counted twice.
  assert.equal(m.history.length, 2);
  const html = renderHtml(m);
  assert.match(html, /REVERT<\/span> voice <code>run_failed_rate<\/code>/);
  assert.match(html, /b1911b0 → a248e01/);
  assert.match(html, /<a href="https:\/\/github\.com\/example-org\/example-repo\/pull\/41">#41<\/a>/);
});

test("loop health: last runs, slots, stale locks, orphan worktrees and stalled runs", () => {
  const m = collectStatus({ home: fixture(), now: NOW, gh: ghPrs, git: noGit, alive, host: "this-host" });
  const h = m.health;
  assert.equal(h.last_triage.at, iso(90));
  assert.equal(h.last_triage.briefs, 1);
  assert.equal(h.last_auto.picks, 2);
  assert.deepEqual(h.last_auto.verdicts, { revert: 1, keep: 1 });
  assert.deepEqual(h.slots.map(s => [s.name, s.taken, s.stale ?? false]), [["slot-1", false, false], ["slot-2", true, false], ["slot-3", true, false]]);
  assert.equal(h.slots[1].owner, "goal-6 bench");
  assert.deepEqual(h.worktrees_kept, [{ name: "run_failed_rate-voice-1a2b-a", verdict: "revert" }]);
  assert.equal(h.score_store.commits, 1);
  assert.equal(h.score_store.records, 2);
  assert.ok(h.issues.some(i => /^Orphan worktree run_failed_rate-voice-1a2b-a-base: base worktree left behind/.test(i)));
  assert.ok(h.issues.some(i => /^Orphan worktree mystery-run: no finished run/.test(i)));
  assert.ok(h.issues.some(i => /^Run old-run-d has no summary and no activity for 600 min/.test(i)));
  assert.ok(h.issues.some(i => /Unknown status "needs_review_v9"/.test(i)));
  // A dead owner on this host for over 30 minutes is stale; a different host is never judged.
  const h2 = home();
  write(join(h2, "locks/slot-1/owner"), JSON.stringify({ thread: "gone", pid: deadPid, host: "this-host", started: iso(45) }));
  write(join(h2, "locks/slot-2/owner"), JSON.stringify({ thread: "fresh", pid: deadPid, host: "this-host", started: iso(5) }));
  write(join(h2, "locks/auto.lock"), `pid ${deadPid}\n`);
  touch(join(h2, "locks/auto.lock"), 50);
  const s = collectStatus({ home: h2, now: NOW, gh: noGh, git: noGit, alive, host: "this-host" }).health;
  assert.deepEqual(s.slots.map(x => x.stale ?? false), [true, false, false]);
  assert.equal(s.locks[0].name, "auto.lock");
  assert.equal(s.locks[0].stale, true);
  assert.deepEqual(s.issues, ["slot-1 is stale: taken 45 min ago, and its owner is gone", "auto.lock is stale: taken 50 min ago, and its owner is gone"]);
});

test("git's prunable worktrees under the loop home are reported", () => {
  const h = home();
  const git = () => `worktree /repo\nHEAD ${BASE}\nbranch refs/heads/dev\n\nworktree ${join(h, "worktrees", "gone-run")}\nHEAD ${BASE}\ndetached\nprunable gitdir file points to non-existent location\n\n`;
  const m = collectStatus({ home: h, now: NOW, gh: noGh, git });
  assert.deepEqual(m.health.issues, ["Worktree gone-run is registered but its folder is gone (git worktree prune)"]);
});

test("without gh the page says so and takes review items from the ledger", () => {
  const m = collectStatus({ home: fixture(), now: NOW, gh: () => ({ ok: false, note: "gh pr list failed (ENOENT)" }), git: noGit, alive });
  assert.equal(m.health.github.ok, false);
  assert.deepEqual(m.waiting.map(w => w.kind + ":" + (w.pr ?? w.id)), ["review:41", "release:ms_p95.cold.uncached.upscale-9c"]);
  assert.match(m.waiting[0].what, /GitHub not checked/);
  assert.match(renderHtml(m), /gh pr list failed \(ENOENT\); review items come from the ledger/);
  const skipped = collectStatus({ home: home(), now: NOW, useGh: false, git: noGit });
  assert.equal(skipped.health.github.note, "skipped (--no-gh)");
});

test("labels and numbers only: free text, markup and links to elsewhere never reach the page", () => {
  const h = fixture();
  ledgerLines(h, [{ id: "x.y-1", status: "open", severity: "high", metric: "failed_rate<script>", cohort: { tool: "voice", note: "Jane Example's file.mp3", url: "/voice?q=hi" },
    reason: "<img src=x onerror=alert(1)>", fix_run: { run: "r-1", verdict: "revert", reason: "<b>bold</b> \"quoted\"", base: "nope", head: HEAD1 } }]);
  write(join(h, "fix-runs/r-1/summary.json"), { id: "x.y-1", run: "r-1", verdict: "revert", reason: "<b>bold</b>", pr: { url: "https://evil.example.com/pull/1", number: 1 },
    agent_summary: "the person's transcript said hello" });
  const m = collectStatus({ home: h, now: NOW, gh: () => ({ ok: true, prs: [{ number: 9, title: "<script>alert(1)</script> fix", url: "javascript:alert(1)", headRefName: "loop/fix-x" }] }), git: noGit });
  const html = renderHtml(m);
  const json = JSON.stringify(m);
  for (const bad of ["<script", "onerror", "Jane", "transcript", "file.mp3", "?q=", "evil.example.com", "javascript:", "<b>", "SECRET-AGENT-PROSE"]) {
    assert.ok(!html.includes(bad), "html contains " + bad);
    assert.ok(!json.includes(bad), "json contains " + bad);
  }
  assert.equal(m.open[0].metric, null);
  assert.deepEqual(m.open[0].cohort, { tool: "voice" });
  assert.equal(m.history.find(r => r.run === "r-1").reason, "b bold /b");
});

test("the page is one self-contained file: no scripts, no outside requests, light and dark, phone width", () => {
  const html = renderHtml(collectStatus({ home: fixture(), now: NOW, gh: ghPrs, git: noGit, alive }));
  assert.ok(html.startsWith("<!DOCTYPE html>"));
  assert.ok(!/<script|<link|<img|<iframe|@import|url\(|src=/i.test(html));
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map(x => x[1]);
  assert.ok(hrefs.length > 0 && hrefs.every(u => u.startsWith(REPO + "/pull/")), hrefs.join(" "));
  assert.match(html, /prefers-color-scheme:dark/);
  assert.match(html, /name="viewport" content="width=device-width/);
  // Sections in the agreed order.
  const order = ["Waiting on you", "In flight", "Open findings", "History", "Loop health"].map(t => html.indexOf(">" + t));
  assert.ok(order.every((i, k) => i > 0 && (k === 0 || i > order[k - 1])), order.join(","));
});

test("ledger reader keeps unknown statuses and every fix run, and skips bad lines", () => {
  const h = home();
  writeFileSync(join(h, "ledger.jsonl"), [
    JSON.stringify({ v: 1, id: "a.b", status: "open", fix_run: { run: "r1", verdict: "revert" } }),
    "not json",
    JSON.stringify({ v: 1, id: "a.b", status: "something_new", fix_runs: [{ run: "r2", verdict: "keep" }, { run: "r1", verdict: "revert", step: "compare" }] }),
    JSON.stringify({ v: 1, id: "Bad Id With Spaces", status: "open" }),
  ].join("\n"));
  const l = readLedger(join(h, "ledger.jsonl"));
  assert.equal(l.entries.get("a.b").status, "something_new");
  assert.deepEqual([...l.runs.keys()], ["r1", "r2"]);
  assert.equal(l.runs.get("r1").step, "compare");
  assert.equal(l.bad, 2);
  // Health names every line the ledger keeps but cannot read, with the reason and never the line.
  assert.deepEqual(l.unreadable, [{ line: 2, id: null, reason: "not JSON" }, { line: 3, id: "a.b", reason: "unknown status something_new" },
    { line: 4, id: null, reason: "id is not a label" }]);
  const m = collectStatus({ home: h, now: NOW, gh: noGh, git: noGit });
  assert.deepEqual(m.health.issues.filter(i => i.startsWith("Unreadable")), [
    "Unreadable ledger line 2: not JSON. Kept as it is, not deleted",
    "Unreadable ledger line 3 (a.b): unknown status something_new. Kept as it is, not deleted",
    "Unreadable ledger line 4: id is not a label. Kept as it is, not deleted"]);
  assert.equal(m.health.ledger.unreadable, 3);
  assert.doesNotMatch(renderText(m) + renderHtml(m, { now: NOW }), /not json|Bad Id With Spaces/);
});

test("small helpers", () => {
  assert.deepEqual(parseOwner("agent-loop-followups item A pid 24896"), { name: "agent-loop-followups item A", pid: 24896, host: null, started: null });
  assert.deepEqual(parseOwner("distribution-search-pages 25931\n"), { name: "distribution-search-pages", pid: 25931, host: null, started: null });
  assert.equal(parseOwner('{"thread":"t","pid":5,"host":"mac","started":"2026-12-18T10:00:00Z"}').started, "2026-12-18T10:00:00.000Z");
  assert.equal(checksOf([]), "none");
  assert.equal(checksOf([{ conclusion: "SUCCESS" }, { state: "SUCCESS" }]), "passing");
  assert.equal(checksOf([{ conclusion: "SUCCESS" }, { status: "QUEUED", conclusion: "" }]), "running");
  assert.equal(checksOf([{ conclusion: "FAILURE" }, { status: "QUEUED" }]), "failing");
  assert.equal(ago(iso(5), NOW.getTime()), "5 min ago");
  assert.equal(ago(iso(180), NOW.getTime()), "3 h ago");
  assert.equal(ago(iso(5 * 1440), NOW.getTime()), "5 days ago");
  assert.equal(plain("kept; <pull> request"), "kept; pull request");
  const h = home();
  appendRun(h, { kind: "triage", at: iso(10), code: 0 });
  appendRun(h, { kind: "bad kind!", at: iso(5) });
  assert.deepEqual(readRuns(h).map(r => r.code), [0]);
  assert.equal(parseArgs(["--html"], { TOOLDRAWER_LOOP_HOME: h }).html, join(h, "status.html"));
  assert.equal(parseArgs(["--html", "/tmp/x.html", "--json"], {}).html, "/tmp/x.html");
  assert.throws(() => parseArgs(["--bogus"]), /Unknown argument/);
});

test("CLI writes the HTML file and prints JSON for an empty home", () => {
  const h = home();
  const out = join(h, "page.html");
  const r = spawnSync(process.execPath, ["scripts/loop/status.mjs", "--home", h, "--no-gh", "--html", out, "--json"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const m = JSON.parse(r.stdout);
  assert.equal(m.waiting[0].kind, "packet");
  assert.ok(existsSync(out));
  assert.match(readFileSync(out, "utf8"), /Loop status/);
});

test("schedule packet: exact, bounded task definitions that never merge or release", () => {
  assert.deepEqual(TASKS.map(t => t.name), ["daily-triage", "weekly-auto-fix"]);
  for (const t of TASKS) {
    assert.equal(t.where, "local");
    assert.match(t.schedule.timeOfDay, /^\d\d:\d\d$/);
    assert.match(t.cron, /^\d+ \d+ \* \* [\d*]+$/);
    const [min, hr] = t.cron.split(" ");
    assert.equal(`${hr.padStart(2, "0")}:${min.padStart(2, "0")}`, t.schedule.timeOfDay);
    assert.match(t.prompt, /npm run loop:status -- --html ~\/\.local\/share\/tooldrawer-loop\/status\.html/);
    assert.match(t.prompt, /Never merge, approve, push to dev or main/);
    assert.match(t.prompt, /git checkout --detach origin\/dev/);
    const args = scheduleTaskArgs(t);
    assert.deepEqual(Object.keys(args).sort(), ["enabled", "freshSession", "prompt", "schedule", "title"]);
    assert.equal(args.schedule.type, "fixed_time");
    assert.ok(!/\/Users\//.test(t.prompt), "prompt holds no machine-specific home path");
  }
  const [daily, weekly] = TASKS;
  assert.match(daily.prompt, /`npm run loop:triage`/);
  assert.match(daily.prompt, /Never run `npm run loop:fix` or `npm run loop:auto`/);
  assert.deepEqual(weekly.schedule.weekdays, [0]);
  assert.match(weekly.prompt, new RegExp(`3\\. \`npm run loop:auto -- --max ${MAX_FIXES}\``));
  assert.match(weekly.prompt, new RegExp(`4\\. \`npm run loop:auto -- --run --max ${MAX_FIXES} --max-budget-usd ${FIXER_BUDGET_USD} --max-minutes \\d+\``));
  assert.match(weekly.prompt, /needs-owner-approval/);
  assert.match(weekly.cost, new RegExp(`\\$${MAX_FIXES * FIXER_BUDGET_USD} per week`));
  const md = packetMarkdown();
  assert.match(md, /Nothing is scheduled yet/);
  assert.match(md, /local `schedule_task` on this Mac, not a cloud task/);
  for (const t of TASKS) assert.ok(md.includes(t.prompt));
});

test("reads ledger.mjs entries, loop:fix state files and loop:auto summaries by their real field names", () => {
  const h = home();
  const hist = (...steps) => steps.map(([status, min, ref, by]) => ({ status, at: iso(min), ref, by }));
  ledgerLines(h, [
    // A score target loop:auto briefed (scripts/loop/ledger.mjs recordScoreTarget), with a kept run.
    { id: "target.transcribe-hard-wer", kind: "target", status: "brief_written", source: "score", target_id: "transcribe-hard-wer",
      target: { check: "bench.transcribe-hard", metric: "wer_hard", tool: "transcribe", better: "lower" }, metric: "wer_hard",
      severity: "medium", first_seen: iso(300), last_seen: iso(300), updated: iso(200),
      history: hist(["open", 300, "target:transcribe-hard-wer", "auto"], ["brief_written", 300, "brief:target.transcribe-hard-wer", "auto"]),
      fix_run: { at: iso(200), run: "target-transcribe-hard-wer-a", verdict: "keep", step: "done" },
      fix_runs: [{ at: iso(200), run: "target-transcribe-hard-wer-a", verdict: "keep", step: "done" }] },
    // A merged field fix: merge_commit, not fix_commit, and a history with evidence.
    { id: "voice.fail-1", kind: "finding", status: "merged", metric: "run_failed_rate", severity: "high", cohort: { tool: "voice" }, merge_commit: HEAD2,
      first_seen: iso(2000), history: hist(["open", 2000, "window:a/b", "triage"], ["merged", 100, "merge:" + HEAD2, "sync"]) },
    // An old line: fixed_pending_release migrates to merged.
    { id: "legacy.one", status: "fixed_pending_release", metric: "m", severity: "low", cohort: {}, fix_commit: HEAD1, first_seen: iso(5000), marked: iso(4000) },
  ]);
  // loop:fix runs: one interrupted (state only), one live, one whose owner died mid-run.
  write(join(h, "fix-runs/voice-fail-1-b/state.json"), { run: "voice-fail-1-b", id: "voice.fail-1", pid: deadPid, host: "this-host", status: "interrupted",
    step: "agent", reason: "SIGTERM", interrupted_at: iso(50), auto_run: "auto-x" });
  write(join(h, "fix-runs/target-transcribe-hard-wer-c/state.json"), { run: "target-transcribe-hard-wer-c", id: "target.transcribe-hard-wer", pid: process.pid,
    host: "this-host", status: "running", step: "measure-base" });
  write(join(h, "fix-runs/legacy-one-d/state.json"), { run: "legacy-one-d", id: "legacy.one", pid: deadPid, host: "this-host", status: "running", step: "scores" });
  // A loop:auto pass that is still going, and one whose process died without finishing.
  write(join(h, "fix-runs/auto-20261218t1100z/summary.json"), { run: "auto-20261218t1100z", pid: process.pid, host: "this-host", started: iso(10),
    status: "running", picks: [{ id: "target.transcribe-hard-wer", source: "target" }], results: [] });
  write(join(h, "fix-runs/auto-20261218t0900z/summary.json"), { run: "auto-20261218t0900z", pid: deadPid, host: "this-host", started: iso(180),
    status: "running", picks: [], results: [] });
  const m = collectStatus({ home: h, now: NOW, gh: noGh, git: noGit, alive, host: "this-host" });
  const target = m.open.find(e => e.id === "target.transcribe-hard-wer");
  assert.deepEqual([target.kind, target.source, target.target_id, target.check, target.tool, target.metric, target.waiting_on, target.fix_runs, target.last_fix.verdict],
    ["target", "score", "transcribe-hard-wer", "bench.transcribe-hard", "transcribe", "wer_hard", "fixer", 1, "keep"]);
  // Merged fixes wait on a release, with the merge commit; the old status reads as merged.
  assert.deepEqual(m.waiting.filter(w => w.kind === "release").map(w => [w.id, w.commit]), [["voice.fail-1", HEAD2], ["legacy.one", HEAD1]]);
  assert.equal(m.open.find(e => e.id === "legacy.one").status, "merged");
  // In flight: the live fixer and the live hill-climb pass.
  assert.deepEqual(m.in_flight.map(f => [f.kind, f.run]), [["fixer", "target-transcribe-hard-wer-c"], ["auto", "auto-20261218t1100z"]]);
  // History: the interrupted run, with its fixed reason; the ledger's keep without a summary still counts.
  const interrupted = m.history.find(r => r.run === "voice-fail-1-b");
  assert.deepEqual([interrupted.verdict, interrupted.step, interrupted.reason, interrupted.auto], ["interrupted", "agent", "SIGTERM", true]);
  assert.ok(m.history.some(r => r.run === "target-transcribe-hard-wer-a" && r.verdict === "keep"));
  // Health: the dead fixer and the dead pass are named; the newest pass is the running one.
  assert.ok(m.health.issues.some(i => /legacy-one-d stopped without a verdict/.test(i)), m.health.issues.join("; "));
  assert.ok(m.health.issues.some(i => /auto-20261218t0900z stopped without a verdict/.test(i)), m.health.issues.join("; "));
  assert.deepEqual([m.health.last_auto.run, m.health.last_auto.status, m.health.last_auto.running], ["auto-20261218t1100z", "running", true]);
  assert.match(renderText(m), /1 interrupted/);
});

test("health ignores slot bookkeeping and retains local KEEP worktrees without a PR", () => {
  const dir = home();
  const gone = join(dir, "locks", ".gone");
  mkdirSync(gone, { recursive: true });
  utimesSync(gone, ago_(90), ago_(90));
  for (const run of ["local", "published"]) {
    mkdirSync(join(dir, "worktrees", run), { recursive: true });
    write(join(dir, "fix-runs", run, "summary.json"), { run, verdict: "keep",
      ...(run === "published" && { pr: { number: 42 }, finished: iso(10) }) });
  }
  const m = collectStatus({ home: dir, now: NOW, gh: noGh, git: noGit });
  assert.deepEqual(m.history.map(r => r.run), ["published", "local"]);
  assert.deepEqual(m.health.worktrees_kept, [{ name: "local", verdict: "keep" }]);
  assert.deepEqual(m.health.issues, ["Orphan worktree published: kept fix whose pull request is open"]);
});
