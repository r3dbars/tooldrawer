// Serialized only into the local packed preview. Keep all state per transfer.
function packedReader(digest) {
  let wireBytes = 0, decoderMissing = false;
  async function readPart(url, limit) {
    const stop = new AbortController();
    let timeout;
    function resetTimeout() {
      clearTimeout(timeout);
      timeout = setTimeout(() => stop.abort(), 30000);
    }
    resetTimeout();
    try {
      const response = await fetch(url, {
        cache: "no-store", redirect: "error", mode: "same-origin",
        signal: stop.signal,
      });
      const length = response.headers.get("content-length");
      // Fetch transparently decodes HTTP encodings. Only identity bodies
      // give us an exact wire count from the chunks we consume.
      const encoding = response.headers.get("content-encoding");
      if (Number(length) > limit || (encoding && encoding !== "identity")) throw Error();
      const reader = response.body.getReader();
      const bytes = new Uint8Array(limit);
      let offset = 0;
      for (;;) {
        resetTimeout();
        const { done, value } = await reader.read();
        if (done) break;
        // Count discarded frames too, including a partial transfer on error.
        wireBytes += value.byteLength;
        if (offset + value.byteLength > limit) throw Error();
        bytes.set(value, offset);
        offset += value.byteLength;
      }
      if (!response.ok || !offset || (length !== null && Number(length) !== offset))
        throw Error();
      return bytes.subarray(0, offset);
    } catch (error) {
      stop.abort();
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
  async function decode(name, index, size, expected) {
    if (!decoderMissing) {
      try {
        if (!self.unpackFlux) self.importScripts(self.location.origin + "/flux/unpack.js");
        if (typeof self.unpackFlux !== "function") throw Error();
        // Allow framing overhead even for a short, incompressible tail.
        const url = self.location.origin + "/flux/packed/" + name + "?part=" + index;
        const frame = await readPart(url, size + 65536);
        const bytes = await self.unpackFlux(frame, size, expected);
        if (bytes instanceof Uint8Array && bytes.length === size && await digest(bytes) === expected)
          return bytes;
      } catch {
        // Skip repeated failed script loads, but retry packed delivery
        // on the next block after a single bad frame.
        decoderMissing = typeof self.unpackFlux !== "function";
      }
    }
  }
  return { decode, readPart, get wireBytes() { return wireBytes; } };
}

export function withPackedReader(engine) {
  return "self.createPackedReader = " + packedReader.toString() + ";\n" + engine;
}
