import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { main } from "../scripts/proof/run.mjs";
import { validateProof, verdict, check } from "../scripts/proof/contract.mjs";

function setup(files) {
  const base = mkdtempSync(join(os.tmpdir(), "td-proof-test-"));
  const proofDir = join(base, "proofs");
  mkdirSync(proofDir);
  for (const [name, body] of Object.entries(files)) writeFileSync(join(proofDir, name), body);
  process.env.TOOLDRAWER_LOOP_HOME = join(base, "home");
  return { base, proofDir, outBase: join(base, "out") };
}

const quiet = () => {};
const passing = `export const proof = { id: "always", title: "Always passes", mutations: [
  { id: "env-break", describe: "Breaks through env", env: { BREAK_IT: "1" } }],
  async run(ctx) { return { checks: [{ name: "value", pass: ctx.env.BREAK_IT !== "1", expected: 1, observed: ctx.env.BREAK_IT ? 0 : 1 }] }; } };`;
const blind = `export const proof = { id: "blind", title: "Ignores its mutation", mutations: [
  { id: "env-break", describe: "Breaks through env", env: { BREAK_IT: "1" } }],
  async run() { return { checks: [{ name: "value", pass: true, expected: 1, observed: 1 }] }; } };`;

test("verdict needs at least one check and every check passing", () => {
  assert.equal(verdict({ checks: [] }), "fail");
  assert.equal(verdict({}), "fail");
  assert.equal(verdict({ checks: [check("a", true, 1, 1)] }), "pass");
  assert.equal(verdict({ checks: [check("a", true, 1, 1), check("b", false, 1, 0)] }), "fail");
});

test("validateProof rejects bad shapes", () => {
  assert.throws(() => validateProof({ id: "Bad Id", title: "x", run() {} }));
  assert.throws(() => validateProof({ id: "ok", title: "x", run() {}, needs: ["moon"] }));
  assert.throws(() => validateProof({ id: "ok", title: "x", run() {}, mutations: [{ id: "m", describe: "d", patch: [{ file: "a", find: "x", replace: "x" }] }] }));
  assert.ok(validateProof({ id: "ok", title: "x", run() {} }));
});

test("a passing proof exits 0, writes a dated report and a copy in the loop home", async () => {
  const { proofDir, outBase, base } = setup({ "always.mjs": passing });
  assert.equal(await main([], { log: quiet, proofDir, outBase }), 0);
  const [stamp] = readdirSync(outBase);
  const report = JSON.parse(readFileSync(join(outBase, stamp, "report.json"), "utf8"));
  assert.equal(report.verdict, "pass");
  assert.equal(report.proofs[0].checks[0].observed, "1");
  assert.ok(readFileSync(join(base, "home", "proofs", stamp + ".json"), "utf8").includes('"verdict": "pass"'));
});

test("--mutate exits 0 only when every mutation makes its proof fail", async () => {
  let s = setup({ "always.mjs": passing });
  assert.equal(await main(["--mutate"], { log: quiet, proofDir: s.proofDir, outBase: s.outBase }), 0);
  s = setup({ "blind.mjs": blind });
  assert.equal(await main(["--mutate"], { log: quiet, proofDir: s.proofDir, outBase: s.outBase }), 1);
  const [stamp] = readdirSync(s.outBase);
  const report = JSON.parse(readFileSync(join(s.outBase, stamp, "report.json"), "utf8"));
  assert.equal(report.proofs[0].mutations[0].caught, false);
});

test("a throwing proof fails and unknown ids are bad input", async () => {
  const s = setup({ "boom.mjs": `export const proof = { id: "boom", title: "Throws", async run() { throw Error("no phone"); } };` });
  assert.equal(await main([], { log: quiet, proofDir: s.proofDir, outBase: s.outBase }), 1);
  assert.equal(await main(["--only", "nope"], { log: quiet, proofDir: s.proofDir, outBase: s.outBase }), 2);
});

test("the proof page shows each proof's newest run, its real values and mutation results", async () => {
  const { summarize, render, loadReports } = await import("../scripts/proof/page.mjs");
  const s = setup({ "always.mjs": passing });
  await main(["--mutate"], { log: quiet, proofDir: s.proofDir, outBase: s.outBase });
  const reports = loadReports(join(s.base, "home", "proofs"));
  assert.equal(reports.length, 1);
  const sum = summarize(reports);
  assert.equal(sum[0].last.verdict, "pass");
  assert.equal(sum[0].mutate.mutations[0].caught, true);
  const html = render(sum, { manual: [{ title: "Owner <check>", date: "2026-12-18", result: "pass", detail: "ok" }] });
  assert.match(html, /All 1 proofs pass/);
  assert.match(html, /Owner &lt;check&gt;/);
  assert.match(html, /Caught/);
});
