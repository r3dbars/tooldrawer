import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPORTER = fileURLToPath(new URL("../scripts/test-reporter.mjs", import.meta.url));

// Runs the files through node's real test runner and returns what a person or an agent would read.
function report(files) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "test-reporter-")));
  try {
    for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), `import { test, describe } from "node:test";\nimport assert from "node:assert/strict";\n${body}\n`);
    const r = spawnSync(process.execPath, ["--test", "--test-timeout=1500", "--test-force-exit", "--test-reporter=" + REPORTER, ...Object.keys(files)],
      { cwd: dir, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
    return { status: r.status, text: r.stdout.replaceAll(dir + "/", "") };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("a passing run prints counts and skips, not the names of passing tests", () => {
  const { status, text } = report({ "ok.test.mjs": `test("quiet name", () => {}); test("no model", { skip: "weights are not here" }, () => {});` });
  assert.equal(status, 0);
  assert.equal(text.replace(/in [\d.]+s/, "in 0s"), "\nSkipped, which is not a pass:\n  1 in ok.test.mjs: weights are not here\n\n✔ 1 passed, 0 failed, 1 skipped in 0s\n");
});

test("a failing test says where and why, once, without node's own frames", () => {
  const { status, text } = report({ "bad.test.mjs": `describe("group", () => { test("one -> two", () => assert.equal(1, 2)); });` });
  assert.equal(status, 1);
  assert.match(text, /✖ bad\.test\.mjs:3 — group > one -> two\n/);
  assert.match(text, /1 !== 2/);
  assert.doesNotMatch(text, /node:internal/);
  assert.equal(text.match(/✖ bad\.test\.mjs/g).length, 1, "the group is not reported as a second failure");
  assert.match(text, /✖ 0 passed, 1 failed, 0 skipped/);
});

test("a file that cannot load, exits early or hangs gives its reason", () => {
  const { status, text } = report({
    "load.test.mjs": `import "./missing.mjs";`,
    "exit.test.mjs": `test("fine", () => {}); process.exit(3);`,
    "hang.test.mjs": `test("waits", async () => { for (;;) await new Promise(r => setImmediate(r)); });`,
  });
  assert.equal(status, 1);
  assert.match(text, /✖ load\.test\.mjs — the file stopped early \(exit code 1\)\n[\s\S]*Cannot find module/);
  assert.match(text, /✖ exit\.test\.mjs — the file stopped early \(exit code 3\)/);
  assert.match(text, /✖ hang\.test\.mjs:3 — waits\n {4}test timed out after 1500ms/);
});

test("a huge value is cut, so one failure cannot fill an agent's context", () => {
  const { text } = report({ "huge.test.mjs": `test("page", () => assert.match("x\\n".repeat(50_000), /y/));` });
  assert.ok(text.length < 6000, `${text.length} characters`);
  assert.match(text, /… \d+ more lines/);
});
