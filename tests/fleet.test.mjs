import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { ARCHIVE_PATHS, gpuLaunchOptions, plan, playwrightArgs, score, suites, validateReceipt, selection } from "../scripts/fleet/plan.mjs";

function report(names, backend) {
  const attachments = backend
    ? [
        {
          name: "inference.json",
          body: Buffer.from(JSON.stringify({ backend, audio: { ok: true } })).toString("base64"),
        },
      ]
    : [];
  return {
    errors: [],
    stats: { expected: names.length, skipped: 0, unexpected: 0, flaky: 0 },
    suites: [
      {
        specs: names.map((name) => ({
          title: name,
          file: name + ".spec.mjs",
          tests: [{ status: "expected", results: [{ status: "passed", attachments }] }],
        })),
      },
    ],
  };
}

test("fleet starts locally and accepts bounded reproducible runs", () => {
  assert.deepEqual(plan([]).targets, ["local"]);
  assert.equal(plan([]).suite, "quick");
  const p = plan(["audio", "local", "qa-box", "--seed", "0", "--workers", "3", "--repeat", "4"]);
  assert.deepEqual(p.targets, ["local", "qa-box"]);
  assert.equal(p.seed, 0);
  assert.equal(p.repeat, 4);
  assert.ok(playwrightArgs(p).includes("--workers=3"));
  assert.ok(playwrightArgs(plan(["hosts"])).includes("--grep"));
});

test("fleet rejects shell syntax, ambiguous targets, unknown jobs and runaway bounds", () => {
  for (const arg of ["a;id", "../dist", "--help", "a/b", "a b", "-oProxyCommand=x", "a\nb", "user@host"])
    assert.throws(() => plan(["quick", arg]));
  for (const args of [
    ["quick", "local", "local"],
    ["constructor"],
    ["--seed", "4294967296"],
    ["--workers", "9"],
    ["--repeat", "0"],
    ["--headed=true"],
  ])
    assert.throws(() => plan(args));
});

test("fleet cannot pass a partial, skipped, flaky or failed sweep", () => {
  const r = report(suites.quick);
  assert.equal(score(r, 0, "quick").status, "passed");
  assert.equal(score(r, 1, "quick").status, "failed");
  for (const stat of ["unexpected", "flaky", "skipped"]) {
    const changed = structuredClone(r);
    changed.stats[stat] = 1;
    assert.equal(score(changed, 0, "quick").status, "failed");
  }
  assert.equal(score(report(suites.quick.slice(1)), 0, "quick").status, "failed");
  assert.equal(score(report([]), 0, "quick").status, "failed");
  const runs = r.suites[0].specs[0].tests[0].results;
  runs.unshift({ status: "failed" });
  assert.equal(score(r, 0, "quick").status, "failed");
  assert.throws(() => score({ ...r, errors: [{}] }, 0, "quick"));
});

test("CPU fallback cannot count as GPU inference and simulated hosts require both clients", () => {
  assert.equal(score(report(suites.gpu, "wasm"), 0, "gpu").status, "failed");
  assert.equal(score(report(suites.gpu), 0, "gpu").status, "failed");
  assert.equal(score(report(suites.gpu, "webgpu"), 0, "gpu").status, "passed");
  assert.equal(score(report(suites.audio, "wasm"), 0, "audio").status, "passed");
  assert.equal(score(report(suites.hosts), 0, "hosts").status, "failed");
});

test("different sources, duplicate seeds and partial or software-only GPU runs never pass", () => {
  const job = { id: "a", selection: "plan", source: "fixture", seed: 4294967295, repeat: 2, suite: "gpu" };
  const run = {
    selection: "plan",
    status: "passed",
    total: 1,
    passed: 1,
    failed: [],
    missing: [],
    inference: { backend: "webgpu", audio: { ok: true } },
  };
  const r = {
    ...job,
    status: "passed",
    hardware: { os: "linux", adapter: { fallback: false } },
    runs: [
      { ...run, seed: 4294967295 },
      { ...run, seed: 0 },
    ],
  };
  assert.equal(validateReceipt(job, r, 0).status, "passed");
  for (const wrong of [
    { source: "other" },
    { id: "b" },
    { runs: [] },
    { runs: [r.runs[0], r.runs[0]] },
    { hardware: { os: "linux", adapter: { fallback: true } } },
    { hardware: { os: "linux", adapter: { fallback: false, description: "SwiftShader Device" } } },
    { hardware: { os: "linux", adapter: { fallback: false, vendor: "mesa", description: "llvmpipe (LLVM 19)" } } },
    { hardware: { os: "linux", adapter: { fallback: true, vendor: "mesa", architecture: "software" } } },
    { hardware: { os: "linux", adapter: { fallback: false, vendor: "google", architecture: "software" } } },
  ])
    assert.throws(() => validateReceipt(job, { ...r, ...wrong }, 0));
  assert.throws(() => validateReceipt(job, r, 1));
  // Asahi Linux: an Apple GPU through Mesa reports device ID 0, which Chrome labels "software".
  const asahi = { fallback: false, vendor: "mesa", architecture: "software", description: "" };
  assert.equal(validateReceipt(job, { ...r, hardware: { os: "linux", adapter: asahi } }, 0).status, "passed");
});

test("the worker's GPU probe launches Chrome like the GPU suite", () => {
  const linux = gpuLaunchOptions("linux");
  assert.equal(linux.headless, false);
  assert.ok(linux.args.includes("--enable-features=Vulkan"));
  assert.ok(!gpuLaunchOptions("darwin").args.some((a) => a.includes("Vulkan")));
});

test("selection tolerates reordering but catches missing, replaced and duplicated cases", () => {
  const item = (id) => ({ id, tests: [{ projectId: "p" }] });
  const digest = (...ids) => selection({ suites: [{ specs: ids.map(item) }] });
  assert.equal(digest("a", "b"), digest("b", "a"));
  for (const ids of [["a"], ["a", "a"], ["a", "b", "b"], ["a", "c"]])
    assert.notEqual(digest("a", "b"), digest(...ids));
  assert.throws(() => digest());
});

test("passing audio, stress and sweep receipts must include the verified inference", () => {
  for (const suite of ["audio", "stress", "sweep"]) {
    const job = { suite, selection: "tests", seed: 1, repeat: 1 };
    const run = { seed: 1, selection: "tests", status: "passed", total: 1, passed: 1, failed: [], missing: [] };
    const check = inference => validateReceipt(job, {
      ...job, status: "passed", hardware: { os: "linux" }, runs: [{ ...run, inference }],
    }, 0);
    assert.throws(() => check(), /verified audio/);
    assert.throws(() => check({ backend: "wasm", audio: { ok: false } }), /verified audio/);
    assert.equal(check({ backend: "wasm", audio: { ok: true } }).status, "passed");
  }
});

test("each fleet host gets the job's QA run with its own suffix, and receipts must match it", async () => {
  const { hostQaRun } = await import("../scripts/fleet/plan.mjs");
  assert.equal(hostQaRun("a1b2c3d4e5", "m5-mini.local"), "a1b2c3d4e5-m5minilocal");
  assert.equal(hostQaRun("a1b2c3d4e5", "local"), "a1b2c3d4e5-local");
  assert.equal(hostQaRun("a1b2c3d4e5", "_", 3), "a1b2c3d4e5-host3");
  const job = { id: "x", qa_run: "a1b2c3d4e5", suite: "quick" };
  const blocked = { ...job, status: "blocked", runs: [], hardware: { os: "linux" } };
  assert.equal(validateReceipt(job, { ...blocked, host_qa_run: "a1b2c3d4e5-m1" }, 1).status, "blocked");
  assert.throws(() => validateReceipt(job, { ...blocked, host_qa_run: "zzzzzzzzzz-m1" }, 1), /different QA run/);
  assert.throws(() => validateReceipt(job, { ...blocked, host_qa_run: "a1b2c3d4e5; rm" }, 1), /different QA run/);
  assert.throws(() => validateReceipt(job, { ...blocked, qa_run: "zzzzzzzzzz" }, 1), /different inputs/);
});

test("fleet archive includes what a host starts and every relative module its tests and runners import", () => {
  const root = process.cwd();
  const tracked = new Set(execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean));
  const included = new Set(
    execFileSync("git", ["ls-files", "-z", "--", ...ARCHIVE_PATHS], { encoding: "utf8" })
      .split("\0")
      .filter(Boolean),
  );
  for (const name of ["plan", "run", "worker"]) included.add(`scripts/fleet/${name}.mjs`);
  // A host starts its own local site: every script `npm run dev` runs, and the Worker's guard.
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
  const run = name => [...scripts[name].matchAll(/npm run ([\w:-]+)|(scripts\/\S+\.mjs)/g)].flatMap(m => (m[1] ? run(m[1]) : m[2]));
  const started = [...run("dev"), readFileSync("wrangler.toml", "utf8").match(/^command = "node (\S+)"$/m)[1]];
  const missing = started.filter(file => !included.has(file)).map(file => `${file} (run by npm run dev)`);
  const visited = new Set();
  const queue = [...started, ...included].filter(
    (f) => (f.startsWith("tests/qa/") || f.startsWith("scripts/fleet/") || started.includes(f)) && /\.(m?js|cjs)$/.test(f),
  );
  const re = /(?:import|export)\s+(?:[^"';]*?\s+from\s+)?["'](\.[^"']+)["']|import\s*\(\s*["'](\.[^"']+)["']\s*\)/g;
  while (queue.length) {
    const file = queue.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    const abs = resolve(root, file);
    if (!existsSync(abs) || !statSync(abs).isFile()) continue;
    for (const m of readFileSync(abs, "utf8").matchAll(re)) {
      const spec = m[1] || m[2];
      let target = resolve(dirname(abs), spec);
      if (!existsSync(target) && existsSync(target + ".mjs")) target += ".mjs";
      if (!existsSync(target) && existsSync(target + ".js")) target += ".js";
      if (existsSync(target) && statSync(target).isDirectory() && existsSync(target + "/index.js")) target += "/index.js";
      if (existsSync(target) && statSync(target).isFile()) {
        const rel = relative(root, target);
        if (!tracked.has(rel)) continue;
        if (!included.has(rel)) missing.push(`${rel} (imported by ${file})`);
        queue.push(rel);
      }
    }
  }
  assert.deepEqual(missing, []);
});
