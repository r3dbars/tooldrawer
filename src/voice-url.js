export function buildVoiceWebUrl(origin, text, voice) {
  const target = new URL("/voice", origin);
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (trimmed && trimmed.length <= 1200) {
    target.hash = new URLSearchParams({ text: trimmed }).toString();
  }
  if (typeof voice === "string" && voice && voice !== "af_heart") {
    target.searchParams.set("voice", voice);
  }
  if (target.href.length > 2048) target.hash = "";
  return target.toString();
}
