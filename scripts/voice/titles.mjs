// The Voice sweep's required test titles. Kept apart from qa.mjs so the gate and the
// score collector can read them without importing the sweep script: qa.mjs imports the
// collector while it runs, and a cycle back to it never settles (Node exits with code 13).
const essential = [
  "ChatGPT reports a save timeout",
  "ChatGPT consent, Worker", "ChatGPT late consent links",
  "ChatGPT late consent leaves a prefill", "ChatGPT late consent leaves a result",
  "ChatGPT reports blocked", "early stream records", "voice sample helpful feedback",
];
export function requiredTitles(mode) {
  return mode==="bench" ? ["repeated navigation and click"] :
    mode==="quick" ? essential : [...essential, "ChatGPT plays Nova", "all twelve voices", "autoplay denied once", "web choice gates reports",
      "ChatGPT direct results", "ChatGPT routed results", "Voice keeps typed content out of requests, URLs and web storage",
      "full underrun while synthesizing", "take that finishes after opting in", "editing a local sample",
      "Duo preserves edits", "CPU Voice WAV roundtrips"];
}
