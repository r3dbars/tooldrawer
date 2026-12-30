import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const mock = new URL("./fixtures/stdio-worker.mjs", import.meta.url);

test("cancelling while a tool loads prevents it from starting", { timeout: 10000 }, async t => {
  const worker = fork(new URL("../src/job-worker.mjs", import.meta.url), {
    execArgv: ["--import", mock.href], serialization: "advanced",
  });
  const exited = once(worker, "exit");
  t.after(async () => {
    if (worker.connected) worker.disconnect();
    await exited;
  });
  const loading = once(worker, "message");
  worker.send({ tool: "speak", options: { offline: true } });
  const [started] = await Promise.race([loading, exited]);
  assert.deepEqual(started, { loading: true });
  const reply = once(worker, "message");
  worker.send({ cancel: true });
  const [message] = await Promise.race([reply, exited]);
  assert.equal(message.error.name, "AbortError");
  assert.equal(message.notes.row.err_code, "cancelled");
});

for (const stop of ["disconnect", "SIGTERM", "SIGINT"]) {
  test(`MCP worker discards an unfinished export on ${stop}`, {
    timeout: 10000,
    skip: process.platform === "win32" && stop !== "disconnect" && "Needs POSIX signals.",
  }, async t => {
    const dir = await mkdtemp(join(tmpdir(), "td-worker-"));
    const outputPath = join(dir, "saved.txt");
    const worker = fork(new URL("../src/job-worker.mjs", import.meta.url), {
      execArgv: ["--import", mock.href], serialization: "advanced",
    });
    const exited = once(worker, "exit");
    t.after(async () => {
      if (worker.exitCode === null && worker.signalCode === null) worker.kill("SIGKILL");
      await exited;
      await rm(dir, { recursive: true, force: true });
    });

    await writeFile(outputPath, "Previous transcript");
    const ready = once(worker, "message");
    worker.send({ tool: "transcribe", options: { offline: true, outputPath, overwrite: true } });
    const [message] = await Promise.race([ready, exited]);
    assert.deepEqual(message, { progress: { message: "Staged" } });
    const [staged] = (await readdir(dir)).filter(name => name !== "saved.txt");
    assert.ok(staged);
    assert.equal(await readFile(join(dir, staged), "utf8"), "New transcript");

    if (stop === "disconnect") worker.disconnect();
    else worker.kill(stop);
    const status = await exited;
    assert.equal(await readFile(outputPath, "utf8"), "Previous transcript");
    assert.deepEqual(await readdir(dir), ["saved.txt"]);
    assert.deepEqual(status, [0, null]);
  });
}
