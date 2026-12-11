// Runs only in our dedicated model worker. The libraries check their own
// Cache Storage first, so existing users retain their full-model cache keys.
// No page-wide fetch changes, request data forwarding, or service worker.
export function installDelivery(lock, scope) {
  const send = scope.fetch.bind(scope);
  const files = new Map();
  for (const [model, { files: entries, revision }] of Object.entries(lock)) {
    const root = "https://huggingface.co/onnx-community/" + model + "/resolve/";
    for (const [name, file] of Object.entries(entries)) {
      files.set(root + "main/" + name, { ...file, source: root + revision + "/" + name });
    }
  }
  const origin = /^https?:\/\/(?:127\.0\.0\.1|localhost|(?:www\.)?tooldrawer\.app)(?::\d+)?$/.test(scope.location.origin)
    ? scope.location.origin : "https://tooldrawer.app";
  const parallel = (scope.navigator.connection?.downlink ?? 10) < 3 ? 1 : 3;
  async function readPart(hash, signal) {
    const hex = Array.from(atob(hash), c => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
    const url = origin + "/models/" + hex + ".bin";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await send(url, {
          signal, integrity: "sha256-" + hash, credentials: "omit",
          cache: attempt ? "reload" : "default",
        });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error("Model download failed with HTTP " + response.status);
        return new Uint8Array(await response.arrayBuffer());
      } catch (error) {
        if (signal.aborted || attempt) throw error;
      }
    }
  }

  scope.fetch = async (input, options) => {
    const url = typeof input === "string" ? input : input?.url ?? input?.href;
    const file = files.get(url);
    if (!file || (options?.method ?? input?.method ?? "GET") !== "GET" || options?.signal) return send(input, options);
    const headers = new Headers(options?.headers ?? input?.headers);
    // Transformers 4 probes every file with a one-byte GET just to ask its size.
    if (headers.get("range") === "bytes=0-0" && !headers.has("authorization")) {
      return new Response(null, { headers: { "content-length": String(file.bytes) } });
    }
    if (!headers.keys().next().done) return send(input, options);

    if (scope.onlyCachedModels) throw new Error("Skipped uncached model download");
    const controller = new AbortController();
    const pending = [];
    let index = 0;
    function fill() {
      while (pending.length < parallel && index < file.parts.length) {
        // Capture failures immediately even when an earlier piece is slower.
        pending.push(readPart(file.parts[index++], controller.signal).catch(error => ({ error })));
      }
    }
    fill();
    const first = await pending.shift();
    if (!first || first.error) {
      // A local checkout may have no static assets. A chat host can also
      // restrict their origin. Keep the original provider as a backup.
      controller.abort();
      const fallback = await send(file.source);
      if (!fallback.ok) throw new Error("Model download failed with HTTP " + fallback.status);
      if (file.parts.length === 1) {
        const bytes = await fallback.arrayBuffer();
        const hash = await crypto.subtle.digest("SHA-256", bytes);
        if (btoa(String.fromCharCode(...new Uint8Array(hash))) !== file.parts[0]) {
          throw new Error("Corrupt model download");
        }
        return new Response(bytes, { headers: { "content-length": String(file.bytes) } });
      }
      // Bound the source response too. A clean early EOF must not become
      // a zero-padded model in Transformers' cache.
      let total = 0;
      const verified = fallback.body.pipeThrough(new TransformStream({
        transform(chunk, stream) {
          total += chunk.byteLength;
          if (total > file.bytes) throw new Error("Unexpected model download size");
          stream.enqueue(chunk);
        },
        flush() {
          if (total !== file.bytes) throw new Error("Incomplete model download");
        },
      }));
      return new Response(verified, { headers: { "content-length": String(file.bytes) } });
    }
    let received = first.byteLength;
    fill();
    const body = new ReadableStream({
      start(stream) { stream.enqueue(first); },
      async pull(stream) {
        if (!pending.length) {
          if (received !== file.bytes) throw new Error("Incomplete model download");
          return stream.close();
        }
        const part = await pending.shift();
        if (!part || part.error) {
          controller.abort();
          throw new Error("Model download interrupted. Please retry.");
        }
        received += part.byteLength;
        stream.enqueue(part);
        fill();
      },
      cancel() { controller.abort(); },
    });
    return new Response(body, { headers: {
      "content-type": "application/octet-stream",
      "content-length": String(file.bytes),
    } });
  };
}
