// How a test file ends. npm test and check:fast load this into every test file's process (--import).
// node alone waits for ever when a test leaves something open, and passes a file that exits before
// its tests ran. --test-force-exit is not the answer: it drops an error that arrives after the last
// test, and process.exit can itself wait for ever (nodejs/node#64274, fixed in Node 26.15.1 only).
import { writeSync } from "node:fs";
import { after } from "node:test";

const LIMIT_MS = Number(process.env.TEST_END_MS || 20_000);

// A worker or child process that a test starts loads this too. Only a test file has tests to wait for.
if (/\.test\.mjs$/.test(process.argv[1])) {
  let ended = false;
  after(() => {
    ended = true;
    setTimeout(() => {
      const open = [...new Set(process.getActiveResourcesInfo())].join(", ");
      writeSync(2, `Its tests ended ${LIMIT_MS / 1000} seconds ago and something is still open: ${open}. Close it in the test.\n`);
      process.kill(process.pid, "SIGKILL");
    }, LIMIT_MS).unref();
  });
  process.on("exit", () => {
    if (ended) return;
    writeSync(2, "The process ended before its tests did.\n");
    process.exitCode ||= 1;
  });
}
