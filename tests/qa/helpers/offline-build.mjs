// Switch builds on one loopback origin. A service worker belongs to an origin, so
// navigating between two dev server ports would never exercise an update.
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { publicAssets } from "../../build-output.mjs";

export async function secondBuild(dir) {
  // Mark the entry script so we can verify which build actually ran.
  // Only the library inputs are shared. All generated files belong to this test.
  for (const path of ["src", "scripts", "package.json", "package-lock.json", "server.json", "public/art/apps", "public/fonts", "public/page",
    "packages/tooldrawer/src/skills.mjs", "packages/tooldrawer/src/skills.generated.json", "tests/build-output.mjs"]) {
    cpSync(path, join(dir, path), { recursive: true });
  }
  mkdirSync(join(dir, "node_modules"));
  for (const pkg of ["three", "onnxruntime-web"]) symlinkSync(resolve("node_modules", pkg), join(dir, "node_modules", pkg), "junction");
  appendFileSync(join(dir, "src/ui/standalone.js"), '\ndocument.documentElement.dataset.upgraded = "yes";\n');
  execFileSync("bun", ["scripts/build-html.mjs"], { cwd: dir, timeout: 90_000 });

  const load = path => import(pathToFileURL(join(dir, path)).href);
  const { default: worker } = await load("src/worker/index.js");
  const { publicAssets: files } = await load("tests/build-output.mjs");
  const { APP_BUILD, VIDEO_LIBRARIES, JS_VERSION, CHUNK_PATHS } = await load("src/worker/html.generated.js");
  // The runtime itself hasn't changed. Serve the same bytes with this build's version policy.
  const ASSETS = { fetch: req => new URL(req.url).pathname.startsWith("/edit-video-runtime/") ? publicAssets.fetch(req) : files.fetch(req) };
  return {
    APP_BUILD, VIDEO_LIBRARIES, JS_VERSION,
    async serve(url, res) {
      const req = new Request(url);
      if (CHUNK_PATHS.includes(url.pathname) || url.pathname.startsWith("/static/")) {
        const file = await files.fetch(req);
        const type = url.pathname.endsWith(".woff2") ? "font/woff2" : url.pathname.endsWith(".js") ? "text/javascript" : "application/json";
        res.writeHead(file.status, { "content-type": type });
        return res.end(Buffer.from(await file.arrayBuffer()));
      }
      const answer = await worker.fetch(req, { ASSETS }, { waitUntil() {} });
      res.writeHead(answer.status, Object.fromEntries(answer.headers));
      res.end(Buffer.from(await answer.arrayBuffer()));
    },
  };
}
