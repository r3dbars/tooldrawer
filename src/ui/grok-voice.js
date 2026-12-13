// Grok Bot permits local JavaScript workers and data: audio, but the
// desktop card cannot navigate a nested player or compile WebAssembly.
export async function localWorker(signal) {
  const response = await fetch("https://tooldrawer.app__KOKORO_JS_PATH__", {
    integrity: "sha256-__KOKORO_JS_HASH__", credentials: "omit", signal,
  });
  if (!response.ok) throw Error("Worker download failed");
  const script = await response.blob();
  signal.throwIfAborted();
  const url = URL.createObjectURL(script);
  try { return new Worker(url, { name: "Kokoro" }); }
  finally { setTimeout(() => URL.revokeObjectURL(url), 15000); }
}

export function dataAudio(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
