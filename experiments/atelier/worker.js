// Optional local range shim for the demo audio in older Wrangler runtimes.
import worker from "../../src/worker/index.js";
import waves from "../../src/ui/atelier/waves.json";

// Wrangler's local asset binding may ignore Range. Media elements then report
// a seekable interval of zero. Supply the missing byte range for sample MP3s.
async function sample(request, env) {
  const asset = await env.ASSETS.fetch(request);
  if (asset.status !== 200) return asset;
  const headers = new Headers(asset.headers);
  headers.set("accept-ranges", "bytes");
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range"));
  if (!range || !(range[1] || range[2])) return new Response(asset.body, { headers });
  const data = await asset.arrayBuffer(),
    size = data.byteLength;
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
  if (start > end)
    return new Response(null, { status: 416, headers: { "content-range": "bytes */" + size } });
  headers.set("content-range", `bytes ${start}-${end}/${size}`);
  headers.set("content-length", end - start + 1);
  return new Response(data.slice(start, end + 1), { status: 206, headers });
}

export default {
  fetch(request, env, ctx) {
    if (request.method === "GET" && Object.hasOwn(waves, new URL(request.url).pathname))
      return sample(request, env);
    return worker.fetch(request, env, ctx);
  },
};
