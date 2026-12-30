// Builds the website's service worker, /sw.js, for build-html.mjs. It carries the list of what
// one build needs to open its tool pages offline, each file with its SHA-256.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { FILES as runtime, libraryVersion } from "./edit-video-runtime.mjs";

const sha256 = data => crypto.createHash("sha256").update(data).digest("hex"), sha12 = data => sha256(data).slice(0, 12);

/**
 * `files` maps the address of each script, style and guide to what is in it. The fonts are read
 * from public/, by the addresses in `page`, a tool page with nothing filled in, and in the styles.
 * Returns { version, data }.
 */
export async function buildOfflineWorker({ root, page, build, script, pages, files }) {
  const hashes = Object.fromEntries(Object.entries(files).map(([name, data]) => [name, sha256(data)]));
  const styles = Object.keys(files).filter(name => /\.css\b/.test(name)).map(name => files[name]);
  for (const [, name] of (page + styles.join("")).matchAll(/["'(](\/fonts\/[\w-]+\.woff2)/g)) {
    hashes[name] = sha256(fs.readFileSync(path.join(root, "public", name)));
  }
  const result = await Bun.build({
    entrypoints: [path.join(root, "src/ui/offline-worker.js")],
    target: "browser", minify: true, write: false,
    define: { __OFFLINE_BUILD__: JSON.stringify({ id: sha12(page + JSON.stringify(hashes) + build), build, libraries: libraryVersion(), runtime, script, pages, files: hashes }) },
  });
  if (!result.success) throw new AggregateError(result.logs, "Offline worker build failed");
  const data = await result.outputs[0].text();
  return { version: sha12(data), data };
}
