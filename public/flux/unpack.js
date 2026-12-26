// Classic worker. The expected length and pin come from the original manifest.
self.unpackFlux = async function unpackFlux(frame, size, pin) {
  if (!ArrayBuffer.isView(frame) || Object.prototype.toString.call(frame) !== "[object Uint8Array]" ||
      !Number.isInteger(size) || size < 1 || size > 4 * 1024 ** 2 || frame.length > size + 1)
    throw Error("Invalid frame length");

  const half = size / 2;
  let raw;
  if (frame[0] === 0 && frame.length === size + 1) {
    raw = new Uint8Array(frame.subarray(1));
  } else if (frame[0] === 1 && size % 2 === 0 && frame.length > 1 + half) {
    raw = new Uint8Array(size);
    // Limit input per transform too. A single compressed chunk can inflate
    // into many queued chunks before the downstream count check runs.
    let offset = 1 + half;
    const compressed = new ReadableStream({
      pull(controller) {
        const next = Math.min(frame.length, offset + 1024);
        controller.enqueue(frame.subarray(offset, next));
        offset = next;
        if (offset === frame.length) controller.close();
      },
    });

    let i = 0;
    await compressed.pipeThrough(new DecompressionStream("gzip")).pipeTo(new WritableStream({
      write(chunk) {
        if (chunk.length > half - i) throw Error("Invalid exponent count");
        for (let j = 0; j < chunk.length; j++, i++) {
          const bits = frame[1 + i], exp = chunk[j];
          raw[2 * i] = (bits & 127) | (exp << 7);
          raw[2 * i + 1] = (bits & 128) | (exp >>> 1);
        }
      },
    }));
    if (i !== half) throw Error("Invalid exponent count");
  } else {
    throw Error("Invalid frame");
  }

  const hash = await crypto.subtle.digest("SHA-256", raw);
  if (btoa(String.fromCharCode(...new Uint8Array(hash))) !== pin)
    throw Error("Decoded block failed verification");
  return raw;
};
