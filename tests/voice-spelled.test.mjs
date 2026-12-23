import test from "node:test";
import assert from "node:assert/strict";
import { createVoiceHarness, flush } from "./voice-harness.mjs";
import { KOKORO_VOICES } from "../src/tools/voice.js";
import { createVoiceRuntime } from "../src/tools/kokoro-js/runtime.js";
import { nativeQueue, spelledNote } from "../src/ui/grok-voice.js";
import { onDiagnostic } from "../src/ui/metrics.js";

// The chat's JavaScript voice, run for real except for the sound itself. The
// dictionary holds only these words, so any other is read letter by letter.
function letterVoice(asked, breaksOn) {
  const known = "tell about ask to call the red kite flew zin tricks".split(" ");
  const vocab = Object.fromEntries(Array.from({ length: 0x400 }, (_, i) => [String.fromCharCode(i), i + 1]));
  const assets = new Map([
    ["onnx/model_quantized.onnx", Uint8Array.of(0x3a, 0)],
    ["tokenizer.json", new TextEncoder().encode(JSON.stringify({ model: { vocab } }))],
    ["dictionary", Object.fromEntries(known.map(word => [word, "AH0"]))],
    ...KOKORO_VOICES.map(({ id }) => ["voices/" + id + ".bin", new Uint8Array(510 * 1024)]),
  ]);
  return {
    matches: () => true, nativeQueue, spelledNote, hintVoice() {},
    dataAudio: async () => "data:audio/wav;base64,",
    async localWorker() {
      const run = createVoiceRuntime(async () => new Float32Array(24000).fill(0.4), () => {}, undefined, assets);
      const port = {
        async postMessage({ input }) {
          if (input.text) asked.push(input.text);
          try {
            if (breaksOn?.test(input.text)) throw Error("stopped");
            port.onmessage?.({ data: { result: await run(input) } });
          } catch { port.onmessage?.({ data: { error: "Speech failed" } }); }
        },
        terminate() {},
      };
      // Let the engine attach onmessage, then start on the same queue flush() drains.
      // A zero-delay timer can still be waiting after hundreds of immediate callbacks.
      setImmediate(() => port.onmessage?.({ data: { started: true } }));
      return port;
    },
  };
}

test("a chat voice that reads a word letter by letter names it, and only for the script on screen", async t => {
  // This chat blocks WebAssembly, which is why it uses the JavaScript voice. The
  // panel checks once per process, so this case has its own file.
  t.mock.method(WebAssembly, "Module", function () { throw new WebAssembly.CompileError("blocked"); });
  const asked = [], sent = [], events = [];
  t.after(onDiagnostic(event => events.push(event)));
  const { container, tool } = createVoiceHarness(t, { chat: true, grokVoice: letterVoice(asked), sent });
  const [note, play, send] = ["#v-skips", "#v-playBtn", "#v-sendBtn"].map(s => container.querySelector(s));
  const listen = async () => { play.click(); await flush(); };

  tool.applyInput({ text: "Tell Zyntrix about Kubernetes. Ask zyntrix to call MARISOL." });
  assert.equal(note.hidden, true, "nothing is claimed before the voice reads it");
  await listen();
  assert.deepEqual(asked, ["Tell Zyntrix about Kubernetes.", "Ask zyntrix to call MARISOL."], "the voice gets the same words");
  assert.equal(note.hidden, false);
  assert.equal(note.textContent, "This voice spelled out Zyntrix, Kubernetes, and MARISOL. Try writing them the way they sound.");

  // Fix one sentence. The other comes from the saved take and still says so.
  asked.length = 0;
  tool.applyInput({ text: "Tell Zin Tricks about the red kite. Ask zyntrix to call MARISOL." });
  assert.equal(note.hidden, true, "an edit clears the old words");
  await listen();
  assert.deepEqual(asked, ["Tell Zin Tricks about the red kite."]);
  assert.equal(note.textContent, "This voice spelled out zyntrix and MARISOL. Try writing them the way they sound.");

  // Back to the first script: the whole take is saved, so nothing runs.
  asked.length = 0;
  tool.applyInput({ text: "Tell Zyntrix about Kubernetes. Ask zyntrix to call MARISOL." });
  assert.match(note.textContent, /Zyntrix, Kubernetes, and MARISOL/);
  await listen();
  assert.deepEqual(asked, []);
  assert.match(note.textContent, /Zyntrix, Kubernetes, and MARISOL/);

  tool.applyInput({ voice: "bm_george" });
  assert.equal(note.hidden, true, "another voice has read nothing yet");

  tool.applyInput({ text: "Tell Zyntrix 你好 about the kite." });
  assert.equal(note.textContent, "This voice reads English text only. It skips 你好.");
  await listen();
  assert.equal(note.textContent, "This voice reads English text only. It skips 你好. This voice spelled out Zyntrix. Try writing it the way it sounds.");

  tool.applyInput({ text: "The red kite flew." });
  await listen();
  assert.equal(note.hidden, true, "ordinary words say nothing");

  // The words stay in the card: not in a report, and not in a share beyond the script itself.
  tool.applyInput({ text: "Ask Kubernetes." });
  await listen();
  assert.match(note.textContent, /Kubernetes/);
  send.click();
  await flush();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].structured.text, "Ask Kubernetes.");
  assert.doesNotMatch(JSON.stringify(sent), /letter by letter|spelled out/);
  assert.ok(events.length > 0, "reports were captured");
  assert.doesNotMatch(JSON.stringify(events), /zyntrix|kubernetes|marisol|letter by letter|spelled/i);
});

test("a voice that stops part way takes its note with it", async t => {
  t.mock.method(WebAssembly, "Module", function () { throw new WebAssembly.CompileError("blocked"); });
  const asked = [];
  const { container, tool } = createVoiceHarness(t, { chat: true, grokVoice: letterVoice(asked, /kite/) });
  tool.applyInput({ text: "Tell Zyntrix. Ask about the red kite." });
  container.querySelector("#v-playBtn").click();
  await flush();
  assert.equal(asked.length, 2, "the first sentence was read");
  assert.equal(container.querySelector("#v-alternate").hidden, false, "another voice is offered");
  assert.equal(container.querySelector("#v-skips").hidden, true, "that voice has its own way with names");
});

test("the list of spelled words is short and says each word once", () => {
  assert.equal(spelledNote([]), "");
  assert.equal(spelledNote(["Priya"]), "This voice spelled out Priya. Try writing it the way it sounds.");
  assert.equal(spelledNote(["Priya", "priya", "Zyntrix", "Kubernetes", "Marisol", "x".repeat(40)]),
    "This voice spelled out Priya, Zyntrix, Kubernetes, and 2 more. Try writing them the way they sound.");
  assert.equal(spelledNote(["x".repeat(40)]).match(/x+…/)[0].length, 21);
});
