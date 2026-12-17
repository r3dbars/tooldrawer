import { reportError } from "../ui/metrics.js";

// Fixed reasons for each handshake failure. The engine only sees errorName,
// so report the specific cause here, once per frame.
const FAILURES = {
  denied: ["Voice frame blocked by frame-src", "csp_blocked"],
  proof: ["Voice frame proof did not match", "sandbox_blocked"],
  compile: ["Voice frame could not compile WebAssembly", "wasm_compile", "CompileError"],
  start: ["Voice frame did not start", "worker_failed"],
  message: ["Voice frame message could not be read", "worker_failed", "DataCloneError"],
  load: ["Voice frame failed to load", "fetch_failed"],
};

// Sandboxed chats can give the child an opaque origin, even when its HTTPS
// URL is allowed. Bootstrap with an empty port, never a draft. Require proof
// of the random fragment on that port before the engine may receive inputs.
export function voiceFrame() {
  const origin = "https://tooldrawer.app";
  const frame = document.createElement("iframe");
  frame.title = "ToolDrawer local speech engine";
  frame.hidden = true;
  frame.referrerPolicy = "no-referrer";
  const opaque = self.origin === "null";
  const nonce = opaque ? crypto.getRandomValues(new Uint32Array(4)).join("-") : "";
  frame.src = origin + "/voice-engine.html" + (opaque ? "#" + nonce : "");
  const { port1, port2 } = new MessageChannel();
  let connected = false, reported = false;
  const channel = {
    postMessage(message) {
      if (!connected) throw new Error("Voice frame did not confirm the connection");
      port1.postMessage(message);
    },
    terminate() {
      document.removeEventListener("securitypolicyviolation", violation);
      frame.onload = frame.onerror = port1.onmessage = port1.onmessageerror = null;
      port1.close();
      frame.remove();
    },
  };
  function blocked(errorName, reason) {
    if (!reported && reason) {
      reported = true;
      try {
        const [message, code, name] = FAILURES[reason];
        reportError("worker", Object.assign(new Error(message), { code }, name ? { name } : {}), { tool: "voice" });
      } catch {}
    }
    channel.onmessage?.({ data: { error: "Voice frame unavailable", errorName } });
  }
  function violation(event) {
    if (event.effectiveDirective === "frame-src" && event.blockedURI.startsWith(origin)) blocked("FrameDenied", "denied");
  }
  port1.onmessage = event => {
    if (!connected) {
      if (opaque && event.data?.proof !== nonce) return blocked("VoiceHandshakeError", "proof");
      if (!event.data?.started) return event.data?.errorName === "CompileError"
        ? blocked("CompileError", "compile") : blocked("VoiceHandshakeError", "start");
      connected = true;
    }
    channel.onmessage?.(event);
  };
  port1.onmessageerror = () => blocked("VoiceHandshakeError", "message");
  frame.onerror = () => blocked("VoiceHandshakeError", "load");
  document.addEventListener("securitypolicyviolation", violation);
  frame.onload = () => {
    frame.onload = null;
    frame.contentWindow.postMessage("tooldrawer-voice-v1", opaque ? "*" : origin, [port2]);
  };
  document.body.append(frame);
  return channel;
}
