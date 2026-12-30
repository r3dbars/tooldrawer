// The server forks with the same --import. Replace only the model entry point.
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { LOAD } from "../../src/core/batch-execute.mjs";
import { writeOutputFile } from "../../src/core/io.mjs";

globalThis.fetch = async () => { throw Error("Unexpected network access"); };

LOAD.speak = async () => {
  // Hold the import until the parent sends its cancellation.
  process.send({ loading: true });
  await once(process, "message");
  return () => { throw Error("Tool started after cancellation"); };
};

let late;
LOAD.transcribe = async () => async ({ inputPath, outputPath, overwrite, signal, onProgress, offline }) => {
  if (!offline) throw Error("Expected offline input");
  if (outputPath) {
    return writeOutputFile(outputPath, "New transcript", {
      overwrite, signal,
      beforeCommit() {
        onProgress({ message: "Staged" });
        return once(signal, "abort");
      },
    });
  }
  if (inputPath === "blocked.wav") {
    onProgress({ message: String(process.pid) });
    // Synchronous work prevents both the SIGTERM and disconnect handlers running.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8000);
  } else if (inputPath === "first.wav") {
    late = () => onProgress({ message: "Stale" });
    onProgress({ message: "First" });
    await once(signal, "abort");
  } else {
    onProgress({ message: "Second" });
    late();
    await delay(1400);
  }
  return { text: "Finished" };
};
