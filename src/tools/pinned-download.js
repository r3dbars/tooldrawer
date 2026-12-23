// Downloads the website Upscaler's model in either of its workers: our gzip
// copy, our original copy, then the pinned Hugging Face file. The order, the 12
// second limit and the reasons are installDelivery's (delivery.js). That one
// hands over a file of two blocks before the second is checked, too late to
// change hosts. This model is small enough to check whole first.
//
// Serialized: no imports or outside variables. onBytes(received, unpacking)
// counts decoded bytes, and starts at 0 again on the next host. onSwitch gets
// why the first host failed, a FALLBACK_REASONS label.
export async function downloadPinned({ url, bytes: size, integrity, object }, onBytes, onSwitch) {
  const fault = (message, code, status) => Object.assign(Error(message), { code, status });
  // Bad bytes outrank a network or HTTP error when every host fails.
  const damage = e => ({ hash_mismatch: 3, size_mismatch: 2, truncated: 1 })[e?.code] || 0;

  async function from(host, unpacking) {
    const stop = new AbortController();
    // Headers, and each read after them, must arrive within 12 seconds.
    const soon = wait => {
      let timer;
      return Promise.race([wait, new Promise((_, reject) => {
        timer = setTimeout(() => reject(fault("Model download timed out", "timeout")), 12000);
      })]).finally(() => clearTimeout(timer));
    };
    try {
      const response = await soon(fetch(host, { credentials: "omit", cache: "no-store", signal: stop.signal }));
      if (response.status !== 200 || !response.body)
        throw fault("Model download failed with HTTP " + response.status, undefined, response.status);
      const bytes = new Uint8Array(size), reader = response.body.getReader();
      let received = 0, last = -Infinity;
      for (;;) {
        const { done, value } = await soon(reader.read());
        if (done) break;
        if (received + value.length > size) throw fault("Unexpected model download size", "size_mismatch");
        bytes.set(value, received);
        received += value.length;
        const now = performance.now();
        if (now - last < 90 && received !== size) continue;
        last = now;
        onBytes(received, unpacking);
      }
      if (received !== size) throw fault("Incomplete model download", "truncated");
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      if ("sha256-" + btoa(String.fromCharCode(...hash)) !== integrity)
        throw fault("Model download failed verification.", "hash_mismatch");
      return bytes;
    } catch (error) {
      stop.abort();
      throw error;
    }
  }

  let worst;
  for (const [i, host] of [object + ".gz", object, url, url].entries()) {
    if (i === 3) {
      // The last host may have failed briefly. Bad bytes or a 404 will not change.
      if (damage(worst.last) || worst.last.status < 500) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    try {
      return await from(host, i === 0);
    } catch (e) {
      if (i === 0) onSwitch(e.status >= 500 ? "mirror_http_5xx" : e.status >= 400 ? "mirror_http_4xx" : damage(e) ? e.code
        : e.code === "timeout" ? "mirror_timeout" : e.name === "TypeError" ? "mirror_network" : "other");
      worst = { error: worst && damage(e) < damage(worst.error) ? worst.error : e, last: e };
      onBytes(0, false);
    }
  }
  throw worst.error;
}
