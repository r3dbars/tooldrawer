// Classic worker, direct downloads only. The engine selects this source after
// consent, never on a relay error. It verifies each block before writing OPFS.
(() => {
  const revision = "e7b7dc27f91deacad38e78976d1f2b499d76a294";
  const base = "https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/resolve/" + revision + "/";
  const block = 4 * 1024 ** 2;
  // Only these exact paths and ranges can leave the worker, even if the
  // manifest and worker came from different builds.
  const sizes = {
    "text_encoder/model-00001-of-00002.safetensors": 4967215360,
    "text_encoder/model-00002-of-00002.safetensors": 3077766632,
    "tokenizer/tokenizer.json": 11422654,
    "transformer/diffusion_pytorch_model.safetensors": 7751109744,
    "vae/diffusion_pytorch_model.safetensors": 168120878,
  };

  // Fetch follows signed redirects internally. Check the final destination
  // before reading. Worker connect-src must also restrict redirect hops.
  function allowed(url, requested) {
    if (url === requested) return true;
    const target = new URL(url);
    return !target.username && !target.password && [
      "https://cas-bridge.xethub.hf.co",
      "https://us.aws.cdn.hf.co",
      "https://eu.aws.cdn.hf.co",
      "https://cdn-lfs.hf.co",
      "https://cdn-lfs-us-1.hf.co",
      "https://cdn-lfs-eu-1.hf.co",
    ].includes(target.origin) && target.protocol === "https:";
  }

  // Cache one verified-length range per dedicated worker. A seek drops it.
  // Return a copy of only the requested block for the engine's SHA check.
  let windowBytes;
  self.fetchFluxPart = async function (name, index, manifest, signal) {
    if (manifest?.revision !== revision || typeof name !== "string" ||
        !Object.hasOwn(sizes, name) || manifest.files?.[name]?.bytes !== sizes[name] ||
        !Number.isSafeInteger(index) || index < 0 || index >= Math.ceil(sizes[name] / block))
      throw Error("Incomplete model manifest. Reload and try again.");

    if (signal?.aborted) throw Error("Download interrupted. Retry to resume.");
    const start = index * block;
    const end = Math.min(start + block, sizes[name]);
    if (windowBytes?.name !== name || windowBytes.next !== start) {
      windowBytes = null;
      const limit = Math.min(start + 16 * block, sizes[name]);
      let bytes;
      try {
        bytes = await download(name, start, limit, signal);
      } catch (error) {
        // One smaller request to the identical pin on a partial window.
        // Never switch sources or retry cancellation or policy failures.
        if (!(error instanceof PartialWindow) || limit === end || signal?.aborted)
          throw Error("Download interrupted. Retry to resume.");
        try {
          bytes = await download(name, start, end, signal);
        } catch {
          throw Error("Download interrupted. Retry to resume.");
        }
      }
      windowBytes = { name, start, next: start, bytes };
    }
    const current = windowBytes;
    current.next = end;
    if (end === current.start + current.bytes.length) windowBytes = null;
    return new Response(current.bytes.subarray(start - current.start, end - current.start));
  };

  class PartialWindow extends Error {}

  async function download(name, start, limit, signal) {
    const total = sizes[name], size = limit - start, end = limit - 1;
    const url = base + name;
    const stop = new AbortController();
    let timer, response, reader;
    function abort() {
      stop.abort();
      reader?.cancel().catch(() => {});
    }
    function resetTimeout() {
      clearTimeout(timer);
      timer = setTimeout(abort, 12000);
    }
    try {
      if (signal?.aborted) throw Error();
      signal?.addEventListener("abort", abort, { once: true });
      resetTimeout();
      response = await fetch(url, {
        headers: { Range: "bytes=" + start + "-" + end },
        mode: "cors", credentials: "omit", referrerPolicy: "no-referrer",
        cache: "no-store", redirect: "follow", signal: stop.signal,
      });
      const length = response.headers.get("content-length");
      if (stop.signal.aborted || response.type !== "cors" || !allowed(response.url, url))
        throw Error();
      if (response.status === 416) throw new PartialWindow();
      if (response.status !== 206 || !response.body ||
          response.headers.get("content-range") !== "bytes " + start + "-" + end + "/" + total ||
          (length !== null && length !== String(size)))
        throw Error();

      reader = response.body.getReader();
      const bytes = new Uint8Array(size);
      let at = 0;
      resetTimeout();
      for (;;) {
        const { done, value } = await reader.read().catch(() => {
          throw new PartialWindow();
        });
        if (stop.signal.aborted) throw Error();
        if (done) break;
        if (!value.length || value.length > size - at) throw Error();
        bytes.set(value, at);
        at += value.length;
        resetTimeout();
      }
      if (at !== size) throw new PartialWindow();
      return bytes;
    } catch (error) {
      abort();
      if (!reader) response?.body?.cancel().catch(() => {});
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reader?.releaseLock();
    }
  }
})();
