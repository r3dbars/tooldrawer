// Which ledger moves the live-detection proof accepts. Synthetic ledger and Git repo, no network.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ledgerMoves, releaseTags } from "../scripts/proof/proofs/live-detection.mjs";
import { applyTransition, newEntry, readLedger } from "../scripts/loop/ledger.mjs";

const HOUR = 3600000, DAY = 24 * HOUR;
const root = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "proof-ledger-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const ago = ms => new Date(Math.floor((Date.now() - ms) / 1000) * 1000);

// A repo with one fix. `before` was released without it, `first` and `second` with it, and `side`
// is a release from a branch that never had it.
const repo = join(dir, "repo");
mkdirSync(repo);
const git = (args, at = ago(40 * DAY)) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "Proof", GIT_AUTHOR_EMAIL: "proof@example.com", GIT_COMMITTER_NAME: "Proof",
    GIT_COMMITTER_EMAIL: "proof@example.com", GIT_AUTHOR_DATE: at.toISOString(), GIT_COMMITTER_DATE: at.toISOString() } }).trim();
const commit = message => { git(["commit", "-q", "--allow-empty", "-m", message]); return git(["rev-parse", "HEAD"]); };
const release = (sha, at) => { const tag = "live-20260101-" + sha.slice(0, 7); git(["tag", "-a", tag, sha, "-m", "release"], at); return { tag, sha, at: at.toISOString() }; };
git(["init", "-q"]);
const base = commit("base");
git(["checkout", "-q", "-b", "side"]);
const side = release(commit("side"), ago(5 * HOUR));
git(["checkout", "-q", "--detach", base]);
const before = release(base, ago(6 * HOUR));
const fix = commit("fix");
const first = release(commit("first release"), ago(4 * HOUR));
const second = release(commit("second release"), ago(2 * HOUR));
const unreleased = commit("unreleased fix");

const merged = (id, sha = fix, over = {}) => ["brief_written", "merged"].reduce((e, status) =>
  applyTransition(e, status, status === "merged" ? "merge:" + sha : "brief:" + id, { now: ago(DAY), by: "sync" }),
  { ...newEntry({ id, now: ago(2 * DAY), by: "triage", ref: "window:a/b", pr: 7 }), merge_commit: sha, fix_commit: sha, merged_at: ago(DAY).toISOString(), ...over });
const ids = entries => new Map(entries.map(e => [e.id, e]));

// The real triage command on empty exports and this ledger, judged as the proof judges it.
let runs = 0;
function triage(entries, tagsFrom = repo) {
  const work = join(dir, "run-" + ++runs), exports = join(work, "exports"), home = join(work, "home");
  mkdirSync(exports, { recursive: true });
  mkdirSync(home);
  for (const ds of ["agent-current", "agent-baseline"]) writeFileSync(join(exports, ds + ".json"), "[]");
  const ledger = join(home, "ledger.jsonl");
  writeFileSync(ledger, entries.map(e => JSON.stringify(e)).join("\n") + "\n");
  const tags = releaseTags(repo), from = Date.now();
  const r = spawnSync(process.execPath, ["scripts/loop/triage.mjs", "--json", "--exports", exports, "--out", join(work, "loop"), "--release-repo", tagsFrom],
    { cwd: root, encoding: "utf8", env: { ...process.env, TOOLDRAWER_LOOP_HOME: home } });
  assert.equal(r.status, 0, r.stderr);
  return { before: ids(entries), after: readLedger(ledger), regressed: new Set(), verified: new Set(JSON.parse(r.stdout).verified), tags, root: repo, from, to: Date.now() };
}

const DIAG = "diag.error_rate.browser:example", SENTRY = "sentry-issue-101";
const real = triage([merged(DIAG, fix, { source: "diagnostics" }), merged(SENTRY, fix, { source: "sentry" }), merged("waiting", unreleased)]);
// The real run's result with one entry changed after the fact, as a broken triage would leave it.
const forged = (change, over = {}) => {
  const e = structuredClone(real.after.get(DIAG));
  change(e);
  return ledgerMoves({ ...real, before: ids([real.before.get(DIAG)]), after: ids([e]), ...over });
};
const cite = r => e => { e.release = r.tag; e.release_at = r.at; e.history.at(-1).ref = r.tag; };

test("a fix that shipped leaves merged on its first release tag, and an unshipped one stays", () => {
  assert.equal(real.after.get(DIAG).status, "released");
  assert.equal(real.after.get("waiting").status, "merged");
  const r = ledgerMoves(real);
  assert.deepEqual(r.unexplained, []);
  assert.deepEqual(r.released, [{ id: DIAG, tag: first.tag }, { id: SENTRY, tag: first.tag }]);
  assert.equal(r.changed.length, 2);
});

test("a release the tags do not back is unexplained", () => {
  for (const [why, change] of Object.entries({
    "no such live tag": cite({ tag: "live-20260101-abcdef0", at: first.at }),
    "tag does not contain the fix": cite(before),
    "an earlier release contains the fix": cite(second),
    "release time does not match": e => { e.release_at = second.at; },
    "release commit does not match": e => { e.release_commit = second.sha; },
    "history does not record the release": e => { e.history.at(-1).ref = second.tag; },
    "fix_commit changed": e => { e.fix_commit = base; },
    "merge_commit changed": e => { e.merge_commit = base; },
    "earlier history changed": e => { e.history[0].ref = "rewritten"; },
    "not moved by this run": e => { e.history.at(-1).by = "manual"; },
  })) {
    const r = forged(change);
    assert.equal(r.unexplained.length, 1, why);
    assert.match(r.unexplained[0], new RegExp("merged -> released \\(" + why), why);
    assert.deepEqual(r.released, [], why);
  }
  assert.match(forged(cite(side)).unexplained[0], /tag does not contain the fix/, "another branch's release");
  assert.match(forged(e => { delete e.release; }).unexplained[0], /history does not record the release/);
  assert.match(forged(e => { e.history.pop(); }).unexplained[0], /history does not record the release/);
  assert.match(forged(e => { e.history.at(-1).at = ago(DAY).toISOString(); }).unexplained[0], /not moved by this run/);
  // A tag that appeared only after the proof read them, and a checkout with no tags at all.
  assert.match(forged(() => {}, { tags: real.tags.filter(t => t.tag !== first.tag) }).unexplained[0], /no such live tag before triage ran/);
  assert.deepEqual(releaseTags(join(dir, "missing")), []);
  assert.match(forged(() => {}, { tags: [] }).unexplained[0], /no such live tag/);
});

test("a fix commit Git cannot find, and a tag npm run release would not make, back nothing", () => {
  const unknown = "0123456789abcdef0123456789abcdef01234567";
  const lost = { ...real, before: ids([merged(DIAG, unknown)]), after: ids([{ ...real.after.get(DIAG), merge_commit: unknown, fix_commit: unknown }]) };
  lost.before.get(DIAG).history = real.before.get(DIAG).history;
  lost.before.get(DIAG).merged_at = real.before.get(DIAG).merged_at;
  assert.match(ledgerMoves(lost).unexplained[0], /fix commit not found/);

  // Triage itself takes any live-* tag. The proof does not: these make the real command cite one.
  const stray = join(dir, "stray");
  const short = fix.slice(0, 7);
  for (const args of [["tag", "live-20260101-" + short, fix], ["tag", "-a", "live-test-" + short, fix, "-m", "release"],
    ["tag", "-a", "live-20260101-0000000", fix, "-m", "release"]]) {
    rmSync(stray, { recursive: true, force: true });
    execFileSync("git", ["clone", "-q", repo, stray], { stdio: "ignore" });
    execFileSync("git", args, { cwd: stray, stdio: "ignore", env: { ...process.env, GIT_COMMITTER_NAME: "Proof", GIT_COMMITTER_EMAIL: "proof@example.com",
      GIT_COMMITTER_DATE: ago(20 * HOUR).toISOString() } });
    const r = triage([merged(DIAG, fix, { source: "diagnostics" })], stray);
    assert.equal(r.after.get(DIAG).status, "released");
    r.tags = releaseTags(stray);
    r.root = stray;
    assert.match(ledgerMoves(r).unexplained[0], /not a release tag for its commit/, args.join(" "));
  }
});

test("a regression or verification does not excuse a false release", () => {
  const regressed = new Set([DIAG]);
  assert.match(forged(cite(second), { regressed }).unexplained[0], /an earlier release contains the fix/);
  assert.deepEqual(forged(() => {}, { regressed }).unexplained, []);

  // Merged to verified in one run passes through the release, so it needs the same evidence.
  const verify = e => { e.status = "verified_in_field"; e.history.push({ status: "verified_in_field", at: e.history.at(-1).at, ref: "window:a/b", by: "triage" }); };
  const verified = new Set([DIAG]);
  assert.deepEqual(forged(verify, { verified }).unexplained, []);
  assert.equal(forged(verify).unexplained.length, 1, "triage did not list it as verified");
  assert.match(forged(e => { cite(before)(e); verify(e); }, { verified }).unexplained[0], /tag does not contain the fix/);
});

test("every other move is judged as before", () => {
  const move = (from, to, sets = {}) => {
    const was = { ...merged("other"), status: from };
    return ledgerMoves({ ...real, before: ids([was]), after: to ? ids([{ ...was, status: to }]) : new Map(), ...sets }).unexplained;
  };
  const seen = { regressed: new Set(["other"]) }, verified = { verified: new Set(["other"]) };
  for (const [from, to] of [["open", "brief_written"], ["merged", "brief_written"], ["released", "brief_written"], ["verified_in_field", "open"], ["merged", "wont_fix"], ["released", "merged"]]) {
    assert.deepEqual(move(from, to), [`other: ${from} -> ${to}`]);
    assert.deepEqual(move(from, to, verified), [`other: ${from} -> ${to}`]);
    assert.deepEqual(move(from, to, seen), []);
  }
  assert.equal(move("released", "verified_in_field").length, 1);
  assert.deepEqual(move("released", "verified_in_field", verified), []);
  assert.deepEqual(move("merged", null), ["other: merged -> undefined"], "a lost entry");
  for (const from of ["open", "brief_written", "fix_pr_open", "wont_fix"])
    assert.deepEqual(move(from, "released", seen), [`other: ${from} -> released (was not merged)`]);
  assert.deepEqual(move("merged", "merged"), []);
});
