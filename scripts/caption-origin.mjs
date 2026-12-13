// Optional ToolDrawer-operated caption origin. Only a local Unix socket is
// exposed. The Cloudflare tunnel and Worker use a shared, server-only secret.
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import { validVideoId } from "../src/youtube.js";
import { youtubeResponse } from "../src/worker/youtube.js";

export function captionOrigin(token, lookup = youtubeResponse) {
  if (!/^[a-f0-9]{64}$/.test(token || "")) throw Error("Set CAPTION_TOKEN to 32 random bytes in hex");
  const secret = Buffer.from("Bearer " + token);
  const pending = new Map();
  let since = Date.now(), starts = 0;
  return createServer({ requestTimeout: 15000, headersTimeout: 5000 }, async (req, res) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("content-type", "application/json");
    const reject = status => res.writeHead(status).end("{}");
    const auth = Buffer.from(req.headers.authorization || "");
    if (req.method !== "GET" || auth.length !== secret.length || !timingSafeEqual(auth, secret))
      return reject(404);
    const id = req.url.match(/^\/captions\/([a-zA-Z0-9_-]{11})$/)?.[1];
    if (!validVideoId(id)) return reject(400);
    // Bound how much upstream work a public endpoint can cause. Share
    // simultaneous requests for the same ID and retain no transcript history.
    if (!pending.has(id)) {
      if (Date.now() - since >= 60000) { since = Date.now(); starts = 0; }
      if (pending.size >= 4 || starts >= 20) return reject(429);
      starts++;
      pending.set(id, Promise.resolve().then(() => lookup(id))
        .then(async r => ({ status: r.status, body: await r.text() }))
        .finally(() => pending.delete(id)));
    }
    try {
      const { status, body } = await pending.get(id);
      if (status !== 200) {
        const code = JSON.parse(body).error;
        if (["no_captions", "video_unavailable", "lookup_blocked"].includes(code))
          res.setHeader("x-tooldrawer-caption-error", code);
      }
      res.writeHead(status).end(body);
    } catch { reject(503); }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const socket = process.env.CAPTION_SOCKET;
  if (!socket?.startsWith("/")) throw Error("Set CAPTION_SOCKET to an absolute Unix socket path");
  process.umask(0o077);
  const server = captionOrigin(process.env.CAPTION_TOKEN);
  server.listen(socket);
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
}
