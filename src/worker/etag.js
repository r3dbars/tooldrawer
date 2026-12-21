// Conditional GETs for pages and files that change only with a build.

// If-None-Match may list several tags, weak or strong, or "*".
// RFC 9110 weak comparison matches W/"x" and "x" interchangeably.
export function etagMatches(header, etag) {
  if (!header || !etag) return false;
  const strong = etag.startsWith("W/") ? etag.slice(2) : etag;
  const weak = "W/" + strong;
  for (const raw of header.split(",")) {
    const tag = raw.trim();
    if (tag === "*" || tag === strong || tag === weak) return true;
  }
  return false;
}

const tags = new WeakMap();

// A weak tag from the bytes themselves, so any change to the page changes it
// and Cloudflare preserves it across edge gzip/Brotli compression.
// Cached per body: the Worker reuses one encoded page per site and path.
export async function bytesEtag(bytes) {
  let tag = tags.get(bytes);
  if (tag === undefined) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    let hex = "";
    for (let i = 0; i < 8; i++) hex += digest[i].toString(16).padStart(2, "0");
    tag = 'W/"' + hex + '"';
    tags.set(bytes, tag);
  }
  return tag;
}

// Answer 304 when the browser already holds this version, otherwise the page.
export function cachedPage(request, isHead, bytes, etag, init) {
  const headers = new Headers(init.headers);
  headers.set("etag", etag);
  if (etagMatches(request.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });
  return new Response(isHead ? null : bytes, { status: init.status ?? 200, headers });
}
