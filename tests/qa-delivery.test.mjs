import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { deliveryCells, missingCells, verifyDelivery } from "../scripts/qa/verify-delivery.mjs";
import { newQaRun } from "../src/telemetry/qa-run.js";

const run = newQaRun();
const row = () => ({ id: randomUUID(), status: "passed", event: "td_run_finished", surface: "web", tool: "voice", action: "ready" });
const result = r => [r.id, r.event, r.surface, r.tool, r.action, 1, 0];

test("delivery requires exact matches across batches, not just collector acceptance", async () => {
  const rows = Array.from({length:101}, row);
  const counts = await verifyDelivery(rows, run, async sql => ({
    results: rows.filter(r => sql.includes(r.id)).map(result)
  }));
  assert.equal(counts.matched, 101);
  const leaked = result(rows[0]);
  leaked[5] = 0;
  leaked[6] = 1;
  const wrong = result(rows[1]);
  wrong[4] = "wrong";
  assert.deepEqual(await verifyDelivery(rows.slice(0,3), run, async () => ({results:[leaked, wrong]})),
    {expected:3, matched:0, missing:1, mismatched:2, adoption:1});
});

test("empty, failed, duplicate and malformed receipts cannot pass", async () => {
  const r = row();
  for (const rows of [[], [r,r], [{...r,status:"failed"}], [{...r,id:"invalid"}]])
    await assert.rejects(verifyDelivery(rows, run, () => assert.fail()), /Expected/);
});

test("a receipt it cannot read exits 2 with the reason, so exit 1 only means events went wrong", () => {
  const script = fileURLToPath(new URL("../scripts/qa/verify-delivery.mjs", import.meta.url));
  const { status, stderr } = spawnSync(process.execPath, [script, "missing.jsonl", run], { encoding: "utf8" });
  assert.equal(status, 2);
  assert.match(stderr.trimEnd().split("\n").at(-1), /^ENOENT: .*missing\.jsonl/);
});

test("cells say which of run, failure, retry and save arrived, and how a retry is known", async () => {
  const a = randomUUID(), b = randomUUID(), view = randomUUID();
  const at = (event, action, run, seq, extra) => ({ event, action, run, seq, surface: "web", tool: "cutout", view: view, ...extra });
  const failed = at("td_run_finished", "failed", a, 2), retried = at("td_run_started", "sample", b, 3);
  assert.deepEqual(deliveryCells([at("td_run_started", "sample", a, 1), failed]),
    { "web cutout": { run: false, failure: true, retry: false, export: false } });
  assert.equal(deliveryCells([failed, retried])["web cutout"].retry, "after_failure");
  assert.equal(deliveryCells([failed, { ...retried, retry_of: a }])["web cutout"].retry, "linked");
  // A run in another view, another tool or before the failure is not its retry.
  for (const other of [{ view: randomUUID() }, { seq: 1 }, { seq: NaN }, { run: a }, { tool: "upscale" }, { surface: "panel" }])
    assert.equal(deliveryCells([failed, { ...retried, ...other }])["web cutout"].retry, false);
  // A retry_of value is not enough on its own. A link must also be a later,
  // distinct attempt in this view, even when receipts arrive out of order.
  const linked = { ...retried, retry_of: a };
  assert.equal(deliveryCells([linked, failed])["web cutout"].retry, "linked");
  for (const other of [{ view: randomUUID() }, { view: undefined }, { seq: 2 }, { seq: NaN }, { run: a }, { run: null }])
    assert.equal(deliveryCells([failed, { ...linked, ...other }])["web cutout"].retry, false);
  for (const attempt of [linked, retried]) {
    assert.equal(deliveryCells([{ ...failed, seq: null }, attempt])["web cutout"].retry, false);
    assert.equal(deliveryCells([{ ...failed, run: null }, attempt])["web cutout"].retry, false);
  }
  // Asking to save is not a save.
  assert.equal(deliveryCells([at("td_export", "requested", b, 4)])["web cutout"].export, false);
  assert.equal(deliveryCells([at("td_export", "browser_started", b, 5)])["web cutout"].export, true);
});

test("only events that matched count toward cells, and a release is part of the match", async () => {
  const r = row(), arrived = [], release = "a".repeat(40);
  const wrong = result(r);
  wrong[5] = 0;
  await verifyDelivery([r], run, async sql => {
    assert.match(sql, new RegExp("audit_release = '" + release + "'"));
    return { results: [wrong] };
  }, { release, arrived });
  assert.deepEqual(arrived, []);
  await verifyDelivery([r], run, async () => ({ results: [[...result(r), "run", null, "view", 3]] }), { arrived });
  assert.deepEqual(arrived.map(e => [e.action, e.run, e.view, e.seq]), [["ready", "run", "view", 3]]);
  await assert.rejects(verifyDelivery([r], run, () => assert.fail(), { release: "HEAD" }), /full release commit/);
});

test("a cell that never arrived is named, for tools in the receipt and with all, for every live tool", () => {
  const started = (surface, tool) => ({ event: "td_run_started", surface, tool });
  const full = { run: true, failure: true, retry: "linked", export: true };
  assert.deepEqual(missingCells([started("web", "cutout")], { "web cutout": full }), []);
  assert.deepEqual(missingCells([started("web", "cutout"), started("panel", "cutout")], { "panel cutout": { ...full, retry: "after_failure" } }),
    ["run", "failure", "retry", "export"].map(cell => "web cutout: " + cell));
  // The website's detailed reports must link the retry. A voice card makes no speech.
  assert.deepEqual(missingCells([started("web", "voice")], { "web voice": { ...full, retry: "after_failure" } }), ["web voice: retry"]);
  assert.deepEqual(missingCells([started("panel", "voice")], { "panel voice": { ...full, run: false, retry: "after_failure", export: false } }), []);
  assert.ok(missingCells([], {}, { all: true }).includes("panel remove-music: export"));
});

test("invalid receipt sequences cannot prove completion or retry, even with a matching link", async () => {
  const failure = { ...row(), action: "failed" };
  const retry = { ...row(), event: "td_run_started", action: "sample" };
  const success = row();
  const a = randomUUID(), b = randomUUID(), view = randomUUID();
  for (const bad of [true, "0x1", "1e0", [], 0, -1, 1.5, null, 1_000_000_001, Number.MAX_SAFE_INTEGER + 1]) {
    for (const linked of [null, a]) {
      const arrived = [];
      await verifyDelivery([failure, retry, success], run, async () => ({ results: [
        [...result(retry), b, linked, view, "3"],
        [...result(failure), a, null, view, bad],
        [...result(success), b, null, view, bad],
      ] }), { arrived });
      assert.equal(arrived[0].seq, 3);
      const cells = deliveryCells(arrived)["web voice"];
      assert.equal(cells.retry, false);
      assert.equal(cells.run, false);
      assert.equal(deliveryCells([{ ...arrived[1], seq: 2 }, { ...arrived[0], seq: bad }])["web voice"].retry, false);
    }
  }
});

test("reject malformed receipt labels before requesting any rows", async () => {
  for (const bad of [{ event: null }, { event: "td_constructor" }, { action: "sample" },
    { surface: "unknown" }, { tool: "unknown" }, { id: "0".repeat(8) + "-0000-0000-0000-000000000000" }])
    await assert.rejects(verifyDelivery([{ ...row(), ...bad }], run, () => assert.fail()), /Expected/);
});

test("the website beta's receipts can be checked by any build, its name in a panel cannot", async () => {
  const beta = { ...row(), event: "td_control", action: "image.saved", tool: "generate-image", surface: "web" };
  assert.equal((await verifyDelivery([beta], run, async () => ({ results: [result(beta)] }))).matched, 1);
  await assert.rejects(verifyDelivery([{ ...beta, surface: "panel" }], run, () => assert.fail()), /Expected known/);
});

test("a panel can infer a retry only with valid IDs and no conflicting link", () => {
  const failure = { ...row(), surface: "panel", action: "failed", run: randomUUID(), view: randomUUID(), seq: 2 };
  const retry = { ...failure, event: "td_run_started", action: "sample", run: randomUUID(), seq: 3 };
  const resultFor = change => deliveryCells([{ ...retry, ...change }, failure])["panel voice"].retry;
  assert.equal(resultFor({ retry_of: null }), "after_failure");
  assert.equal(resultFor({ retry_of: failure.run }), "linked");
  for (const bad of [{ retry_of: randomUUID() }, { retry_of: false }, { run: 42 }, { run: "bad" }])
    assert.equal(resultFor(bad), false);
  assert.deepEqual(missingCells([failure], deliveryCells([failure])), ["panel voice: retry"]);
  assert.ok(missingCells([{ ...row(), event: "td_export" }], {}).length);
});
