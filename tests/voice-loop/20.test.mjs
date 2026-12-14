import test from "node:test";
import assert from "node:assert/strict";
import { benchmarkSummary } from "../../scripts/voice-qa.mjs";
import { gate, main, requiredPasses } from "../../scripts/voice-gate.mjs";

// Synthetic receipts only. Git state, file reads and the clock are injected.
const HEAD = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const OLD = "9c1f0e2d3b4a59687766554433221100ffeeddcc";
const NOW = Date.parse("2026-12-14T20:00:00Z");
const MODES = ["quick", "sweep", "bench"];
const RERUN = { quick: "npm run qa:voice -- --quick", sweep: "npm run qa:voice", bench: "npm run qa:voice -- --bench" };
const LIVE = ["signed_in_chatgpt", "posthog_delivery", "sentry_delivery"];
const DISCLAIMER = "Local browser evidence only. Not checked: signed-in ChatGPT, PostHog delivery, Sentry delivery, deployment.";

const pages = Array.from({ length: 100 }, (_, i) => ({ ttfb: 9 + (i % 4), dom: 50 + i, load: 80 + i, fcp: 60 + i, ready: 130 + i, interactive: 140 + i }));
const plays = Array.from({ length: 21 }, (_, i) => ({ ms: 400 + 7 * i, generation: 280 + 4 * i, compute: 200 + 2 * i, warm: i % 3 !== 0 }));
const LATENCY = benchmarkSummary(pages, plays);

function receipt(mode, patch = {}) {
  const required = requiredPasses(mode);
  return {
    mode, commit: HEAD, dirty: false, started: "2026-12-14T17:30:00.000Z", local: true,
    cached_weights_configured: false, passed: required, required,
    signed_in_chatgpt: "unchecked", posthog_delivery: "unchecked", sentry_delivery: "unchecked",
    ...(mode === "bench" ? { latency: LATENCY } : {}),
    ...patch,
  };
}
const file = (mode, patch, path = `dist/qa/voice-${mode}.json`) => ({ path, text: JSON.stringify(receipt(mode, patch)) });
const files = (patches = {}) => MODES.map(m => file(m, patches[m]));
const run = (fs, opts = {}) => gate(fs, { head: HEAD, cleanTree: true, now: NOW, ...opts });
const fails = (result, pattern) => {
  assert.equal(result.ok, false, "gate must not pass");
  assert.ok(result.problems.some(p => pattern.test(p)), `expected ${pattern} in:\n${result.problems.join("\n")}`);
};

function cli(receipts, git) {
  const reads = Object.fromEntries(receipts.map(f => [f.path, f.text]));
  const out = [], err = [];
  const code = main(receipts.map(f => f.path), {
    git: () => git, read: p => reads[p], now: NOW, log: s => out.push(s), error: s => err.push(s),
  });
  return { code, out: out.join("\n"), err: err.join("\n"), all: [...out, ...err].join("\n") };
}

test("receipts from mixed commits fail even when each is fresh, clean and fully passing", () => {
  assert.deepEqual(run(files()).problems, [], "baseline: three receipts for the clean HEAD pass");

  const mixed = run(files({ sweep: { commit: OLD } }));
  assert.deepEqual(mixed.problems, [`dist/qa/voice-sweep.json (sweep): was made at 9c1f0e2, but HEAD is 4b825dc. Rerun: ${RERUN.sweep}`]);

  // Agreeing with each other is not agreeing with HEAD.
  const allOld = run(files({ quick: { commit: OLD }, sweep: { commit: OLD }, bench: { commit: OLD } }));
  assert.equal(allOld.ok, false);
  assert.deepEqual(allOld.problems, MODES.map(m => `dist/qa/voice-${m}.json (${m}): was made at 9c1f0e2, but HEAD is 4b825dc. Rerun: ${RERUN[m]}`));

  // A good receipt alongside a stale one for the same mode does not let the gate pick the good one.
  const both = run([file("quick"), file("sweep"), file("sweep", { commit: OLD }, "old/voice-sweep.json"), file("bench")]);
  fails(both, /^sweep appears in 2 receipts \(dist\/qa\/voice-sweep\.json, old\/voice-sweep\.json\)/);
  fails(both, /^old\/voice-sweep\.json \(sweep\): was made at 9c1f0e2/);
  assert.ok(!both.problems.some(p => /^No sweep/.test(p)));

  // HEAD spelled any other way is not HEAD.
  for (const commit of [HEAD.toUpperCase(), HEAD + "\n", " " + HEAD, HEAD.slice(0, 12), HEAD + "0", `refs/heads/dev@${HEAD}`]) {
    fails(run(files({ bench: { commit } })), /^dist\/qa\/voice-bench\.json \(bench\): has no full commit SHA\. Rerun: npm run qa:voice -- --bench$/);
  }

  // The same file passed three times is one receipt, not three modes.
  const same = cli([file("quick"), file("quick"), file("quick")], { head: HEAD, cleanTree: true });
  assert.equal(same.code, 1);
  assert.match(same.err, /quick appears in 3 receipts/);
});

test("dirty builds fail closed, whatever the receipt or the caller leaves out", () => {
  const tree = run(files(), { cleanTree: false });
  assert.deepEqual(tree.problems, ["The working tree has uncommitted changes, so receipts for HEAD do not describe it. Commit or stash, then rerun Voice QA."]);

  // A caller that forgets the Git state must not get a pass.
  fails(gate(files(), { head: HEAD, now: NOW }), /^The working tree has uncommitted changes/);
  const headless = gate(files(), { cleanTree: true, now: NOW });
  assert.equal(headless.ok, false);
  assert.equal(headless.problems.filter(p => /\): was made at 4b825dc, but HEAD is /.test(p)).length, 3);

  fails(run(files({ quick: { dirty: true } })), /^dist\/qa\/voice-quick\.json \(quick\): was made with uncommitted changes\. Rerun: npm run qa:voice -- --quick$/);
  for (const dirty of ["false", 0, null, "", "no", [], {}]) {
    fails(run(files({ sweep: { dirty } })), /^dist\/qa\/voice-sweep\.json \(sweep\): has no clean-tree flag\. Rerun: npm run qa:voice$/);
  }

  const both = run(files({ bench: { dirty: true } }), { cleanTree: false });
  assert.equal(both.problems.length, 2);

  const r = cli(files(), { head: HEAD, cleanTree: false });
  assert.equal(r.code, 1);
  assert.equal(r.out, "");
  assert.match(r.err, /^Voice gate failed for 4b825dc: 1 problem\.\n  - The working tree has uncommitted changes/);
  assert.doesNotMatch(r.all, /passed for|clean tree\)/);
  assert.ok(r.err.endsWith(DISCLAIMER));
});

test("fabricated live proof never passes and never reads back as evidence", () => {
  const forged = ["passed", "verified", "ok", "Unchecked", "unchecked ", "UNCHECKED", "", null, true, false, 1, { status: "unchecked" }, ["unchecked"]];
  for (const key of LIVE) for (const mode of MODES) for (const value of forged) {
    const r = run(files({ [mode]: { [key]: value } }));
    fails(r, new RegExp(`^dist/qa/voice-${mode}\\.json \\(${mode}\\): says ${key} is .*a local receipt cannot vouch for that`));
  }
  for (const key of LIVE) {
    const text = JSON.stringify(receipt("quick")).replace(`"${key}":"unchecked",`, "").replace(`,"${key}":"unchecked"`, "");
    assert.doesNotMatch(text, new RegExp(key));
    fails(run([{ path: "dropped.json", text }, file("sweep"), file("bench")]), new RegExp(`^dropped\\.json \\(quick\\): says ${key} is undefined`));
  }
  for (const local of ["true", 1, null, false]) fails(run(files({ sweep: { local } })), /\(sweep\): is not marked local/);
  {
    const { local, ...rest } = receipt("bench");
    assert.equal(local, true);
    fails(run([file("quick"), file("sweep"), { path: "b.json", text: JSON.stringify(rest) }]), /^b\.json \(bench\): is not marked local/);
  }

  // A receipt dressed up as a full live run reports every forged field, not just the first.
  const live = run(files({ sweep: { local: false, signed_in_chatgpt: "passed", posthog_delivery: "delivered", sentry_delivery: "delivered" } }));
  assert.equal(live.problems.length, 4);
  const failed = cli(files({ sweep: { signed_in_chatgpt: "passed" } }), { head: HEAD, cleanTree: true });
  assert.equal(failed.code, 1);
  assert.doesNotMatch(failed.all, /Voice gate passed/);
  assert.ok(failed.err.endsWith(DISCLAIMER));

  // Extra claims the gate does not know about are never echoed as evidence, and the pass stays local-only.
  const claims = { deployment: "verified-ZQX", chatgpt_session: "live-ZQX", release: "ZQX-prod", posthog_events: "ZQX" };
  const extra = cli(files({ quick: claims, sweep: claims, bench: claims }), { head: HEAD, cleanTree: true });
  assert.doesNotMatch(extra.all, /ZQX|verified|chatgpt_session|posthog_events/);
  assert.ok(extra.all.endsWith(DISCLAIMER));
  if (extra.code === 0) assert.equal(extra.out.split("\n").at(-1), DISCLAIMER);
});
