import test from "node:test";
import assert from "node:assert/strict";
import { allowDownload, automatic, deferModel, downloadMB, requiresPermission } from "../src/tools/model-storage.js";

test("automatic loading is opt-in at 1 GB and for unknown downloads", () => {
  assert.equal(requiresPermission(999.99), false);
  for (const size of [1000, 1024, 2000, undefined, NaN, 0]) assert.equal(requiresPermission(size), true);
  assert.equal(automatic("unlisted", {}), false);
});

test("a large model needs approval before use and again after removal", t => {
  downloadMB.test = 1000;
  let approved = false, requests = 0;
  globalThis.window = { confirm(message) {
    assert.match(message, /1 GB/);
    requests++;
    return approved;
  } };
  t.after(() => { delete downloadMB.test; delete globalThis.window; });
  assert.equal(automatic("test", {}), false);
  assert.equal(requests, 0);
  assert.equal(allowDownload("test"), false);
  approved = true;
  assert.equal(allowDownload("test"), true);
  assert.equal(allowDownload("test"), true);
  assert.equal(requests, 2);
  deferModel("test");
  approved = false;
  assert.equal(allowDownload("test"), false);
});

const ON_FIRST_USE = ["add-captions", "edit-video", "reframe-video", "find-moments", "identify-speakers", "remove-music"];

test("Video tools download only once someone starts a job, without a second question", () => {
  for (const key of ON_FIRST_USE) {
    for (const connection of [undefined, {}, { effectiveType: "4g" }]) assert.equal(automatic(key, connection), false);
    assert.equal(allowDownload(key), true);
  }
});

test("auto-load respects connection, offline mode and per-model cancellation", () => {
  for (const key of Object.keys(downloadMB).filter(key => !ON_FIRST_USE.includes(key))) {
    assert.equal(automatic(key, undefined), true);
    assert.equal(automatic(key, { effectiveType: "4g" }), true);
    assert.equal(automatic(key, { saveData: true }), false);
    assert.equal(automatic(key, {}, false), false);
    for (const effectiveType of ["slow-2g", "2g", "3g"]) assert.equal(automatic(key, { effectiveType }), false);
  }
  deferModel("cutout");
  assert.equal(automatic("cutout"), false);
  assert.equal(automatic("upscale"), true);
  assert.equal(allowDownload("cutout"), true);
});
