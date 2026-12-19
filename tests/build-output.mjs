// Reads the UI build the way the deployed site serves it: the Worker module
// (src/worker/html.generated.js) plus the static files scripts/build-html.mjs
// writes into public/. Run `npm run build:ui` first.
import { existsSync, readFileSync } from "node:fs";

const publicDir = new URL("../public/", import.meta.url);
const readPublic = path => readFileSync(new URL("." + path, publicDir), "utf8");

// The generated module's exports, with the chat resources decoded and the
// static files read back under the names older builds exported inline.
export function withBuildFiles(gen) {
  const out = { ...gen };
  if (typeof gen.UI_HTML_JSON === "string") out.UI_HTML = JSON.parse(gen.UI_HTML_JSON);
  if (typeof gen.DIRECTORY_HTML_JSON === "string") out.DIRECTORY_HTML = JSON.parse(gen.DIRECTORY_HTML_JSON);
  const chunks = {};
  for (const path of gen.CHUNK_PATHS || []) chunks[path] = readPublic(path);
  out.CHUNKS = chunks;
  const assets = {};
  for (const [route, entry] of Object.entries(gen.STATIC_ASSETS || {})) assets[route] = { ...entry, data: readPublic(entry.file) };
  out.ASSETS = assets;
  for (const [name, route] of [["TOOLS_JS", "/tools.js"], ["TOOLS_CSS", "/tools.css"], ["GUIDE_JS", "/guides.js"], ["CLIENT_JS", "/home.js"], ["HOME_CSS", "/home.css"]]) {
    if (assets[route]) out[name] = assets[route].data;
  }
  return out;
}

// A stand-in for the ASSETS binding that serves public/ from disk.
export const publicAssets = {
  async fetch(request) {
    const { pathname } = new URL(request.url);
    const file = new URL("." + decodeURIComponent(pathname), publicDir);
    if (!file.href.startsWith(publicDir.href) || pathname.endsWith("/") || !existsSync(file)) return new Response("Not Found", { status: 404 });
    return new Response(request.method === "HEAD" ? null : readFileSync(file), { status: 200 });
  },
};
