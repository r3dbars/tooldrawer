// What a tool list says in a chat that blocks WebAssembly. File tools cannot run
// there. Speech runs in the plain JavaScript engines (grok-voice.js), where that
// chat is recognized. `limits` is undefined wherever nothing is blocked.

// That voice engine reads the larger model file, not the one in DOWNLOAD_SIZE.
const JS_VOICE_SIZE = "62 MB";

export function chatRow(id, limits) {
  if (!limits) return {};
  if (id !== "voice" && id !== "transcribe") return { blocked: true };
  if (!limits.grok) return {};
  return {
    ...(id === "voice" && { size: JS_VOICE_SIZE }),
    ...(!limits.saves && { output: id === "voice" ? "Listen here · WAV on the website" : "Text to copy" }),
  };
}
