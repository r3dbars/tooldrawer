// Only used after Play or WAV when the MCP view can't compile WebAssembly.
// The host must grant this exact frame origin. Don't put drafts in URLs or
// send them through the chat bridge. A private port carries PCM back to Voice.
export function voiceFrame() {
  const origin = "https://tooldrawer.app";
  const frame = document.createElement("iframe");
  frame.title = "ToolDrawer local speech engine";
  frame.hidden = true;
  frame.referrerPolicy = "no-referrer";
  frame.src = origin + "/voice-engine.html";
  const { port1, port2 } = new MessageChannel();
  const blocked = () => port1.onmessage?.({ data: { error: "Voice frame unavailable", errorName: "FrameError" } });
  function violation(event) {
    if (event.effectiveDirective === "frame-src" && event.blockedURI.startsWith(origin)) blocked();
  }
  document.addEventListener("securitypolicyviolation", violation);
  frame.onerror = blocked;
  frame.onload = () => {
    frame.onload = null;
    frame.contentWindow.postMessage("tooldrawer-voice-v1", origin, [port2]);
  };
  port1.terminate = () => {
    document.removeEventListener("securitypolicyviolation", violation);
    frame.onload = frame.onerror = null;
    port1.close();
    frame.remove();
  };
  document.body.append(frame);
  return port1;
}
