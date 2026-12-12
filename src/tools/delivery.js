// Serialized into dedicated workers. Keep the libraries' original Cache Storage
// keys, so switching hosts never invalidates previously downloaded models.
export function installDelivery(lock, scope) {
  const send = scope.fetch.bind(scope);
  const files = new Map();
  for (const [model, { files: entries, revision, repo, base }] of Object.entries(lock)) {
    if (base) continue; // Tesseract manages its own language files.
    const root = "https://huggingface.co/" + (repo || "onnx-community/" + model) + "/resolve/";
    for (const [name, file] of Object.entries(entries)) {
      const source = root + revision + "/" + name;
      const key = root + "main/" + name;
      const object = "https://models.tooldrawer.app/v1/" + file.sha256 + ".bin";
      files.set(key, { ...file, source, object });
    }
  }

  // R2 stores one object per file. Validate the old 4 MiB checksums as bytes
  // arrive, bounding memory and preserving progress on large, slow downloads.
  function checkedBody(response, file) {
    const stride = 4 * 1024 * 1024;
    let block, used = 0, remaining = file.bytes, index = 0;
    return response.body.pipeThrough(new TransformStream({
      async transform(chunk, stream) {
        if (chunk.length > remaining) throw new Error("Unexpected model download size");
        for (let offset = 0; offset < chunk.length;) {
          block ??= new Uint8Array(Math.min(stride, remaining));
          const count = Math.min(block.length - used, chunk.length - offset);
          block.set(chunk.subarray(offset, offset + count), used);
          offset += count;
          used += count;
          remaining -= count;
          if (used === block.length) {
            const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", block));
            if (btoa(String.fromCharCode(...hash)) !== file.parts[index++]) {
              throw new Error("Corrupt model download");
            }
            stream.enqueue(block);
            block = null;
            used = 0;
          }
        }
      },
      flush() {
        if (remaining || index !== file.parts.length) throw new Error("Incomplete model download");
      },
    }));
  }

  scope.fetch = async (input, options) => {
    const url = typeof input === "string" ? input : input?.url ?? input?.href;
    const file = files.get(url);
    if (!file || (options?.method ?? input?.method ?? "GET") !== "GET" || options?.signal) return send(input, options);
    const headers = new Headers(options?.headers ?? input?.headers);
    if (headers.get("range") === "bytes=0-0" && !headers.has("authorization")) {
      return new Response(null, { headers: { "content-length": String(file.bytes) } });
    }
    if (!headers.keys().next().done) return send(input, options);
    if (scope.onlyCachedModels) throw new Error("Skipped uncached model download");

    // Each worker owns one file entry per URL. Share verified bytes, never a stream.
    const data = file.parts.length === 1 && !input?.signal
      ? await (file.pending ??= download(file).finally(() => { delete file.pending; }))
      : await download(file);
    return new Response(data, { headers: { "content-length": String(file.bytes) } });
  };

  async function download(file) {
    // Only switch hosts before handing the response to the model loader.
    // A failed or truncated stream must never be saved as a successful model.
    for (const target of [file.object, file.source]) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const response = await send(target, { credentials: "omit", signal: controller.signal });
        if (response.status !== 200 || !response.body) {
          throw new Error("Model download failed with HTTP " + response.status);
        }
        clearTimeout(timeout);
        const body = checkedBody(response, file);
        // Kokoro's voice loader can cache even a bad response. Verify small
        // files before returning them so a bad mirror can use the backup.
        return file.parts.length === 1 ? await new Response(body).arrayBuffer() : body;
      } catch (error) {
        controller.abort();
        if (target === file.source) throw error;
      } finally {
        clearTimeout(timeout);
      }
    }
  }
}
