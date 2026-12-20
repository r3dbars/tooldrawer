import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { benchmarkSummary } from "../scripts/voice/qa.mjs";
import { gate, main, requiredPasses, checkLatency } from "../scripts/voice/gate.mjs";

// Offline only: Git state, file reads and the clock are injected. No receipts on disk.
const HEAD = "0123456789abcdef0123456789abcdef01234567";
const NOW = Date.parse("2026-12-14T20:00:00Z");
const pages = Array.from({ length: 100 }, (_, i) => ({ ttfb: 8 + (i % 5), dom: 60 + i, load: 90 + i, fcp: 70 + i, ready: 140 + i, interactive: 150 + i }));
const plays = Array.from({ length: 21 }, (_, i) => ({ ms: 420 + 10 * i, generation: 300 + 5 * i, compute: 210 + 3 * i, warm: i > 0 }));

function receipt(mode, patch = {}) {
  const required = requiredPasses(mode);
  return {
    mode, commit: HEAD, dirty: false, started: "2026-12-14T18:00:00.000Z", local: true,
    cached_weights_configured: true, passed: required + 3, required,
    signed_in_chatgpt: "unchecked", posthog_delivery: "unchecked", sentry_delivery: "unchecked",
    ...(mode === "bench" ? { passed: 1, latency: benchmarkSummary(pages, plays) } : {}),
    ...patch,
  };
}
const files = (patches = {}) => ["quick", "sweep", "bench"].map(mode => ({
  path: `dist/qa/voice-${mode}.json`, text: JSON.stringify(receipt(mode, patches[mode])),
}));
const check = (fs, opts = {}) => gate(fs, { head: HEAD, cleanTree: true, now: NOW, ...opts });
const fails = (result, pattern) => {
  assert.equal(result.ok, false);
  assert.ok(result.problems.some(p => pattern.test(p)), `expected ${pattern} in:\n${result.problems.join("\n")}`);
};

function cli(argv, { reads = Object.fromEntries(files().map(f => [f.path, f.text])), git = { head: HEAD, cleanTree: true } } = {}) {
  const out = [], err = [];
  const code = main(argv, {
    git: typeof git === "function" ? git : () => git,
    read: p => { if (!(p in reads)) throw Object.assign(Error("missing"), { code: "ENOENT" }); return reads[p]; },
    now: NOW, log: s => out.push(s), error: s => err.push(s),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
const paths = files().map(f => f.path);

test("one fresh quick, sweep and bench receipt for the clean HEAD passes", () => {
  const r = check(files());
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
  assert.deepEqual(r.summary.map(l => l.split(" ")[0]), ["quick", "sweep", "bench"]);
  assert.match(r.summary[2], /ready p50 \d+ \/ p95 \d+ ms, warm play p50 [\d.]+ \/ p95 [\d.]+ ms, not-warm play/);
  assert.ok(check(files().reverse()).ok, "order of paths does not matter");
});

test("required counts come from scripts/voice/qa.mjs, so a receipt under an older list fails", () => {
  const [quick, sweep, bench] = ["quick", "sweep", "bench"].map(requiredPasses);
  assert.ok(bench >= 1 && quick >= 1 && sweep > quick);
  fails(check(files({ sweep: { required: sweep - 1 } })), /sweep\): covers \d+ required passes; scripts\/voice\/qa\.mjs now requires \d+\. Rerun: npm run qa:voice$/);
  fails(check(files({ quick: { passed: quick - 1 } })), /quick\): records passed=\d+; needs a whole number of at least \d+/);
  fails(check(files({ bench: { passed: "1" } })), /bench\): records passed="1"; needs a whole number of at least 1/);
  assert.throws(() => requiredPasses("full"), /Unknown Voice QA mode/);
});

test("receipts must name the current HEAD, a clean run and a clean checkout", () => {
  fails(check(files({ quick: { commit: "f".repeat(40) } })), /quick\): was made at fffffff, but HEAD is 0123456\. Rerun: npm run qa:voice -- --quick/);
  fails(check(files({ bench: { commit: "0123456" } })), /bench\): has no full commit SHA/);
  fails(check(files({ sweep: { dirty: true } })), /sweep\): was made with uncommitted changes/);
  fails(check(files({ sweep: { dirty: undefined } })), /sweep\): has no clean-tree flag/);
  const dirty = check(files(), { cleanTree: false });
  fails(dirty, /^The working tree has uncommitted changes/);
  assert.equal(dirty.problems.length, 1);
});

test("freshness rejects old, future and missing start times, with an adjustable window", () => {
  const old = { started: "2026-12-13T12:00:00.000Z" };
  fails(check(files({ quick: old })), /quick\): started 32\.0 h ago, older than 24 h\. Rerun/);
  assert.ok(check(files({ quick: old }), { maxAgeHours: 48 }).ok);
  fails(check(files({ bench: { started: "2026-12-14T21:00:00.000Z" } })), /bench\): starts in the future/);
  assert.ok(check(files({ bench: { started: "2026-12-14T20:04:00.000Z" } })).ok, "small clock skew is tolerated");
  fails(check(files({ sweep: { started: "yesterday" } })), /sweep\): has no valid start time/);
  fails(check(files({ sweep: { started: 1765737000000 } })), /sweep\): has no valid start time/);
});

test("exactly one receipt per mode, with readable and parseable files", () => {
  const [quick, , bench] = files();
  fails(check([quick, quick, bench]), /^quick appears in 2 receipts .*Pass one each of quick, sweep and bench/);
  fails(check([quick, quick, bench]), /^No sweep receipt\. Run: npm run qa:voice$/);
  const unknown = check([quick, { path: "x.json", text: JSON.stringify({ ...receipt("quick"), mode: "full" }) }, bench]);
  fails(unknown, /^x\.json: mode is "full"; expected quick, sweep or bench$/);
  assert.ok(!unknown.problems.some(p => /^No /.test(p)), "an unreadable mode is not also reported as missing");
  fails(check([quick, { path: "gone.json", error: Object.assign(Error("x"), { code: "ENOENT" }) }, bench]), /^gone\.json: cannot be read \(ENOENT\)$/);
  fails(check([quick, { path: "half.json", text: '{"mode":' }, bench]), /^half\.json: is not valid JSON$/);
  fails(check([quick, { path: "list.json", text: "[]" }, bench]), /^list\.json: is not a voice-qa receipt object$/);
});

test("a receipt can never vouch for signed-in ChatGPT, vendor delivery or a deployment", () => {
  fails(check(files({ sweep: { signed_in_chatgpt: "passed" } })), /sweep\): says signed_in_chatgpt is "passed"; a local receipt cannot vouch for that/);
  fails(check(files({ quick: { posthog_delivery: true } })), /says posthog_delivery is true/);
  fails(check(files({ bench: { sentry_delivery: undefined } })), /says sentry_delivery is undefined/);
  fails(check(files({ quick: { local: false } })), /quick\): is not marked local/);
  for (const r of [cli(paths), cli([...paths, "--max-age-hours", "1"])]) {
    const text = r.out + r.err;
    assert.match(text, /Not checked: signed-in ChatGPT, PostHog delivery, Sentry delivery, deployment\.$/);
    assert.doesNotMatch(text.replace(/Not checked:.*$/m, ""), /signed[- ]in|deploy|posthog|sentry|release/i);
  }
});

test("bench latency must have the benchmark's sample counts and sane, ordered ms ranks", () => {
  const good = benchmarkSummary(pages, plays);
  assert.deepEqual(checkLatency(good), []);
  const edit = fn => { const l = structuredClone(good); fn(l); return checkLatency(l); };
  const has = (problems, pattern) => assert.ok(problems.some(p => pattern.test(p)), `expected ${pattern} in:\n${problems.join("\n")}`);
  has(checkLatency(undefined), /no latency summary/);
  has(edit(l => { l.unit = "s"; }), /unit is "s", not "ms"/);
  has(edit(l => { l.method = "mean"; }), /method is "mean"/);
  has(edit(l => { delete l.navigation.fcp; }), /navigation\.fcp is missing/);
  has(edit(l => { l.navigation.ready.n = 99; }), /navigation\.ready has 99 samples; the benchmark records 100/);
  has(edit(l => { l.navigation.ready.p99_is_max = true; }), /navigation\.ready p99_is_max must be false for 100 samples/);
  has(edit(l => { l.navigation.dom.p90 = l.navigation.dom.p50 - 1; }), /navigation\.dom p90 \([\d.]+ ms\) is below p50/);
  has(edit(l => { l.warm.ms.max = 2_000_000; }), /warm\.ms max must be 0–600000 ms/);
  has(edit(l => { l.warm.generation.p95 = null; }), /warm\.generation p95 must be/);
  has(edit(l => { l.not_warm.compute.p50 = 0; }), /not_warm\.compute p50 is 0 ms/);
  has(edit(l => { l.warm.compute.n = 19; }), /warm\.compute has 19 samples; the benchmark records 20/);
  has(edit(l => { l.not_warm = null; }), /warm and not_warm plays total 20; the benchmark records 21/);
  has(edit(l => { l.warm = "fast"; }), /latency\.warm must be null or a summary/);
  has(edit(l => { l.navigation.interactive = { ...l.navigation.ready, n: 3 }; }), /navigation\.interactive has 3 samples/);
  fails(check(files({ bench: { latency: undefined } })), /bench\): latency: has no latency summary/);
  fails(check(files({ quick: { latency: good } })), /quick\): carries latency, which only the bench run records/);
});

test("CLI reports every problem with its file, exits 1 on failure and 2 on usage errors", () => {
  const ok = cli(paths);
  assert.equal(ok.code, 0);
  assert.match(ok.out, /^Voice gate passed for 0123456 \(clean tree\)\.\n  quick /);

  const reads = Object.fromEntries(files({ quick: { dirty: true }, bench: { commit: "e".repeat(40) } }).map(f => [f.path, f.text]));
  const bad = cli([paths[0], paths[1], paths[2]], { reads });
  assert.equal(bad.code, 1);
  assert.match(bad.err, /^Voice gate failed for 0123456: 2 problems\.\n  - dist\/qa\/voice-quick\.json \(quick\): was made with uncommitted changes/);
  assert.match(bad.err, /  - dist\/qa\/voice-bench\.json \(bench\): was made at eeeeeee/);
  assert.equal(cli([paths[0], paths[1], "nope.json"]).code, 1);

  const untouched = () => { throw Error("Git must not be read on a usage error"); };
  for (const argv of [[], paths.slice(0, 2), [...paths, "x.json"], [...paths, "--max-age-hours"],
    [...paths, "--max-age-hours", "-1"], [...paths, "--max-age-hours=soon"], [...paths, "--force"]]) {
    const r = cli(argv, { git: untouched });
    assert.equal(r.code, 2, argv.join(" "));
    assert.match(r.err, /Usage: node scripts\/voice\/gate\.mjs/);
  }
  assert.equal(cli([...paths, "--max-age-hours=48"]).code, 0);
  assert.equal(cli(["--help"], { git: untouched }).code, 0);

  const noGit = cli(paths, { git: () => { throw Object.assign(Error("x"), { stderr: "fatal: not a git repository" }); } });
  assert.equal(noGit.code, 1);
  assert.match(noGit.err, /cannot read Git HEAD and status \(fatal: not a git repository\)/);
});

test("the script runs as a CLI and stops on usage before touching Git", () => {
  const script = fileURLToPath(new URL("../scripts/voice/gate.mjs", import.meta.url));
  const r = spawnSync(process.execPath, [script, "only-one.json"], { encoding: "utf8", env: { ...process.env, PATH: "" } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Expected 3 receipt paths, got 1\./);
});

test("the score collector never imports the Voice sweep script it is loaded from", async () => {
  // scripts/voice/qa.mjs imports the collector while it runs. If the collector's static imports
  // lead back to it, the sweep never settles and exits with code 13.
  const { readFileSync } = await import("node:fs");
  const { dirname, resolve } = await import("node:path");
  const root = fileURLToPath(new URL("../", import.meta.url));
  const seen = new Set();
  const walk = file => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, spec] of readFileSync(file, "utf8").matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"(\.{1,2}\/[^"]+)"/gm)) {
      walk(resolve(dirname(file), spec));
    }
  };
  walk(resolve(root, "scripts/loop/collect.mjs"));
  walk(resolve(root, "scripts/loop/gate-scores.mjs"));
  walk(resolve(root, "scripts/loop/contracts.mjs"));
  assert.ok(seen.has(resolve(root, "scripts/voice/gate.mjs")), "walk reaches the gate");
  assert.equal(seen.has(resolve(root, "scripts/voice/qa.mjs")), false);
});

test("the Voice sweep starts, loads its score collector and reports a failed browser run", async () => {
  // Runs the real script with a stand-in npm that fails at once, so no browser starts.
  // An import cycle back to the script exits with code 13; a missing name throws.
  const { mkdtempSync, writeFileSync, chmodSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = mkdtempSync(join(tmpdir(), "voice-qa-"));
  try {
    const bin = join(home, "bin");
    (await import("node:fs")).mkdirSync(bin);
    writeFileSync(join(bin, "npm"), "#!/bin/sh\nexit 3\n");
    chmodSync(join(bin, "npm"), 0o755);
    const script = fileURLToPath(new URL("../scripts/voice/qa.mjs", import.meta.url));
    const run = spawnSync(process.execPath, [script, "--quick"], {
      cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8", timeout: 60_000,
      env: { ...process.env, PATH: bin + ":" + process.env.PATH, QA_PORT: "1",
        TOOLDRAWER_SCORES_DIR: join(home, "scores"), TOOLDRAWER_LOOP_HOME: join(home, "loop") },
    });
    assert.doesNotMatch(run.stderr, /ReferenceError|unsettled top-level await/);
    assert.equal(run.status, 3, run.stderr);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
