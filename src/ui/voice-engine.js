// First-party, browser-only Kokoro engine for hosts that permit an embedded
// ToolDrawer frame. No ambient messaging after the initial port transfer.
import { createEngine } from "../tools/engine.js";
import { canCompile } from "../tools/capabilities.js";

function connect(event) {
  if (self === top || event.source !== parent || event.data !== "tooldrawer-voice-v1" || event.ports.length !== 1) return;
  removeEventListener("message", connect);
  const [port] = event.ports;
  const proof = location.hash.slice(1);
  if (!canCompile()) {
    port.postMessage({ error: "Local speech unavailable", errorName: "CompileError", proof });
    return;
  }
  const engine = createEngine("voice");
  engine.setSmallModel(true);
  port.onmessage = async ({ data }) => {
    const input = data?.input;
    if (data?.kind !== "voice" || !input) return;
    if (input.prepare !== true && !(typeof input.text === "string" && input.text.length <= 220 &&
        /^(af_(heart|bella|nova|sky)|am_(adam|michael)|bf_emma|bm_george)$/.test(input.voice))) return;
    try {
      const result = await engine.run(input, progress => port.postMessage({ progress }));
      port.postMessage({ result }, result.audio ? [result.audio.buffer, result.peaks.buffer] : []);
    } catch {
      port.postMessage({ error: "Could not run Kokoro in this chat.", errorName: input.prepare ? "VoiceLoadError" : "VoiceSynthesisError" });
    }
  };
  port.postMessage({ started: true, proof });
}
addEventListener("message", connect);
