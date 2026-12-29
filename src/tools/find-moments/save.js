// The file is ready. A refused download says nothing about playback or trimming.
// save() reports the error and hosts handle their own cancelled saves.
export async function savePrepared(start, label, signal, say) {
  try {
    await start();
  } catch {
    if (!signal.aborted) say(`Could not download this file. Press ${label} to try again.`);
  }
}
