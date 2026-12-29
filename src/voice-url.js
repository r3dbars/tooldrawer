export function buildVoiceWebUrl(origin, text, voice, { article = false, audit = "" } = {}) {
  const target = new URL("/voice", origin);
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (trimmed && trimmed.length <= (article ? 8000 : 1200)) {
    target.hash = new URLSearchParams(article ? { n: trimmed.length, text: trimmed } : { text: trimmed }).toString();
  }
  if (typeof voice === "string" && voice && voice !== "af_heart") {
    target.searchParams.set("voice", voice);
  }
  if (audit) target.search += target.search ? "&" + audit.slice(1) : audit;
  if (target.href.length > (article ? 16384 : 2048)) target.hash = "";
  return target.toString();
}
