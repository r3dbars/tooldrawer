// A heavy-job slot for work a proof starts itself (see the goal rules). The runner takes one for
// proofs that declare `needs: ["slot"]`; a proof that only sometimes runs heavy work, such as the
// production proof serving a Worker locally, takes one here. Proofs cannot import scripts/proof/run.mjs:
// it is still evaluating its top-level await while it loads them.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";

// pollMs: how often to look again while all three are taken (the goal rules ask 20 to 30 s of
// long-running jobs such as `npm run score:candidate`).
export async function takeSlot(label, { env = process.env, waitMs = 45 * 60000, pollMs = 3000, log = console.error } = {}) {
  const dir = env.TOOLDRAWER_SLOT_DIR || join(env.TOOLDRAWER_LOOP_HOME || join(os.homedir(), ".local", "share", "tooldrawer-loop"), "locks");
  mkdirSync(dir, { recursive: true });
  const end = Date.now() + waitMs;
  let told = false;
  for (;;) {
    for (const n of [1, 2, 3]) {
      const slot = join(dir, "slot-" + n);
      try {
        mkdirSync(slot);
        writeFileSync(join(slot, "owner"), label + " pid " + process.pid + " " + new Date().toISOString() + "\n");
        return () => { try { rmSync(slot, { recursive: true, force: true }); } catch {} };
      } catch {}
    }
    if (Date.now() > end) throw Error("No heavy-job slot free after " + Math.round(waitMs / 60000) + " minutes");
    if (!told) { log("waiting for a heavy-job slot in " + dir); told = true; }
    await delay(pollMs);
  }
}
