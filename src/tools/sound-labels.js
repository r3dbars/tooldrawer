// How Find a Sound labels a recording, shared with the quality benchmark (scripts/bench) so it
// scores the labels the panel shows. Pure, no imports.

// The pinned sound classifier and how many labels the panel keeps for each second. The file and
// its digest stay one "url", "sha256" pair, the form scripts/model-labels.mjs reads.
const [url, sha256] = ["https://storage.googleapis.com/mediapipe-models/audio_classifier/yamnet/float32/1/yamnet.tflite",
  "4d8b4a53282dc83ef04e3e7dbc4fbc98082e34e44ed798e16c3a0cdd4c584faf"];
export const YAMNET = {
  bundle: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-audio@0.10.21/",
  // SHA-256 of bundle + "audio_bundle.mjs", the runtime verifiedImport loads.
  bundleSha256: "ea4cc2b0f41e915901e1a904eb99d79b3e238c19b3f9fb43e94e7f1586260f1c",
  url,
  sha256,
  bytes: 4126810,
  maxResults: 4,
};

// One event per second of audio, the last frame padded with silence. classify(frame, rate)
// returns the frame's categories, best first; step(i) runs before each frame.
export async function labelFrames(pcm, rate, classify, step) {
  const events = [];
  for (let i = 0; i < pcm.length; i += rate) {
    step?.(i);
    const frame = new Float32Array(rate);
    frame.set(pcm.subarray(i, i + rate));
    const labels = classify(frame, rate);
    events.push({
      start: i / rate,
      end: Math.min(i + rate, pcm.length) / rate,
      text: labels.map((c) => c.categoryName).join(" · "),
    });
    if (events.length % 5 === 0) await new Promise((r) => setTimeout(r, 0));
  }
  return events;
}
