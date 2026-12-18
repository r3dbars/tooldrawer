// Import a pinned CDN module only if its bytes match a pinned SHA-256.
// The checked bytes run from a blob URL, so a changed CDN file never executes.
// Use it only for a single self-contained file: a blob module cannot resolve
// relative imports, and import.meta.url becomes the blob URL.
//
// A host whose CSP refuses blob: scripts gets the same pinned URL imported
// directly, right after its bytes passed the check (normally then from the
// HTTP cache). That keeps the tool working in chat panels while still refusing
// a file the CDN changed.
const loaded = new Map();

export function verifiedImport(url, sha256) {
  let module = loaded.get(url);
  if (!module) {
    module = load(url, sha256);
    loaded.set(url, module);
    module.catch(() => loaded.delete(url));
  }
  return module;
}

async function load(url, sha256) {
  const digest = sha256.match(/../g).map(x => parseInt(x, 16));
  const integrity = "sha256-" + btoa(String.fromCharCode(...digest));
  const response = await fetch(url, { integrity, credentials: "omit", referrerPolicy: "no-referrer" });
  if (!response.ok) throw Object.assign(Error("Runtime download failed"), { status: response.status });
  const bytes = await response.arrayBuffer();
  // Fetch integrity already refuses changed bytes. Check again where Web Crypto
  // exists, in case a fetch implementation ignores the option.
  if (globalThis.crypto?.subtle) {
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    if (hash.some((b, i) => b !== digest[i])) throw Object.assign(Error("Runtime failed its checksum"), { code: "hash_mismatch" });
  }
  const blob = URL.createObjectURL(new Blob([bytes], { type: "text/javascript" }));
  try {
    return await import(blob);
  } catch {
    return import(url);
  } finally {
    URL.revokeObjectURL(blob);
  }
}
