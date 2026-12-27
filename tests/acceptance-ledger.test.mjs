import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { acceptanceLedger } from "../scripts/proof/acceptance-ledger.mjs";
import { live } from "../scripts/connector-acceptance.mjs";

test("every live tool has a sample, a human checklist and a place to record a review", () => {
  const doc = file => readFileSync(new URL("../docs/" + file + ".md", import.meta.url), "utf8");
  const sample = doc("sample-checks"), quality = doc("tool-quality");
  const missing = [];
  for (const { id, path } of live) {
    if (!sample.includes(`](https://tooldrawer.app${path}?td_probe=audit) |`)) missing.push(id + " sample");
    if (!quality.includes("**" + path + "**")) missing.push(id + " human check");
    if (!quality.includes("| " + id + " |")) missing.push(id + " record");
  }
  assert.deepEqual(missing, []);
});

test("catalog declarations and parity cases never count as acceptance", () => {
  const { rows, missingTools } = acceptanceLedger();
  assert.deepEqual(missingTools, []);
  assert.ok(rows.length);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row.results.exports), Object.keys(row.surfaces));
    assert.ok(row.signedInCheck.reopen);
    assert.ok(row.next.some(n => n.formats.length), row.tool);
    for (const group of Object.values(row.results)) {
      assert.ok(Object.values(group).every(state => state === "not_run"));
    }
  }
  const voice = rows.find(r => r.tool === "voice");
  assert.equal(voice.surfaces.panel, "read_aloud");
  assert.equal(voice.surfaces["local-mcp"], "speak");
  assert.equal(voice.iphone.file, null);
  assert.equal(voice.results.signedIn["chatgpt.iphone"], "not_run");
  assert.equal(rows.find(r => r.tool === "transcribe").results.exports.directory, "not_run");
});

test("a different export for the next tool needs a separate trial", () => {
  const { rows } = acceptanceLedger({ variants: { first: {
    "find-moments": { id: "find-moments", output: "json", surfaces: ["cli", "local-mcp"] },
    transcribe: { id: "transcribe", output: "text", surfaces: ["cli", "local-mcp"] },
    voice: { id: "voice", output: "wav", surfaces: ["cli", "local-mcp"] },
  } } });
  const moments = rows.find(r => r.tool === "find-moments");
  assert.equal(moments.signedInCheck.format, "PNG");
  assert.equal(moments.parity[0].format, ".json");
  assert.deepEqual(moments.next[0].formats, [".mp4"]);
  assert.ok(moments.gaps.includes("no local parity file for handoff"));
  assert.equal(rows.find(r => r.tool === "transcribe").next[0].inLocalParity, false, "reply text is not a saved TXT");
  assert.equal(rows.find(r => r.tool === "voice").next[0].inLocalParity, true);
});

test("lost surfaces, phone judges, comparison cases and host checks remain visible", () => {
  const matrix = [{ tool: "cutout", surfaces: { web: "/cutout" } }];
  const { rows: [row], missingTools } = acceptanceLedger({ matrix, variants: {}, judges: {}, review: {} });
  assert.ok(missingTools.includes("voice"));
  for (const gap of ["missing local-mcp", "no parity case for web", "no private iPhone proof for sample",
    "missing signed-in export check", "no compatible local handoff"]) assert.ok(row.gaps.includes(gap), gap);
  assert.equal(row.iphone.file, true);
});
