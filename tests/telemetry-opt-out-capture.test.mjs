import test from "node:test";
import assert from "node:assert/strict";
import { install } from "../src/ui/interaction.js";

test("privacy controls cannot fill the last slot in a detailed batch before opt-out", t => {
  const listeners = {};
  const events = [];
  for (const key of ["document", "window"]) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, key, prior);
      else delete globalThis[key];
    });
  }
  globalThis.window = { addEventListener() {} };
  globalThis.document = { addEventListener(type, fn) { listeners[type] = fn; } };
  install({ reporting: () => true, metric: (_, action) => events.push(action), control: assert.fail });
  for (const selector of ["#basic-choice", "#usage-choice", ".td-panel-metrics", "#ordinary"]) {
    const target = { type: "checkbox", matches: list => list.split(",").includes(selector) || list.includes("input[type=checkbox]") };
    listeners.change({ isTrusted: true, target });
  }
  for (const diagnostics of [true, false]) {
    const target = {
      tagName: "BUTTON",
      closest: selector => selector.includes("button") || (diagnostics && selector === "#td-panel-diagnostics") ? target : null,
    };
    listeners.click({ isTrusted: true, target });
  }
  assert.deepEqual(events, ["option_changed", "button"]);
});
