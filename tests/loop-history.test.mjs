import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { loopTemp } from "./loop-temp.mjs";
import { score, appendScores } from "../scripts/loop/contracts.mjs";
import { loadScores, saveScores, saveFromDist, saveMerged, resolveBaseline, checkBaseline, trend, formatTrend, storeDir,
  canonical, storedCommits, main } from "../scripts/loop/history.mjs";

const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40), D = "d".repeat(40);
const dirs = () => { const root = loopTemp("loop-history-"); return { dist: join(root, "dist"), store: join(root, "store"), root }; };
const rec = (commit, value, extra = {}) => score({ check: "discovery", metric: "top1_rate", value, unit: "ratio", better: "higher",
  threshold: { op: ">=", value: 0.9 }, at: extra.at || "2026-12-18T10:00:00.000Z", git: { commit, dirty: !!extra.dirty },
  tool: extra.tool ?? null, host: extra.host });

// A fake git: history is newest first, tags map name -> {commit, created}; origin/main merge base optional.
function fakeGit({ head = A, history = [A, B, C, D], tags = {}, mergeBase = D, refs = {} } = {}) {
  return (...args) => {
    const [cmd] = args;
    if (cmd === "rev-parse" && args[1] === "HEAD") return head;
    if (cmd === "rev-parse" && args[1] === "--verify") {
      const ref = args[3].replace(/\^\{commit\}$/, "");
      if (refs[ref]) return refs[ref];
      if (tags[ref]) return tags[ref].commit;
      throw Error("bad ref");
    }
    if (cmd === "tag") return Object.entries(tags).sort((x, y) => y[1].created - x[1].created).map(([t]) => t).join("\n");
    if (cmd === "rev-list" && args[1] === "-n") return tags[args[3]].commit;
    if (cmd === "rev-list") return history.slice(0, Number(args[1].split("=")[1])).join("\n");
    if (cmd === "merge-base") { if (!mergeBase) throw Error("no base"); return mergeBase; }
    throw Error("unexpected git " + args.join(" "));
  };
}

test("store path honors TOOLDRAWER_LOOP_HOME", () => {
  assert.equal(storeDir({ TOOLDRAWER_LOOP_HOME: "/x/loop" }), join("/x/loop", "scores"));
  assert.ok(storeDir({}).endsWith(join(".local", "share", "tooldrawer-loop", "scores")));
});

test("save is append-only and drops identical records", () => {
  const { store } = dirs();
  const r1 = rec(A, 0.93), r2 = rec(A, 0.95, { at: "2026-12-18T11:00:00.000Z" });
  assert.deepEqual(saveScores([r1, r2, r1], { store }).added, 2);
  const again = saveScores([{ ...r1 }, r2, rec(B, 0.9)], { store });
  assert.equal(again.added, 1);
  assert.equal(again.kept, 2);
  assert.equal(readFileSync(join(store, A + ".jsonl"), "utf8").trim().split("\n").length, 2);
  // Key order does not matter for identity.
  const reordered = Object.fromEntries(Object.entries(r1).reverse());
  assert.equal(canonical(reordered), canonical(r1));
  assert.equal(saveScores([reordered], { store }).added, 0);
  assert.deepEqual(storedCommits({ store }).map(c => c.records).sort(), [1, 2]);
});

test("save skips records without a real commit and rejects invalid ones", () => {
  const { store } = dirs();
  const r = saveScores([rec("0000000", 1)], { store });
  assert.equal(r.ignored, 1);
  assert.equal(existsSync(store), false);
  assert.throws(() => saveScores([{ ...rec(A, 1), metric: "Free text here" }], { store }));
});

test("loadScores merges dist and store, short and full shas, without duplicates", () => {
  const { dist, store } = dirs();
  const r1 = rec(A, 0.93), r2 = rec(A, 0.8, { tool: "voice" });
  appendScores([r1, r2], { dir: dist });
  saveScores([r1], { store });
  assert.equal(loadScores(A, { dist, store }).length, 2);
  assert.equal(loadScores(A.slice(0, 7), { dist, store }).length, 2);
  const short = rec(B.slice(0, 7), 0.5);
  appendScores([short], { dir: dist });
  assert.equal(loadScores(B, { dist, store }).length, 1);
  assert.deepEqual(loadScores(C, { dist, store }), []);
  assert.deepEqual(loadScores("not-a-sha", { dist, store }), []);
});

test("a clean record filed under another commit cannot qualify that commit or a merge", () => {
  for (const misplaced of ["dist", "store"]) {
    const paths = dirs(), dir = paths[misplaced];
    const file = appendScores([rec(B, 1)], { dir });
    renameSync(file, join(dir, A + ".jsonl"));
    assert.throws(() => loadScores(A, paths), /commit.*file/);
    assert.throws(() => saveMerged(C, { ...paths, trees: ids => new Map(ids.map(id => [id, "tree"])) }), /commit.*file/);
    assert.deepEqual(loadScores(C, paths), []);
    if (misplaced === "dist") assert.throws(() => saveFromDist(null, paths), /commit.*file/);
  }
});

test("an unknown merge tree cannot borrow clean scores, even from another unknown tree", () => {
  const paths = dirs();
  saveScores([rec(B, 1)], paths);
  const result = saveMerged(A, { ...paths, trees: () => new Map() });
  assert.equal(result.ok, false);
  assert.deepEqual(result.from, []);
  assert.equal(result.added, 0);
  assert.deepEqual(loadScores(A, paths), []);
});

test("a verified short name cannot lend records from a different tree sharing its prefix", () => {
  const paths = dirs(), short = B.slice(0, 7);
  saveScores([rec(short, 0.93), rec(B, 1)], paths);
  const trees = ids => new Map(ids.map(id => [id, id === B ? "different" : "same"]));
  assert.equal(saveMerged(A, { ...paths, trees }).ok, true);
  assert.deepEqual(loadScores(A, paths).map(r => r.value), [0.93]);
});

test("saveFromDist copies one commit or all and survives a dist wipe", () => {
  const { dist, store, root } = dirs();
  appendScores([rec(A, 0.93)], { dir: dist });
  appendScores([rec(B, 0.91)], { dir: dist });
  assert.equal(saveFromDist(A, { dist, store }).added, 1);
  assert.equal(saveFromDist(null, { dist, store }).added, 1);
  assert.equal(saveFromDist(null, { dist, store }).added, 0);
  const wiped = join(root, "empty");
  assert.equal(loadScores(B, { dist: wiped, store }).length, 1);
  assert.equal(saveFromDist(C, { dist, store }).found, 0);
});

test("baseline prefers the newest release tag that is not HEAD", () => {
  const tags = { "live-20261217-ccccccc": { commit: C, created: 1 }, "live-20261218-aaaaaaa": { commit: A, created: 2 } };
  const b = resolveBaseline({ git: fakeGit({ tags }) });
  assert.deepEqual([b.commit, b.ref, b.source], [C, "live-20261217-ccccccc", "release-tag"]);
});

test("baseline falls back to the origin/main merge base, then fails loudly", () => {
  assert.deepEqual(resolveBaseline({ git: fakeGit() }).source, "merge-base");
  assert.equal(resolveBaseline({ git: fakeGit() }).commit, D);
  assert.throws(() => resolveBaseline({ git: fakeGit({ mergeBase: null }) }), /No baseline/);
});

test("baseline override takes a sha or tag and rejects unknown refs", () => {
  const git = fakeGit({ tags: { "live-20261216-bbbbbbb": { commit: B, created: 1 } }, refs: { [C.slice(0, 7)]: C } });
  assert.equal(resolveBaseline({ git, override: "live-20261216-bbbbbbb" }).commit, B);
  assert.equal(resolveBaseline({ git, override: C.slice(0, 7) }).source, "override");
  assert.throws(() => resolveBaseline({ git, override: "nope" }), /Unknown baseline/);
});

test("a baseline with no stored scores is not ok and the CLI exits non-zero", () => {
  const { dist, store, root } = dirs();
  const git = fakeGit();
  assert.equal(checkBaseline({ git, dist, store }).ok, false);
  const out = [], err = [];
  const env = { TOOLDRAWER_LOOP_HOME: root };
  assert.equal(main(["baseline", "--json"], { git, env, out: s => out.push(s), err: s => err.push(s) }), 1);
  assert.equal(JSON.parse(out[0]).ok, false);
  out.length = 0;
  assert.equal(main(["baseline"], { git, env, out: s => out.push(s) }), 1);
  assert.match(out[0], /no stored scores.*Not a pass/);

  saveScores([rec(D, 0.92), rec(D, 0.9, { dirty: true, at: "2026-12-18T12:00:00.000Z" })], { store: storeDir(env) });
  const b = checkBaseline({ git, dist, store: storeDir(env) });
  assert.deepEqual([b.ok, b.records, b.clean, b.dirty, b.checks], [true, 2, 1, 1, ["discovery"]]);
  out.length = 0;
  assert.equal(main(["baseline"], { git, env, out: s => out.push(s) }), 0);
  assert.match(out[0], /Baseline ddddddd \(merge-base: origin\/main\): 2 stored scores/);
});

test("trend lists the newest commits with data, latest run per tool and host, with change", () => {
  const { dist, store } = dirs();
  saveScores([
    rec(A, 0.95), rec(A, 0.97, { at: "2026-12-18T09:00:00.000Z" }), // older run at A is ignored for the value
    rec(A, 0.7, { tool: "voice" }),
    rec(C, 0.9), rec(C, 0.6, { tool: "voice" }),
    rec(D, 0.8),
    score({ check: "discovery", metric: "p95_ms", value: 120, unit: "ms", git: { commit: A, dirty: false } }),
  ], { store });
  const git = fakeGit();
  const t = trend({ check: "discovery", metric: "top1_rate", last: 2, git, dist, store });
  assert.equal(t.commits, 2);
  assert.deepEqual(t.rows.map(r => [r.commit, r.tool, r.value, r.runs]), [[A, null, 0.95, 2], [A, "voice", 0.7, 1], [C, null, 0.9, 1], [C, "voice", 0.6, 1]]);
  assert.ok(Math.abs(t.rows[0].change - 0.05) < 1e-9);
  assert.ok(Math.abs(t.rows[1].change - 0.1) < 1e-9);
  assert.equal(t.rows[2].change, null); // D is outside the window
  const voice = trend({ check: "discovery", metric: "top1_rate", tool: "voice", git, dist, store });
  assert.deepEqual(voice.rows.map(r => r.commit), [A, C]);
  const text = formatTrend(t);
  assert.match(text, /discovery top1_rate \(newest first, 2 commits\)/);
  assert.match(text, /aaaaaaa\s+-\s+\S+\s+0\.95 ratio\s+\+0\.05\s+pass/);
  assert.match(formatTrend(trend({ check: "nope", metric: "x", git, dist, store })), /No stored scores/);
});

test("CLI trend and save speak JSON and reject bad input", () => {
  const { dist, root } = dirs();
  const env = { TOOLDRAWER_LOOP_HOME: root };
  appendScores([rec(A, 0.93)], { dir: dist });
  const git = fakeGit();
  const out = [], err = [];
  const io = { git, env, out: s => out.push(s), err: s => err.push(s) };
  assert.equal(main(["save", "--dist", dist, "--json"], io), 0);
  assert.equal(JSON.parse(out.pop()).added, 1);
  assert.equal(main(["save", C, "--dist", dist], io), 1);
  assert.match(out.pop(), /Nothing saved/);
  assert.equal(main(["trend", "discovery", "top1_rate", "--json", "--dist", dist], io), 0);
  assert.equal(JSON.parse(out.pop()).rows[0].value, 0.93);
  assert.equal(main(["trend", "discovery"], io), 2);
  assert.equal(main(["trend", "discovery", "top1_rate", "--last", "0"], io), 2);
  assert.equal(main(["--bogus"], io), 2);
  assert.equal(main([], io), 2);
  assert.equal(main(["list", "--json"], io), 0);
  assert.equal(JSON.parse(out.pop()).commits[0].commit, A);
});
