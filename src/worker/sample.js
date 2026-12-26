// The asset binding can ignore Range. Media elements then report
// a seekable interval of zero. Supply the missing byte range for sample MP3s.
export async function sample(request, env) {
  const asset = await env.ASSETS.fetch(request);
  if (asset.status !== 200) return asset;
  const headers = new Headers(asset.headers);
  headers.set("accept-ranges", "bytes");
  const path = new URL(request.url).pathname;
  headers.set(
    "cache-control",
    path.startsWith("/examples/speech/v1/")
      ? "public, max-age=31536000, immutable"
      : "public, max-age=604800, stale-while-revalidate=2592000"
  );
  if (request.method === "HEAD") return new Response(null, { headers });
  const range = /^bytes=(\d*)-(\d*)$/i.exec(request.headers.get("range"));
  // A malformed range, including first-pos after last-pos (RFC 9110 14.1.1),
  // is ignored and the whole file is served.
  if (!range || !(range[1] || range[2]) ||
      (range[1] && range[2] && Number(range[1]) > Number(range[2])))
    return new Response(asset.body, { headers });
  // Don't splice different versions together. Only a strong ETag can
  // confirm the same clip here, since we can't guarantee timestamp precision.
  const ifRange = request.headers.get("if-range");
  if (ifRange !== null && (!ifRange.startsWith('"') || ifRange !== headers.get("etag")))
    return new Response(asset.body, { headers });
  const data = await asset.arrayBuffer(),
    size = data.byteLength;
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
  if (start > end) {
    headers.delete("content-length");
    headers.set("content-range", "bytes */" + size);
    return new Response(null, { status: 416, headers });
  }
  headers.set("content-range", `bytes ${start}-${end}/${size}`);
  const part = new Uint8Array(data, start, end - start + 1);
  headers.set("content-length", part.byteLength);
  return new Response(part, { status: 206, headers });
}
