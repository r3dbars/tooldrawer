import test from "node:test";
import assert from "node:assert/strict";
import { savePrepared } from "../src/tools/find-moments/save.js";

for (const label of ["Save frame", "Save clip", "Save list"]) {
  test(label + " identifies the retry after a refused download", async () => {
    const messages = [], say = text => messages.push(text);
    const { signal } = new AbortController();
    const blocked = () => { throw new DOMException("Blocked", "SecurityError"); };
    await savePrepared(blocked, label, signal, say);
    assert.deepEqual(messages, [`Could not download this file. Press ${label} to try again.`]);
    let started = false;
    await savePrepared(() => { started = true; }, label, signal, say);
    assert.equal(started, true);
    assert.equal(messages.length, 1);
  });
}

test("leaving the result suppresses a late save failure", async () => {
  const visit = new AbortController();
  const pending = savePrepared(async () => { throw new Error("Blocked"); }, "Save list", visit.signal, assert.fail);
  visit.abort();
  await pending;
});
