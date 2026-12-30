import test from "node:test";
import assert from "node:assert/strict";
import { createVoiceHarness } from "./voice-harness.mjs";

const shown = container => container.querySelector("#v-reader").textContent;

test("the page shows a script's lines as lines, with a space for anything that reads its plain text", t => {
  const { container, tool, cleanup } = createVoiceHarness(t);
  tool.applyInput({ text: "Milk list\n\nMilk\nEggs. And bread." });
  assert.equal(shown(container), "Milk list Milk Eggs. And bread.");
  assert.equal(container.querySelectorAll("br").length, 3);
  cleanup();
});
