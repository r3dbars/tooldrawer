import { keepOriginalKokoro, ORIGINAL_KOKORO_PARAM } from "./kokoro-original-guard.js";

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
  frame.src = origin + "/voice-engine.html" + (keepOriginalKokoro() ? "?" + ORIGINAL_KOKORO_PARAM : "") +
    (opaque ? "#" + nonce : "");
  const { port1, port2 } = new MessageChannel();
  let connected = false;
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
  function blocked(errorName) {
    channel.onmessage?.({ data: { error: "Voice frame unavailable", errorName } });
  }
  function violation(event) {
    if (event.effectiveDirective === "frame-src" && event.blockedURI.startsWith(origin)) blocked("FrameDenied");
  }
  port1.onmessage = event => {
    if (!connected) {
      if (opaque && event.data?.proof !== nonce) return blocked("VoiceHandshakeError");
      if (!event.data?.started) return blocked(event.data?.errorName === "CompileError" ? "CompileError" : "VoiceHandshakeError");
      connected = true;
    }
    channel.onmessage?.(event);
  };
  port1.onmessageerror = frame.onerror = () => blocked("VoiceHandshakeError");
  document.addEventListener("securitypolicyviolation", violation);
  frame.onload = () => {
    frame.onload = null;
    frame.contentWindow.postMessage("tooldrawer-voice-v1", opaque ? "*" : origin, [port2]);
  };
  document.body.append(frame);
  return channel;
}
