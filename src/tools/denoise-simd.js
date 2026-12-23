// The Audio Enhancer's denoiser spends 90% of its time in one function, the
// linear layer, and the pinned package compiled it without SIMD. Swap in a
// SIMD version of that function as the module starts. Every result keeps the
// same bits (tests/denoise-simd.test.mjs), so the cleaned audio is unchanged,
// only sooner. The source is denoise-simd.wat; scripts/denoise-simd.mjs
// compiles it into BODY.
const BODY = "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";
// Which function body, counted from 0, and its size in the pinned package.
const LAYER = { index: 48, bytes: 4531 };
// SHA-256 of the Wasm inside the pinned package. No other module is changed, so
// a new package version needs a new LAYER and PINNED to stay fast.
const PINNED = "b3b67c9eae8f0791aad468c708659e0850bb37b0fb9c8a8666f2d7b0b6869bc4";

// Find a function body in a Wasm module. `section` is the code section's ID
// byte, `content` its first byte after the size and `stop` its end. `entry` is
// the body's own size prefix, and `start` to `end` are the body's bytes.
export function functionBody(wasm, index) {
  let at = 8;
  const size = () => {
    let value = 0, shift = 0, byte;
    do {
      byte = wasm[at++];
      value += (byte & 127) * 2 ** shift;
      shift += 7;
    } while (byte > 127);
    return value;
  };
  while (at < wasm.length) {
    const section = at++, length = size(), content = at, stop = content + length;
    if (wasm[section] === 10) {
      for (let i = 0, count = size(); i < count; i++) {
        const entry = at, bytes = size(), start = at;
        at += bytes;
        if (i === index) return { section, content, stop, entry, start, end: at };
      }
      return;
    }
    at = stop;
  }
}

// The denoiser's module with the SIMD layer, or the same bytes back when there
// is no function of that size in that place or the browser has no SIMD. Another
// module could still pass, so loadDenoiser checks the whole module's hash too.
export function withSimdLayer(wasm) {
  const found = functionBody(wasm, LAYER.index);
  if (!found || found.end - found.start !== LAYER.bytes) return wasm;
  const body = Uint8Array.from(atob(BODY), c => c.charCodeAt(0));
  const size = n => {
    const out = [];
    for (; n > 127; n = Math.floor(n / 128)) out.push((n % 128) | 128);
    return [...out, n];
  };
  const { section, content, stop, entry, end } = found, prefix = size(body.length);
  const length = size(entry - content + prefix.length + body.length + stop - end);
  const parts = [wasm.subarray(0, section + 1), length, wasm.subarray(content, entry), prefix, body, wasm.subarray(end)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return WebAssembly.validate(out) ? out : wasm;
}

async function sha256(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
}

// Start the denoiser with the SIMD layer. The package decodes its Wasm and
// passes it straight to WebAssembly.instantiate, so change the bytes there,
// only while it starts and only for the pinned module. If the changed module
// does not start, start the package's own in the same call: once the package
// sees a failure it also rejects a promise nobody holds, which ends a Node process.
export async function loadDenoiser(Rnnoise, pinned = PINNED) {
  const instantiate = WebAssembly.instantiate;
  let changed = false;
  const swap = async function (source, ...rest) {
    try {
      const bytes = ArrayBuffer.isView(source) ? withSimdLayer(source) : source;
      if (bytes !== source && await sha256(source) === pinned) {
        const started = await instantiate.call(WebAssembly, bytes, ...rest);
        changed = true;
        return started;
      }
    } catch { /* Keep the package's own module. */ }
    return instantiate.call(WebAssembly, source, ...rest);
  };
  const restore = () => { if (WebAssembly.instantiate === swap) WebAssembly.instantiate = instantiate; };
  try {
    WebAssembly.instantiate = swap;
    return await Rnnoise.load();
  } catch (error) {
    if (!changed) throw error;
    restore();
    return Rnnoise.load();
  } finally {
    restore();
  }
}
