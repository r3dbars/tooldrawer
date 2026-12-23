// Reads the UI build the way the deployed site serves it: the Worker module
// (src/worker/html.generated.js) plus the static files scripts/build-html.mjs
// writes into public/. Run `npm run build:ui` first.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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
  for (const [name, route] of [["TOOLS_JS", "/tools.js"], ["TOOLS_CSS", "/tools.css"], ["GUIDE_JS", "/guides.js"]]) {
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

// The newest source when the build was made from other sources, else null. Git ignores the build, so a pull or
// an edit leaves the old one behind. A branch switch gives unchanged files a new time, so the build's own hash
// decides. scripts/build-html.mjs writes it as APP_BUILD, from these files. A file that is gone is left out,
// because an error here would cost a test run its summary.
export function changedSinceBuild(root = fileURLToPath(new URL("../", import.meta.url))) {
  const build = join(root, "src/worker/html.generated.js");
  if (!existsSync(build)) return null;
  const files = [...["src/tools", "src/ui"].flatMap(dir => readdirSync(join(root, dir), { recursive: true }).map(name => dir + "/" + name)),
    "src/edition.js", "src/brand.js", "src/tagline.js", "src/worker/catalog.js", "scripts/build-html.mjs", "scripts/edit-video-asset.mjs",
    "scripts/edit-video-runtime.mjs", "scripts/site-assets.mjs", "scripts/compact-chat.mjs", "package-lock.json",
  ].filter(file => /\.(?:m?js|html|css|json|svg)$/.test(file) && existsSync(join(root, file))).sort();
  const time = file => statSync(join(root, file)).mtimeMs;
  const newest = files.reduce((a, b) => time(b) > time(a) ? b : a);
  if (time(newest) <= statSync(build).mtimeMs) return null;
  const hash = createHash("sha256");
  for (const file of files) hash.update(file).update("\0").update(readFileSync(join(root, file))).update("\0");
  return readFileSync(build, "utf8").includes(`APP_BUILD = "${hash.digest("hex").slice(0, 12)}"`) ? null : newest;
}
