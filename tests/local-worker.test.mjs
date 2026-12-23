// The Worker that `npm run check` and check:fast test ends when they do, whatever ends them.
// A small server stands in for Wrangler.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const WRANGLER = `#!/usr/bin/env node
const port = process.argv[process.argv.indexOf("--port") + 1];
require("node:http").createServer((req, res) => {
  res.end('{"name":"tooldrawer"}');
  if (req.url === "/stop") process.exit();
}).listen(port, "127.0.0.1");`;
// npm passes a signal on a second time. The wait holds the exit open until it arrives.
const GATE = `import { withLocalWorker } from "./scripts/local-worker.mjs";
process.once("exit", () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300));
await withLocalWorker("state", async ({ base, ready }) => {
  await ready();
  console.log(base);
  if (process.argv[2] === "fails") throw Error("a step failed");
  if (process.argv[2] === "waits") await new Promise(() => setInterval(() => {}, 1000));
});`;

const dir = mkdtempSync(join(tmpdir(), "local-worker-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
for (const folder of ["scripts", "node_modules/.bin"]) mkdirSync(join(dir, folder), { recursive: true });
cpSync(new URL("../scripts/local-worker.mjs", import.meta.url), join(dir, "scripts/local-worker.mjs"));
writeFileSync(join(dir, "node_modules/.bin/wrangler"), WRANGLER, { mode: 0o755 });
writeFileSync(join(dir, "gate.mjs"), GATE);

for (const [end, code, signal] of [["passes", 0], ["fails", 1], ["waits", 1, "SIGINT"], ["waits", 1, "SIGTERM"], ["waits", 1, "SIGHUP"]])
  test(`the Worker ends with a gate that ${signal ? `gets ${signal} twice` : end}`, async t => {
    const gate = spawn(process.execPath, ["gate.mjs", end], { cwd: dir, stdio: ["ignore", "pipe", "ignore"] });
    const ended = once(gate, "exit"), [line] = await once(gate.stdout, "data"), base = String(line).trim();
    t.after(() => fetch(base + "/stop").catch(() => {}));
    if (signal) {
      gate.kill(signal);
      setTimeout(() => gate.kill(signal), 100);
    }
    assert.equal((await ended)[0], code);
    for (const deadline = Date.now() + 5000; await fetch(base).then(() => true, () => false);) {
      assert.ok(Date.now() < deadline, "its Worker still runs");
      await new Promise(done => setTimeout(done, 50));
    }
  });
