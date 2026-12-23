import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { verifyDelivery } from "../scripts/qa/verify-delivery.mjs";

const run = "abcd123456";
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
