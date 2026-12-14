// Natural "notes to speech" and "speech to notes" requests. The drawer search
// should rank the expected tool first, and the analytics intent category
// should agree with that tool. Both use the real production modules.
import test from "node:test";
import assert from "node:assert/strict";
import { searchCatalog, getToolById } from "../../src/worker/catalog.js";
import { classifyIntent } from "../../src/tools/intent-category.js";

// Expected tool and the intent category that describes it.
const SPEAK = { tool: "read_aloud", intent: "speech" };
const TRANSCRIBE = { tool: "transcribe_audio", intent: "transcription" };

const cases = [
  // Written notes the person wants to hear.
  ["turn my notes into speech", SPEAK],
  ["convert these notes to audio", SPEAK],
  ["read my notes aloud", SPEAK],
  ["make an audio version of my meeting notes", SPEAK],
  ["I want to listen to my lecture notes on my commute", SPEAK],
  ["turn my study notes into an mp3", SPEAK],
  ["notes to speech", SPEAK],
  // Spoken audio the person wants as written notes.
  ["turn my voice recording into notes", TRANSCRIBE],
  ["convert speech to text notes", TRANSCRIBE],
  ["transcribe my voice memo into notes", TRANSCRIBE],
  ["turn audio into notes", TRANSCRIBE],
  ["speech to notes", TRANSCRIBE],
  ["turn my voice notes into text", TRANSCRIBE],
  ["write down what was said in this meeting recording", TRANSCRIBE],
];

test("expected tools exist in the live catalog", () => {
  for (const name of [SPEAK.tool, TRANSCRIBE.tool]) {
    assert.equal(getToolById(name)?.status, "live", name);
  }
});

for (const [query, expected] of cases) {
  test(`"${query}" -> ${expected.tool} / ${expected.intent}`, () => {
    const top = searchCatalog(query).liveMatches[0]?.mcpToolName;
    const intent = classifyIntent(query);
    assert.deepEqual({ top, intent }, { top: expected.tool, intent: expected.intent });
  });
}
