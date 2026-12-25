// The video tools' analysis workers, their libraries and their WebAssembly, built into
// public/edit-video-runtime/. The website loads them from its own origin. A chat
// panel is another origin, so it needs CORS to import them. The tool page is
// cross-origin isolated, and a script it starts as a thread needs the embedder
// policy on its own response.
//
// These are code files only. A person's video never reaches this route: anything
// but GET and HEAD falls through to the 404 in index.js.
export const VIDEO_RUNTIME_PATH = "/edit-video-runtime/";

const TYPES = {
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  wasm: "application/wasm",
  json: "application/json; charset=utf-8",
};
const FILE = /^\/edit-video-runtime\/[\w-]+(?:\.[\w-]+)*\.(js|mjs|wasm|json)$/;

export const videoRuntimeType = (pathname) => TYPES[FILE.exec(pathname)?.[1]];

const POLICY = {
  "access-control-allow-origin": "*",
  "cross-origin-resource-policy": "cross-origin",
  "cross-origin-embedder-policy": "require-corp",
  "x-content-type-options": "nosniff",
};

// Only an address that names what we serve now is kept for good: a worker by this
// build, a library by the libraries' own version (src/tools/video-libraries.js). A
// saved library then still opens without a connection. Any other address, such as one
// from before a deploy, checks back each time.
export async function videoRuntime(url, request, build, libraries, read) {
  const type = videoRuntimeType(url.pathname);
  const file = type && await read(request);
  if (!file || (!file.ok && file.status !== 304)) return new Response(null, { status: 404, headers: { ...POLICY, "cache-control": "no-store" } });
  const headers = new Headers(file.headers);
  for (const [name, value] of Object.entries(POLICY)) headers.set(name, value);
  headers.set("content-type", type);
  headers.set("cache-control", url.searchParams.get("v") === (/worker\.js$/.test(url.pathname) ? build : libraries) ? "public, max-age=31536000, immutable" : "public, no-cache");
  return new Response(request.method === "HEAD" ? null : file.body, { status: file.status, headers });
}
