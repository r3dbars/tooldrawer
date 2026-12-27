// Run offline with node --test scripts/flux-economics.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { estimate } from "./flux-economics.mjs";

const local = { mode: "local", attempts: 10, completed: 8, saved: 4,
  transferGB: 32, usdPerGB: 0.01, otherUsd: 0 };
const pro = { ...local, mode: "pro", transferGB: 1, otherUsd: 0.03,
  warmSeconds: 10, coldSeconds: 30, wastedSeconds: 10, usdPerGpuHour: 3.6 };

test("local delivery is amortized across distinct retained results", () => {
  assert.equal(estimate(local).usdPerSavedImage, 0.08);
  assert.equal(estimate({ ...local, transferGB: 0 }).totalUsd, 0);
});

test("Pro includes unsuccessful GPU work and startup once across the cohort", () => {
  const result = estimate(pro);
  assert.equal(result.gpuSeconds, 120);
  assert.equal(result.gpuUsd, 0.12);
  assert.equal(result.totalUsd, 0.16);
  assert.equal(result.usdPerAttempt, 0.016);
  assert.equal(result.usdPerCompletion, 0.02);
  assert.equal(result.usdPerSavedImage, 0.04);
  assert.equal(estimate({ ...pro, saved: 2 }).usdPerSavedImage, 0.08);
});

test("costs survive empty denominators", () => {
  const result = estimate({ ...local, attempts: 0, completed: 0, saved: 0 });
  assert.equal(result.totalUsd, 0.32);
  assert.equal(result.usdPerAttempt, null);
  assert.equal(result.usdPerCompletion, null);
  assert.equal(result.usdPerSavedImage, null);
});

test("rejects impossible counts, mixed modes, missing rates and invalid magnitudes", () => {
  for (const change of [{ attempts: 7 }, { saved: 9 }, { completed: 4.1 }, { saved: -1 },
    { mode: "unknown" }, { mode: "local" }, { coldSeconds: undefined }, { usdPerGB: "0" },
    { otherUsd: Infinity }, { warmSeconds: Number.MAX_VALUE }, { prompt: "private" }]) {
    assert.throws(() => estimate({ ...pro, ...change }));
  }
});

test("CLI reads stdin, guards help and never echoes malformed JSON", () => {
  const file = fileURLToPath(new URL("./flux-economics.mjs", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [file, ...args],
    { encoding: "utf8", input: args.length ? "private" : JSON.stringify(local) });
  assert.deepEqual(JSON.parse(run().stdout), estimate(local));
  assert.equal(run("--help").status, 0);
  assert.equal(run("--typo").status, 2);
  const bad = run("--");
  assert.equal(bad.status, 2);
  assert.doesNotMatch(bad.stderr, /private/);
});
