import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "../scripts/loop/candidate-scores.mjs";
import { proof as webkit } from "../scripts/proof/proofs/muted-script-errors.mjs";
import { proof as panel } from "../scripts/proof/proofs/panel-outcome.mjs";

async function fixture(t, mode) {
  const root = mkdtempSync(join(tmpdir(), "td-browser-proof-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const port = String(await freePort());
  const ctx = { root, outDir: join(root, "proof"), log() {},
    env: { ...process.env, PROOF_QA_PORT: "", QA_PORT: port, QA_RUN: "abcdefghij", MODE: mode,
      PLAYWRIGHT_JSON_OUTPUT_FILE: join(root, "dist", "qa-" + port, "results.json") } };
  for (const dir of ["proof", "dist/scores", "scripts/qa", "scripts/loop"]) mkdirSync(join(root, dir), { recursive: true });
  const prior = ["qa-9347", "qa-worker-9347", "qa-" + port, "qa-worker-" + port];
  for (const dir of prior) {
    mkdirSync(join(root, "dist", dir), { recursive: true });
    writeFileSync(join(root, "dist", dir, "results.json"), '{"old":true}');
  }
  writeFileSync(join(root, "scripts/loop/triage.mjs"), "process.exitCode = 0;");
  writeFileSync(join(root, "scripts/qa/run.mjs"), `
    import { writeFileSync } from "node:fs";
    const { QA_PORT, QA_RUN, TD_QA_PROOF_DIR, MODE } = process.env;
    const foreign = "zzzzzzzzzz";
    writeFileSync("port", QA_PORT);
    if (MODE === "missing") process.exit(1);
    const report = { config: { metadata: { qa_run: MODE === "wrong" ? foreign : QA_RUN } }, suites: [] };
    writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE || "dist/" + TD_QA_PROOF_DIR + "/results.json", JSON.stringify(report));
    const scores = (run_id, muted) => Object.entries({
      muted_errors_reported: muted, script_issues: 1, own_errors_reported: 1,
    }).map(([metric, value]) => JSON.stringify({ check: "qa.foreign-script", at: new Date().toISOString(), run_id, metric, value }));
    writeFileSync("dist/scores/fixture.jsonl", [...scores(QA_RUN, 1), ...scores(foreign, 0)].join("\\n"));
  `);
  return { ctx, port, preserved() {
    for (const dir of prior) assert.equal(readFileSync(join(root, "dist", dir, "results.json"), "utf8"), '{"old":true}');
    assert.deepEqual(readdirSync(join(root, "dist")).filter(n => n.startsWith("qa-proof-")), []);
  } };
}

test("WebKit proof uses the assigned port and rejects another run's passing scores", async t => {
  const { ctx, port, preserved } = await fixture(t, "scores");
  ctx.env.PROOF_QA_PORT = port;
  ctx.env.QA_PORT = "1";
  const { checks, evidence } = await webkit.run(ctx);
  assert.equal(readFileSync(join(ctx.root, "port"), "utf8"), port);
  assert.equal(evidence.qa_port, Number(port));
  assert.equal(evidence.scores.muted_errors_reported, 1);
  assert.equal(checks.find(c => c.name === "WebKit flow passed").pass, false);
  assert.equal(checks.find(c => c.name.startsWith("muted cross-origin")).pass, false);
  assert.equal(JSON.parse(readFileSync(join(ctx.outDir, "qa-results.json"))).config.metadata.qa_run, ctx.env.QA_RUN);
  preserved();
});

test("a missing report cannot reuse a prior run on the same QA_PORT", async t => {
  const { ctx, port, preserved } = await fixture(t, "missing");
  await assert.rejects(webkit.run(ctx), /no JSON report/);
  assert.equal(readFileSync(join(ctx.root, "port"), "utf8"), port);
  assert.equal(existsSync(join(ctx.outDir, "qa-results.json")), false);
  preserved();
});

test("panel proof preserves prior reports and rejects a mismatched QA run", async t => {
  const { ctx, port, preserved } = await fixture(t, "wrong");
  ctx.env.PROOF_QA_PORT = port;
  await assert.rejects(panel.run(ctx), /another QA run/);
  assert.equal(readFileSync(join(ctx.root, "port"), "utf8"), port);
  assert.equal(existsSync(join(ctx.outDir, "results.json")), false);
  preserved();
});

test("invalid proof ports fail before starting QA", async t => {
  const { ctx, preserved } = await fixture(t, "missing");
  ctx.env.PROOF_QA_PORT = "65536";
  await assert.rejects(webkit.run(ctx), /Invalid QA_PORT/);
  assert.equal(existsSync(join(ctx.root, "port")), false);
  preserved();
});
