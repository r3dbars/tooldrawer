import assert from "node:assert/strict";
import test from "node:test";
import { holdOutcomes, latestOutcome, resetOutcomes, runEnded, setOutcomeSink } from "../src/ui/run-outcome.js";

for (const [signal, value] of [["globalPrivacyControl", true], ["doNotTrack", "1"]]) {
  for (const held of [false, true]) {
    test(`${signal} stops a queued host outcome at ${held ? "share completion" : "timer delivery"}`, t => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const prior = Object.getOwnPropertyDescriptor(globalThis, "navigator");
      const nav = {};
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: nav });
      t.after(() => {
        resetOutcomes();
        if (prior) Object.defineProperty(globalThis, "navigator", prior);
        else delete globalThis.navigator;
      });
      const sent = [];
      setOutcomeSink(outcome => sent.push(outcome));
      const resume = held && holdOutcomes();
      runEnded("voice", "ready", { ms: 800 });
      assert.ok(latestOutcome());
      if (held) t.mock.timers.tick(500);
      nav[signal] = value;
      if (held) resume();
      else t.mock.timers.tick(500);
      assert.equal(sent.length, 0);
      assert.equal(latestOutcome(), null);
      delete nav[signal];
      runEnded("voice", "ready", { ms: 800 });
      t.mock.timers.tick(500);
      assert.equal(sent.length, 1);
    });
  }
}
