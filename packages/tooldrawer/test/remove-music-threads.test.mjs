import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { startableThreads } from "../src/tools/remove-music.mjs";

test("music separation releases every trial worker before falling back at a process limit", async () => {
  const running = new Set();
  class LimitedWorker extends EventEmitter {
    constructor() {
      super();
      if (running.size === 2) throw new Error("ERR_WORKER_INIT_FAILED");
      running.add(this);
      queueMicrotask(() => this.emit("online"));
    }

    async terminate() {
      await setImmediate();
      running.delete(this);
    }
  }

  assert.equal(await startableThreads(4, LimitedWorker), 1);
  assert.equal(running.size, 0);
});
