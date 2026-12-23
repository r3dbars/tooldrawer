// Shared by the production proof and scripts/proof/served-expected.mjs: how a served body is hashed
// and which other paths it links to.
import { createHash } from "node:crypto";

export const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

// New builds serve static files. Older tags embedded the files in the Worker.
export function chunkPaths(generated) {
  const paths = generated.CHUNK_PATHS ?? Object.keys(generated.CHUNKS ?? {});
  if (!Array.isArray(paths) || !paths.length || !paths.every(path => /^\/[\w.-]+\.js$/.test(path)))
    throw new Error("Missing or invalid chunk paths in the release build");
  return [...paths].sort();
}

const TEXT_PATH = /(?:\.(?:js|css|json|txt|html|svg|xml|webmanifest|md)|\/[^./]*)$/;
// Paths worth fetching from a body: same-origin, text, never an API or MCP endpoint.
export const fetchable = path => path.startsWith("/") && !path.startsWith("//") && !/[${}<>]/.test(path) && !/^\/(?:api|mcp)(?:\/|$)/.test(path)
  && TEXT_PATH.test(path.split("?")[0]);

// Paths a body links to: HTML attributes (also inside JS strings, quotes optionally escaped) and
// relative module imports, resolved against the body's own path.
export function linkedPaths(bytes, fromPath, assets = {}) {
  const text = bytes.toString("utf8");
  const out = new Set();
  for (const m of text.matchAll(/(?:src|href|data-src|data-css|data-add-src)=\\?"(\/[^"\\#\s]*)/g)) out.add(m[1]);
  // The Worker serves /static/<version>/tools.js at /tools.js. Follow its
  // imports from that public route even when checking the stored copy.
  const path = fromPath.split("?")[0];
  const route = Object.keys(assets).find(key => assets[key].file === path) ?? path;
  const base = route.replace(/[^/]*$/, "");
  for (const m of text.matchAll(/(?:from|import\()\s*"\.\/([A-Za-z0-9_.-]+\.js)"/g)) out.add(base + m[1]);
  return [...out].filter(fetchable);
}
