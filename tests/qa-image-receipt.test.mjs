import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newQaRun } from "../src/telemetry/qa-run.js";
import { verifyDelivery } from "../scripts/qa/verify-delivery.mjs";
import { writeImageReceipt } from "./qa/image-receipt.mjs";

test("image receipts carry the test outcome and match delivery after a retry", async t => {
  const dir = await mkdtemp(join(tmpdir(), "image-receipt-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "events.jsonl"), run = newQaRun();
  const e = { id: crypto.randomUUID(), event: "export", action: "host_confirmed", tool: "upscale", surface: "panel" };
  const batch = { events: [e], label: "upscale card basic" };
  const read = async () => (await readFile(path, "utf8")).trim().split("\n").map(JSON.parse);
  await writeImageReceipt(path, { status: "passed" }, [{ ...batch, status: 429 }, batch]);
  const rows = await read();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].label, batch.label);
  const query = async () => ({ results: [[e.id, "td_export", e.surface, e.tool, e.action, 1, 0]] });
  assert.equal((await verifyDelivery(rows, run, query)).matched, 1);

  await writeImageReceipt(path, { title: "cutout web", status: "failed" },
    [{ events: [{ ...e, id: crypto.randomUUID(), tool: "cutout" }] }]);
  const failed = (await read())[1];
  assert.equal(failed.label, "cutout web");
  assert.equal(failed.status, "failed");
  await assert.rejects(verifyDelivery([failed], run, query), /Expected passed/);

  // Two accepted copies must still fail the verifier's duplicate check.
  await writeImageReceipt(path, { status: "passed" }, [batch, batch]);
  await assert.rejects(verifyDelivery((await read()).slice(2), run, query), /distinct/);
});
