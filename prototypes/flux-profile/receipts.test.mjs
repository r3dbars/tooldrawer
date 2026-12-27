import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { encoderPack } from "../../scripts/flux-compact-encoder.mjs";
import { encodePng, sha256Hex } from "../../scripts/fixtures/encoders.mjs";
import { fluxCompact } from "../../src/tools/flux-compact.js";
import { readRun, summarize } from "./receipts.mjs";

const image = encodePng(2, 1, Buffer.from([1, 2, 3, 255, 4, 5, 6, 255]));
const png = { bytes: image.length, dimensions: [2, 1], sha256: sha256Hex(image) };
const head = { command: "replay", candidate: "a".repeat(40), harness: "b".repeat(40), encoder: encoderPack.pin };
const pass = { ...head, pin: fluxCompact.q4.pin, bytes: fluxCompact.q4.bytes, parts: 965 };
const worker = (workerMs, reused = false) => ({ model: "q4", workerMs, reused });
const snapshot = (stage, parts, q8Parts = 0) => ({ stage, parts, q8Parts, violations: [] });
const resume = { stage: "resume", results: [{ terminated: true }, worker(200)], renderMs: 230, saved: png };
const warm = { stage: "warm-1", result: worker(90, true), warmMs: 100, warmResult: png, blocks: 965 };
const begin = [head, { restart: false, cpuOnly: false }, snapshot("preflight", 0),
  { ...snapshot("cold", 16), held: 1 }, resume];
const finish = snapshot("remove", 965, 1798);
const edit = { stage: "q4-edit", consent: { base: false, edit: true, reference: true },
  after: encoderPack.bytes, blocks: 17, png, result: worker(310) };
function replay() {
  const partial = 4 * 4194304;
  return structuredClone([...begin, warm, { stage: "cancel-render", preserved: png },
    { stage: "pause-encoder", partial }, { stage: "q4-edit", started: true, before: partial }, edit,
    snapshot("q4-edit", 965), { restart: true, cpuOnly: false }, { stage: "offline", blockedIcon: true },
    { ...resume, stage: "offline", results: [worker(150)], renderMs: 167 },
    { stage: "q4-edit-offline", started: true, before: encoderPack.bytes },
    { ...edit, stage: "q4-edit-offline", consent: { ...edit.consent, edit: false }, result: worker(250) },
    { stage: "q8-download", elapsed: 445, q8Saved: png, blocks: 1798 }, finish,
    { saved: [png.sha256, png.sha256], archiveMatch: true }]);
}

test("replay separates click and worker clocks, cumulative transfers and cancellations", () => {
  const run = readRun(replay(), pass, () => image);
  assert.deepEqual(run.cancellations, { download: 1, drawing: 1, encoder: 1 });
  assert.deepEqual(run.pausedParts, { base: 16, encoder: 4 });
  assert.deepEqual(run.totals, { q4Parts: 965, q8Parts: 1798, q4EditParts: 17, q8EditParts: 0, violations: 0 });
  assert.deepEqual(run.breakdown.map(b => [b.phase, b.transferParts, b.clickMs?.median, b.workerMs?.median]), [
    ["resumed", 949, 230, 200], ["warm", 0, 100, 90], ["edited", 13, undefined, 310],
    ["saved", 0, 167, 150], ["edited", 0, undefined, 250], ["cold", 1798, 445, undefined],
  ]);
});

test("pair revisions, fresh workers and combined base plus editing download remain distinct", () => {
  const control = "c".repeat(40), meta = { command: "compare" };
  const pair = (stage, sha, ms, reused) => ({ stage, sha, result: worker(ms, reused), png });
  const combined = "q8-edit-combined";
  const series = [control, head.candidate, head.candidate, control].flatMap((sha, i) =>
    Array.from({ length: 6 }, (_, j) => pair("pair-" + i + "-" + j, sha, j ? 30 + i ** 2 : 90, j > 0)));
  const rows = [{ ...head, ...meta }, { control }, ...begin.slice(1), ...series,
    { stage: combined, started: true, before: 0 },
    { ...edit, stage: combined, consent: { ...edit.consent, base: true }, result: { ...worker(350), model: "q8" } }, finish];
  const { breakdown } = readRun(rows, { ...pass, ...meta }, () => image);
  assert.deepEqual(breakdown.filter(b => b.phase === "warm").map(b => [b.revision, b.workerMs.median, b.images]),
    [[control, 34.5, 10], [head.candidate, 32.5, 10]]);
  assert.equal(breakdown.at(-1).transferParts, 1815);
  assert.equal(breakdown.at(-1).phase, "edited");
  assert.throws(() => readRun(rows.filter(r => r !== series[1]), { ...pass, ...meta }, () => image), /Incomplete/);
  series[1].sha = head.candidate;
  assert.throws(() => readRun(rows, { ...pass, ...meta }, () => image), /Invalid pair/);
});

test("rejects invalid timings, stale markers, duplicate images, mismatched consent and transfer drift", () => {
  for (const change of [
    rows => { rows.find(r => r.renderMs).renderMs = -1; },
    rows => { rows.find(r => r.warmMs).result.workerMs = "90"; },
    rows => { rows.find(r => r.warmMs).result.reused = false; },
    rows => { rows.find(r => r.consent).consent.edit = false; },
    rows => { rows.find(r => r.restart).restart = false; },
    rows => { rows.find(r => r.q8Saved).blocks--; },
    rows => { rows.find(r => r.parts === 965).parts++; },
    rows => { rows.push(warm); },
    rows => { rows.push({ started: true, stage: "unfinished" }); },
    rows => { rows.push({ status: [] }); },
    rows => { rows.push({ ...finish, violations: ["duplicate"] }); },
    rows => { rows[0].candidate = "d".repeat(40); },
  ]) {
    const rows = replay();
    change(rows);
    assert.throws(() => readRun(rows, pass, () => image));
  }
  assert.throws(() => readRun(replay(), pass, () => Buffer.alloc(3)), /PNG mismatch/);
});

test("JSONL archive includes non-passes and their transfers without exporting logs or pooling their images", t => {
  const root = mkdtempSync(join(tmpdir(), "flux-receipts-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (id, rows) => {
    const dir = join(root, "run-" + id);
    mkdirSync(dir);
    writeFileSync(join(dir, "report.jsonl"), rows.map(r => JSON.stringify(r)).join("\r\n") + "\r\n");
    writeFileSync(join(dir, "resume.png"), image);
    return dir;
  };
  const rows = [...begin, snapshot("remove", 965)];
  write("private-failure", [...rows, { status: ["private message"] }]);
  write("private-incomplete", [...rows, { stage: "pending", started: true }]);
  const dir = write("private-success", [...rows, { prompt: "private input" }]);
  writeFileSync(join(dir, "passed.json"), JSON.stringify(pass));
  const result = summarize(root);
  assert.deepEqual([result.failed, result.incomplete, result.passed], [1, 1, 1]);
  assert.equal(result.runs[1].unfinished, 1);
  assert.equal(result.transferParts.q4Parts, 2895);
  assert.deepEqual(result.timedImages, { cold: 0, resumed: 1, saved: 0, warm: 0, edited: 0 });
  assert.doesNotMatch(JSON.stringify(result), /private/);
  writeFileSync(join(dir, "report.jsonl"), "private malformed line");
  assert.throws(() => summarize(root), /^Error: Invalid receipt or PNG in run 3$/);
});
