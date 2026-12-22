// The Edit Video analysis worker. It is bundled to /edit-video-runtime/worker.js,
// next to the libraries it loads, and does one job: the page ends it afterwards.
import { fetchVideoAsset } from "./assets.js";
import { describeFailure } from "./failure.js";
import { analyzeSpeech } from "./precise.js";

const base = new URL("./", import.meta.url).href;

self.onmessage = async ({ data }) => {
  // Cancelling ends this worker, so nothing ever aborts this signal.
  const { signal } = new AbortController();
  try {
    const result = await analyzeSpeech(data.pcm, (message) => self.postMessage({ message }), signal, {
      base, wordsOnly: data.wordsOnly, fetchAsset: fetchVideoAsset, note: (load) => self.postMessage({ load }),
    });
    self.postMessage({ result });
  } catch (error) {
    self.postMessage({ failure: describeFailure(error) });
  }
};
