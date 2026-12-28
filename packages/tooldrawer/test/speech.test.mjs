import { test } from "node:test";
import assert from "node:assert/strict";
import { dictionary } from "cmu-pronouncing-dictionary";
import { speak, speechGroups } from "../src/tools/speak.mjs";
import { receiptFor } from "../src/core/receipt.mjs";
import { resolveVoice, VOICE_LIST, VOICES } from "../src/tools/voices.mjs";
import { phonemes, groups } from "../src/shared/english.js";
import { KOKORO_VOICES } from "../src/shared/kokoro-voices.js";

// Any sound gets a number, so grouping can be tested without the model's files.
const vocab = Object.fromEntries(Array.from({ length: 0x400 }, (_, i) => [String.fromCharCode(i), i + 1]));

test("spelling is reported for unfamiliar words even when cached, without changing speech", async () => {
  const text = "Tell Zyntrix about Kubernetes. Ask zyntrix to call MARISOL.";
  const expected = speechGroups(text, "af_heart", vocab);
  const spelled = new Map();
  assert.deepEqual(speechGroups(text, "af_heart", vocab, spelled), expected);
  assert.deepEqual([...spelled.values()], ["Zyntrix", "Kubernetes", "MARISOL"]);
  const { speechWarning } = await import("../src/core/speech-warning.mjs");
  const warning = speechWarning(text, spelled);
  assert.match(warning, /Zyntrix, Kubernetes, MARISOL/);
  const receipt = receiptFor("speak", { path: "demo.wav", warning });
  assert.match(receipt.warning, /letter by letter/);
  assert.doesNotMatch(receipt.warning, /Zyntrix|MARISOL|Kubernetes|left out/);
  const mixed = receiptFor("speak", { path: "demo.wav", warning: speechWarning(text + " 你好", spelled) });
  assert.match(mixed.warning, /left out/);
  assert.match(mixed.warning, /letter by letter/);
  assert.doesNotMatch(mixed.warning, /Zyntrix|MARISOL|你好/);
});

test("ordinary words, initialisms and times do not trigger a spelling warning", () => {
  const spelled = new Map();
  speechGroups("Ask Maria and the team at 3 p.m. Use the USB, GPU, API, HTTP and SQL.", "bm_george", vocab, spelled);
  assert.deepEqual([...spelled.values()], []);
});

test("the local voice keeps the currency in euro prices", () => {
  for (const voice of ["af_heart", "bm_george"]) {
    const say = text => speechGroups(text, voice, vocab);
    assert.deepEqual(say("The café opens at nine for €5."), say("The café opens at nine for five euros."));
    assert.notDeepEqual(say("It costs €5."), say("It costs 5."));
    assert.deepEqual(say("€1 and €3.50."), say("One euro and three euros and fifty cents."));
  }
});

test("a script is voiced sentence by sentence, so no breath falls inside one", () => {
  const sentences = [
    "Dr. Lee keeps the harbor log in a blue notebook by the window.",
    "Every evening she writes down the wind, the tide and the name of each boat that comes in.",
    "The captain waits at the pier.",
    "By morning the fog has lifted, and the first ferry is already halfway to the island.",
    "Nobody hurries.",
  ];
  const spoken = speechGroups(sentences.join(" "), "af_heart", vocab);
  // One group is one stretch of speech, with a short silence after it.
  assert.deepEqual(spoken, sentences.map((s) => groups(phonemes(s, dictionary, false), vocab)[0]));
  assert.equal(spoken.length, sentences.length);
  // A sentence too long for one stretch still divides, and a line of dashes is passed over.
  assert.ok(speechGroups(`${"the tide turns and the boats come in, ".repeat(20)}then rest.`, "bm_george", vocab).length > 1);
  assert.equal(speechGroups("Wait here.\n---\nThen go.", "af_heart", vocab).length, 2);
});

test("describing a voice as the website labels it picks that voice", () => {
  for (const { id, name, reg, tone } of KOKORO_VOICES) {
    const gender = id[1] === "f" ? "female" : "male", label = `${name} (${id}, ${tone.toLowerCase()} ${reg} ${gender})`;
    assert.ok(VOICE_LIST.includes(label), `${label} in ${VOICE_LIST}`);
    for (const phrase of [id, name, tone, `${tone} ${reg} ${gender}`, `${tone.toLowerCase()} ${reg} ${gender} voice`, `a ${tone.toLowerCase()} voice`]) {
      assert.equal(resolveVoice(phrase), id, phrase);
    }
  }
  // Every voice, in the website's order, with its description resolving to it.
  assert.deepEqual(VOICES.map((v) => v.id), KOKORO_VOICES.map((v) => v.id));
  for (const voice of VOICES) assert.equal(resolveVoice(voice.description), voice.id, voice.description);
  // Other words still work, and still give way to a label that matches.
  assert.equal(resolveVoice("British male"), "bm_george");
  assert.equal(resolveVoice("warm female"), "af_heart");
  assert.equal(resolveVoice("soothing"), "af_bella");
  assert.equal(resolveVoice("deep US male"), "am_michael");
});

test("words the voice cannot read are left out, and text with none it can read is refused", async () => {
  assert.deepEqual(speechGroups("Hello 你好 friend. 世界和平。 Привет! Bye now.", "af_heart", vocab), speechGroups("Hello friend. Bye now.", "af_heart", vocab));
  await assert.rejects(speak({ text: "Привет, как дела?" }), { code: "invalid_input", message: "This voice reads English text only." });
});
