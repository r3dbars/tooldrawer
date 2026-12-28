import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { loadCheck, UNCHECKED } from "../src/tools/load-check.js";
import { withBuildFiles } from "./build-output.mjs";

const now = fn => loadCheck(fn, {}, 5);
test("a check that fails or stalls while loading refuses the file", async () => {
  const check = { ok: true };
  assert.equal(await loadCheck(async () => check), check);
  await assert.rejects(now(async () => { throw Error("offline"); }), { message: UNCHECKED });
  await assert.rejects(now(() => { throw Error("blocked"); }), { message: UNCHECKED });
  await assert.rejects(now(() => new Promise(() => {})), { message: UNCHECKED });
});

test("a check that is slow or fails once still arrives, says so and can be cancelled", async () => {
  let asked = 0;
  assert.equal(await loadCheck(async () => { if (!asked++) throw Error("dropped"); return "ok"; }), "ok");
  assert.equal(asked, 2);
  const said = [];
  assert.equal(await loadCheck(() => new Promise(resolve => setTimeout(resolve, 500, "ok")), { status: text => said.push(text) }), "ok");
  assert.deepEqual(said, ["Checking file…"]);
  await loadCheck(async () => "ok", { status: text => said.push(text) });
  assert.equal(said.length, 1, "a check that is ready says nothing");
  const job = new AbortController(), waiting = loadCheck(() => new Promise(() => {}), { signal: job.signal });
  job.abort();
  await assert.rejects(waiting, { name: "AbortError" });
});

test("chat panels fetch the copy checks from pinned files", async () => {
  const { UI_HTML, CHUNKS } = withBuildFiles(await import("../src/worker/html.generated.js"));
  for (const name of ["incompleteAudio", "incompleteImage"]) {
    const [file, code] = Object.entries(CHUNKS).find(([file, code]) => file.startsWith("/tool-local-") && new RegExp(`export\\{[^}]*\\b${name}\\b`).test(code)) ?? [];
    assert.ok(file, name);
    const sha256 = crypto.createHash("sha256").update(code).digest("hex");
    assert.ok(UI_HTML.includes("https://tooldrawer.app" + file) && UI_HTML.includes(sha256), name);
    // It runs from a blob URL, which cannot resolve another file.
    assert.doesNotMatch(code, /\bimport\s*[("'{]/, name);
    await import("data:text/javascript," + encodeURIComponent(code)).then(module => assert.equal(typeof module[name], "function"));
  }
});
