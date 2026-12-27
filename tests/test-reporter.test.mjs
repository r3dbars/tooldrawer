import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPORTER = fileURLToPath(new URL("../scripts/test-reporter.mjs", import.meta.url));
const END = new URL("../scripts/test-end.mjs", import.meta.url);

// Runs the files through node's real test runner and returns what a person or an agent would read.
function report(files) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "test-reporter-")));
  try {
    for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), `import { test, describe, after } from "node:test";\nimport assert from "node:assert/strict";\n${body}\n`);
    const r = spawnSync(process.execPath, ["--test", "--test-timeout=1500", "--import=" + END, "--test-reporter=" + REPORTER, ...Object.keys(files)],
      { cwd: dir, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined, TEST_END_MS: "500", TEST_STILL_RUNNING_MS: "400" } });
    return { status: r.status, errors: r.stderr, text: r.stdout.replaceAll(dir + "/", "") };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("a passing run prints counts and skips, not the names of passing tests", () => {
  const { status, text } = report({ "ok.test.mjs": `test("quiet name", () => {}); test("no model", { skip: "weights are not here" }, () => {});` });
  assert.equal(status, 0);
  assert.equal(text.replace(/in [\d.]+s/, "in 0s"), "\nSkipped, which is not a pass:\n  1 in ok.test.mjs: weights are not here\n\n✔ 1 passed, 0 failed, 1 skipped in 0s\n");
});

test("a skip with no string reason prints no reason given", () => {
  const { status, text } = report({
    "silent.test.mjs": `test("boolean skip", { skip: true }, () => {}); test("t.skip()", t => { t.skip(); });`,
  });
  assert.equal(status, 0);
  assert.match(text, /Skipped, which is not a pass:\n {2}2 in silent\.test\.mjs: no reason given/);
  assert.match(text, /✔ 0 passed, 0 failed, 2 skipped/);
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
  assert.match(text, /✖ load\.test\.mjs — the file stopped early \(exit code \d+\)\n[\s\S]*Cannot find module/);
  assert.match(text, /✖ exit\.test\.mjs — the file stopped early \(exit code 3\)/);
  assert.match(text, /✖ hang\.test\.mjs:3 — waits\n {4}test timed out after 1500ms/);
});

test("a run that goes on names the files it waits for", () => {
  const { errors } = report({ "ok.test.mjs": `test("fine", () => {});`, "slow.test.mjs": `test("slow", () => new Promise(r => setTimeout(r, 1300)));` });
  assert.match(errors, /Still running after \ds: \S*slow\.test\.mjs\n/);
});

test("an error that arrives after the last test fails its file and says why", () => {
  const { status, text } = report({
    "assert.test.mjs": `test("does not wait", () => { new Promise(r => setTimeout(r, 50)).then(() => assert.equal(1, 2)); });`,
    "timer.test.mjs": `test("leaves a timer", () => { setTimeout(() => { throw Error("late"); }, 50); });`,
  });
  assert.equal(status, 1);
  assert.match(text, /✖ assert\.test\.mjs — the file stopped early \(exit code 1\)\n.*"does not wait".*after the test ended[^]*1 !== 2/);
  assert.match(text, /✖ timer\.test\.mjs — the file stopped early \(exit code 1\)\n.*"leaves a timer".*"Error: late"/);
});

test("a file that leaves something open ends, and says what", () => {
  const { status, text } = report({
    "server.test.mjs": `import http from "node:http"; test("fine", async () => { await new Promise(r => http.createServer().listen(0, r)); });`,
    "hook.test.mjs": `after(() => new Promise(() => setInterval(() => {}, 1000))); test("fine", () => {});`,
  });
  assert.equal(status, 1);
  assert.match(text, /✖ server\.test\.mjs — the file stopped early \(SIGKILL\)\n.*still open: .*TCPServerWrap/);
  assert.match(text, /✖ hook\.test\.mjs — the file stopped early \(SIGKILL\)\n.*still open: .*Timeout/);
});

test("a file whose tests did not run is not a pass", () => {
  const { status, text } = report({
    "early.test.mjs": `test("first", () => {}); test("leaves", () => { process.exit(0); }); test("never runs", () => {});`,
    "empty.test.mjs": "",
  });
  assert.equal(status, 1);
  assert.match(text, /✖ early\.test\.mjs — the file stopped early \(exit code 1\)\n.*ended before its tests did/);
  assert.match(text, /✖ empty\.test\.mjs — no test in this file ran/);
  assert.match(text, /✖ 0 passed, 2 failed/);
  assert.equal(report({ "empty.test.mjs": "" }).status, 1, "the exit code agrees");
});

test("a describe block that fails by itself names the file and the reason", () => {
  const { status, text } = report({
    "cleanup.test.mjs": `describe("group", () => { after(() => { throw Error("cleanup broke"); }); test("fine", () => {}); });`,
    "body.test.mjs": `describe("group", () => { test("fine", () => {}); throw Error("body broke"); });`,
  });
  assert.equal(status, 1);
  assert.match(text, /✖ cleanup\.test\.mjs:3 — group\n.*cleanup broke/);
  assert.match(text, /✖ body\.test\.mjs:3 — group\n.*body broke/);
});

test("a huge value is cut, so one failure cannot fill an agent's context", () => {
  const { text } = report({ "huge.test.mjs": `test("page", () => assert.match("x\\n".repeat(50_000), /y/));`,
    "noisy.test.mjs": `console.error(Array.from({ length: 500 }, (_, i) => "noise " + i).join("\\n")); throw Error("the reason comes last");` });
  assert.ok(text.length < 10_000, `${text.length} characters`);
  assert.match(text, /… \d+ more lines/);
  assert.match(text, /… \d+ earlier lines[^]*the reason comes last/);
});
