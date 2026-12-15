// Sandboxed chats can give the child an opaque origin, even when its HTTPS
// URL is allowed. Bootstrap with an empty port, never a draft. Require proof
// of the random fragment on that port before the engine may receive inputs.
const ORIGIN = "https://tooldrawer.app";
const ENGINE_URL = ORIGIN + "/voice-engine.html";
const HANDSHAKE = "tooldrawer-voice-v1";
const NONCE_WORDS = new Uint32Array(4);

export function voiceFrame() {
  const frame = document.createElement("iframe");
  frame.title = "ToolDrawer local speech engine";
  frame.hidden = true;
  frame.referrerPolicy = "no-referrer";
  const opaque = self.origin === "null";
  let nonce = "";
  if (opaque) {
    crypto.getRandomValues(NONCE_WORDS);
    nonce = NONCE_WORDS[0] + "-" + NONCE_WORDS[1] + "-" + NONCE_WORDS[2] + "-" + NONCE_WORDS[3];
    frame.src = ENGINE_URL + "#" + nonce;
  } else {
    frame.src = ENGINE_URL;
  }
  const { port1, port2 } = new MessageChannel();
  const channel = {
    postMessage(message) {
      void message;
      throw new Error("Voice frame did not confirm the connection");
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
    if (event.effectiveDirective === "frame-src" && event.blockedURI.startsWith(ORIGIN)) blocked("FrameDenied");
  }
  function forward(event) {
    channel.onmessage?.(event);
  }
  function send(message) {
    port1.postMessage(message);
  }
  port1.onmessage = event => {
    const data = event.data;
    if (opaque && data?.proof !== nonce) return blocked("VoiceHandshakeError");
    if (!data?.started) return blocked(data?.errorName === "CompileError" ? "CompileError" : "VoiceHandshakeError");
    channel.postMessage = send;
    port1.onmessage = forward;
    channel.onmessage?.(event);
  };
  port1.onmessageerror = frame.onerror = () => blocked("VoiceHandshakeError");
  document.addEventListener("securitypolicyviolation", violation);
  frame.onload = () => {
    frame.onload = null;
    frame.contentWindow.postMessage(HANDSHAKE, opaque ? "*" : ORIGIN, [port2]);
  };
  document.body.append(frame);
  return channel;
}
