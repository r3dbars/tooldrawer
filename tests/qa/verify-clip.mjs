import assert from "node:assert/strict";
import { inspectWav } from "../../scripts/voice-wav.mjs";

// Compare the two exported recordings against the known sample boundaries.
export function verifyClip(original, edited) {
  const before = inspectWav(original);
  const after = inspectWav(edited);
  for (const result of [before, after]) {
    assert(result.checks.header && result.checks.tool_format && result.checks.audible);
    assert.equal(result.format.sample_rate, 24000);
  }
  assert.equal(after.format.duration_s, 3);
  const join = 44 + 1630 * 24 * 2;
  const removed = 1410 * 24 * 2;
  assert.equal(original.length - edited.length, removed);
  assert(edited.subarray(44).equals(Buffer.concat([original.subarray(44, join), original.subarray(join + removed)])));
  return { bytes: edited.length, seconds: after.format.duration_s, sha256: after.sha256.file };
}
