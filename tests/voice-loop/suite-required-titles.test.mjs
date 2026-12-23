import test from "node:test";
import assert from "node:assert/strict";
import { buildListing } from "../../scripts/qa/flows.mjs";
import { requiredTitles, verifySuite } from "../../scripts/voice/qa.mjs";

const clean = (extra = {}) => ({ expected: 0, unexpected: 0, flaky: 0, skipped: 0, ...extra });
const once = () => ({ status: "expected", results: [{ status: "passed", retry: 0 }] });
const report = (specs, stats) => ({ stats: clean(stats), suites: [{ title: "voice.spec.mjs", specs }] });

test("every required title is in the name of a browser test", async () => {
  const { flows } = await buildListing([]);
  const titles = [...new Set(["quick", "sweep", "bench"].flatMap(requiredTitles))];
  assert.deepEqual(titles.filter(title => !flows.some(flow => flow.title.includes(title))), [], "renamed or deleted: update scripts/voice/titles.mjs");
});

test("each required title passing in its own test certifies quick and sweep", () => {
  for (const mode of ["quick", "sweep"]) {
    const names = requiredTitles(mode);
    const data = report(names.map(title => ({ title, tests: [once()] })), { expected: names.length });
    assert.deepEqual(verifySuite(data, mode), { passed: names.length, required: names.length });
  }
});

test("one passing test cannot satisfy several unrelated required titles", () => {
  for (const mode of ["quick", "sweep"]) {
    const title = requiredTitles(mode).join(" / ");
    const data = report([{ title, tests: [once()] }], { expected: 1 });
    assert.throws(() => verifySuite(data, mode), /Incomplete Voice suite/, mode);
  }
});

test("a skipped test fails the sweep by name, even when every required one passed", () => {
  const names = requiredTitles("sweep");
  const data = report([...names.map(title => ({ title, tests: [once()] })), { title: "needs a saved model", tests: [{ status: "skipped", results: [] }] }],
    { expected: names.length, skipped: 1 });
  assert.throws(() => verifySuite(data, "sweep"), /^Error: Incomplete Voice suite\. Failed, flaky or skipped: needs a saved model\.$/);
});

test("a test that only passed on retry cannot satisfy a required title", () => {
  const retried = { status: "flaky", results: [{ status: "failed", retry: 0 }, { status: "passed", retry: 1 }] };
  const data = report([{ title: "repeated navigation and click", tests: [retried] }], { flaky: 1 });
  assert.throws(() => verifySuite(data, "bench"), /repeated navigation and click/);

  // Same retried attempt hidden behind a clean sibling run of the same spec.
  const sibling = report([{ title: "repeated navigation and click", tests: [retried, once()] }], { expected: 1, flaky: 1 });
  assert.throws(() => verifySuite(sibling, "bench"), /Incomplete Voice suite/);

  // A retried test whose counters were left clean is still not a single passing attempt.
  const uncounted = report([{ title: "repeated navigation and click", tests: [{ ...retried, status: "expected" }] }], { expected: 1 });
  assert.throws(() => verifySuite(uncounted, "bench"), /repeated navigation and click/);
});
