import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fingerprint } from "./evidence.mjs";

function checked(ref) {
  const file = fingerprint(ref.path);
  assert.equal(file.sha256, ref.sha256, "Stale workflow artifact");
  return file;
}

function inspectWorkflow(flow, evidence) {
  const [sample, hard] = evidence.map(e => e.files[2]);
  assert.equal(flow.sample, sample.sha256, "Wrong sample");
  assert.equal(flow.replacement, hard.sha256, "Wrong replacement");
  assert.equal(flow.afterLateSample, hard.sha256, "Stale sample won");
  const observations = ["comparison", "correction", "reopened", "retryHint"].map(key => flow[key]);
  assert(observations.every(s => typeof s === "string" && s.trim() && !/^(pass(ed)?|ok|pending|looks good|works|todo|unknown|n\/a)[.!]?$/i.test(s.trim())) &&
    new Set(observations.map(s => s.trim().toLowerCase())).size === observations.length,
    "Describe the source discrepancy, response, reopened detail and retry hint separately");
  const imperfect = checked(flow.imperfect);
  const saved = checked(flow.saved);
  const recovered = checked(flow.recovered);
  const keys = new Set(evidence.flatMap(e => e.files.map(f => f.key)));
  assert(!keys.has(imperfect.key) && imperfect.key !== saved.key && imperfect.key !== recovered.key &&
    imperfect.sha256 !== saved.sha256, "Mistake survived or no independent imperfect example");
  assert(!keys.has(saved.key) && !keys.has(recovered.key) && saved.key !== recovered.key,
    "Keep independent retry and recovery downloads");
  assert(["edit", "reject"].includes(flow.action), "Correct or reject the mistake");
  if (flow.action === "edit") {
    const wrongFiles = [...evidence[0].files, evidence[1].files[0]];
    assert(!wrongFiles.some(f => f.sha256 === saved.sha256), "Saved sample or input");
    const target = checked(flow.corrected);
    assert(!keys.has(target.key) && target.key !== imperfect.key && target.key !== saved.key && target.key !== recovered.key,
      "Keep the intended correction independent");
    assert.equal(saved.sha256, target.sha256, "Saved bytes differ from intended correction");
  } else {
    assert.equal(saved.sha256, hard.sha256, "Retry with the verified replacement");
  }
  assert.equal(flow.failedSaveExports, 0, "Blocked save reported success");
  assert.equal(flow.retainedSha256, saved.sha256, "Lost work after blocked save");
  assert.equal(flow.invalidExports, 0, "Bad input produced an export");
  assert.equal(flow.invalidStatus, "error", "Bad input reported success");
  assert.equal(recovered.sha256, hard.sha256, "Recovery did not reproduce replacement");
}

function inspectAudit(ref, id, commit) {
  const capture = JSON.parse(readFileSync(checked(ref).path, "utf8"));
  assert(capture.id === id && capture.commit === commit, "Wrong audit candidate");
  const runs = new Set();
  for (const surface of ["web", "panel"]) {
    const { run, probe, expected, observed } = capture[surface];
    assert(probe === "audit" && typeof run === "string" && /^[a-z0-9]{10}(-[a-z0-9]{2,16})?$/.test(run)
      && !runs.has(run), "Require separate audit runs");
    runs.add(run);
    assert(Array.isArray(expected) && expected.includes("td_run_started") &&
      expected.some(s => ["td_run_finished.ready", "td_run_finished.step_complete"].includes(s)) &&
      expected.some(s => ["td_export.browser_started", "td_export.host_confirmed"].includes(s)) &&
      expected.every(label => typeof label === "string" && /^td_[a-z_]+(\.[a-z_]+)?$/.test(label)), "Missing expected event labels");
    assert(Array.isArray(observed), "Missing observed events");
    assert.deepEqual([...observed].sort(), [...expected].sort(), "Audit event mismatch");
  }
}

// Report independent gaps even when one capture is missing or malformed.
export function workflowReview(flow, evidence, id, commit) {
  function check(fn) {
    try {
      assert(flow?.id === id && flow.commit === commit, "Missing workflow or wrong candidate");
      fn();
      return { pass: true };
    } catch (error) {
      return { pass: false, reason: error.message };
    }
  }
  return {
    output: check(() => inspectWorkflow(flow, evidence)),
    localAudit: check(() => inspectAudit(flow.audit, id, commit)),
  };
}
