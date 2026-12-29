import { formatMomentsCsv } from "./core.js";

// The file is ready. A refused download says nothing about playback or trimming.
// save() reports the error and hosts handle their own cancelled saves.
export async function savePrepared(start, label, signal, say) {
  try {
    await start();
  } catch {
    if (!signal.aborted) say(`Could not download this file. Press ${label} to try again.`);
  }
}

// Keep the list and cancellation signal from the tap, even if the next search starts.
export async function saveMomentsList({ button, signal, found, settled, say, download }) {
  if (button.ariaBusy === "true") return;
  button.ariaBusy = "true";
  say("");
  try {
    await settled(found);
    if (signal.aborted) return;
    const csv = new Blob([formatMomentsCsv(found)], { type: "text/csv" });
    await savePrepared(() => download(csv), "Save list", signal, say);
  } catch {
    if (!signal.aborted) say("Could not prepare this list. Press Save list to try again.");
  } finally {
    button.ariaBusy = "false";
  }
}
