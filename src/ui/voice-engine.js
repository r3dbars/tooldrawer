// First-party, browser-only Kokoro engine for hosts that permit an embedded
// ToolDrawer frame. No ambient messaging after the initial port transfer.
import { createEngine, onlySmallVoiceCached, preferSmallVoice } from "../tools/engine.js";
import { canCompile } from "../tools/capabilities.js";
import { KOKORO_VOICES } from "../tools/kokoro-voices.js";

const VOICES = new Set(KOKORO_VOICES.map(voice => voice.id));

function connect(event) {
  if (self === top || event.source !== parent || event.data !== "tooldrawer-voice-v1" || event.ports.length !== 1) return;
  removeEventListener("message", connect);
  const [port] = event.ports;
  const post = (...args) => port.postMessage(...args);
  const proof = location.hash.slice(1);
  if (!canCompile()) return post({ error: "Local speech unavailable", errorName: "CompileError", proof });
  // This frame bundles no reporting client. The engine sends its bounded
  // telemetry notes ({type:"td"}, messages already scrubbed) over the port, and
  // the outer page's engine reports them as its own timeline (engine.js relay).
  const engine = createEngine("voice", { relay: note => post(note) });
  // Probe hardware inside the execution frame. The outer chat may have
  // different WebGPU and storage permissions. Reuse downloaded CPU weights.
  // A fresh opaque card may have no persistent cache. For a short draft
  // avoid downloading the full GPU model solely to read a few words.
  let selection;
  async function select(input) {
    const short = !!proof && input.prepare === true && input.short === true;
    if (preferSmallVoice() || await onlySmallVoiceCached(short)) engine.setSmallModel(true);
  }
  const onProgress = progress => post({ progress });
  port.onmessage = async ({ data }) => {
    const input = data?.input;
    if (data?.kind !== "voice" || !input) return;
    if (input.prepare !== true && !(typeof input.text === "string" && input.text.length <= 220 && VOICES.has(input.voice)))
      return post({ error: "Unknown voice, or text over 220 characters", errorName: "VoiceSynthesisError" });
    try {
      // A failed choice must not stick: the next message tries again.
      await (selection ??= select(input).catch(error => { selection = null; throw error; }));
      const result = await engine.run(input, onProgress);
      post({ result }, result.audio ? [result.audio.buffer, result.peaks.buffer] : []);
    } catch {
      post({ error: "Could not run Kokoro in this chat.", errorName: input.prepare ? "VoiceLoadError" : "VoiceSynthesisError" });
    }
  };
  post({ started: true, proof });
}
addEventListener("message", connect);
