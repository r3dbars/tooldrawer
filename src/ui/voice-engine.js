// First-party, browser-only Kokoro engine for hosts that permit an embedded
// ToolDrawer frame. No ambient messaging after the initial port transfer.
import { createEngine, onlySmallVoiceCached, preferSmallVoice } from "../tools/engine.js";
import { canCompile } from "../tools/capabilities.js";

const VOICE_RE = /^(af_(heart|bella|nova|sky)|am_(adam|michael)|bf_emma|bm_george)$/;

function connect(event) {
  if (self === top || event.source !== parent || event.data !== "tooldrawer-voice-v1" || event.ports.length !== 1) return;
  removeEventListener("message", connect);
  const [port] = event.ports;
  const post = (...args) => port.postMessage(...args);
  const proof = location.hash.slice(1);
  if (!canCompile()) return post({ error: "Local speech unavailable", errorName: "CompileError", proof });
  const engine = createEngine("voice");
  // Probe hardware inside the execution frame. The outer chat may have
  // different WebGPU and storage permissions. Reuse downloaded CPU weights.
  let selection = preferSmallVoice()
    ? engine.setSmallModel(true)
    : onlySmallVoiceCached().then(cached => {
        if (cached) engine.setSmallModel(true);
        selection = 0;
      });
  const onProgress = progress => post({ progress });
  port.onmessage = async ({ data }) => {
    const input = data?.input;
    if (data?.kind !== "voice" || !input) return;
    if (input.prepare !== true && !(typeof input.text === "string" && input.text.length <= 220 && VOICE_RE.test(input.voice))) return;
    try {
      if (selection) await selection;
      const result = await engine.run(input, onProgress);
      post({ result }, result.audio ? [result.audio.buffer, result.peaks.buffer] : []);
    } catch {
      post({ error: "Could not run Kokoro in this chat.", errorName: input.prepare ? "VoiceLoadError" : "VoiceSynthesisError" });
    }
  };
  post({ started: true, proof });
}
addEventListener("message", connect);
