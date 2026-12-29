// The files the browser code is built from, and one hash of them. scripts/build-html.mjs writes the hash
// into the build as app_build, and a test run compares it to tell an old build (tests/build-output.mjs).
// Node's own modules only: the test reporter loads this.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// Files only the server reads stay out: a new app_build renames the scripts, and every returning
// browser downloads them again.
export const uiSources = root => [
  ...["src/home", "src/tools", "src/ui", "src/telemetry"].flatMap(dir => readdirSync(join(root, dir), { recursive: true }).map(name => dir + "/" + name.replaceAll("\\", "/"))),
  "src/guides.js", "src/examples.js", "src/edition.js", "src/brand.js", "src/project-links.js", "src/tagline.js", "src/connectors.js", "src/search-paths.js", "src/version.js", "src/guides-client.js",
  "src/sound-preference.js", "src/voice-url.js", "src/website.js", "src/website-art.js", "src/worker/catalog.js", "scripts/build-home.mjs", "scripts/build-html.mjs", "scripts/ui-sources.mjs",
  "scripts/edit-video-asset.mjs", "scripts/media-tools-asset.mjs", "scripts/copy-check-asset.mjs", "scripts/drawer-tools-asset.mjs", "scripts/edit-video-runtime.mjs", "scripts/site-assets.mjs", "scripts/compact-chat.mjs", "package-lock.json",
].filter(file => /\.(?:m?js|html|css|json|svg)$/.test(file)).sort();

export function sourceDigest(root, files = uiSources(root)) {
  const hash = createHash("sha256");
  for (const file of files) hash.update(file).update("\0").update(readFileSync(join(root, file))).update("\0");
  return hash.digest("hex");
}

export function sourceHash(root, files = uiSources(root)) {
  return sourceDigest(root, files).slice(0, 12);
}
