// Portable isolated workspace management for scaling regression tests.
// Never mutates the source checkout; clones source files into a temporary directory,
// symlinks existing lock-matched node_modules, and removes temporary directories deterministically.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

const EXCLUDED_TOP_DIRS = new Set([".git", "node_modules", "dist", ".wrangler", "test-results", "playwright-report", "coverage"]);
const EXCLUDED_PUBLIC_DIRS = new Set(["static", "edit-video-runtime", "models"]);
const EXCLUDED_PUBLIC_FILES = /^(?:chunk|panel|voice-engine|kokoro-local|moonshine-local|clean-local|edit-video-local|media-tools-local)-.+\.js$/;

const activeTempDirs = new Set();
let signalHooksInstalled = false;

function cleanupActiveTempDirs() {
  for (const dir of [...activeTempDirs]) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch {}
    activeTempDirs.delete(dir);
  }
}

function installCleanupHooks() {
  if (signalHooksInstalled) return;
  signalHooksInstalled = true;
  process.on("exit", cleanupActiveTempDirs);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(sig, () => {
      cleanupActiveTempDirs();
      process.exit(1);
    });
  }
}

export function shouldCopyPath(repoRoot, srcPath, { includeBuild = false } = {}) {
  const rel = relative(repoRoot, srcPath).replaceAll("\\", "/");
  if (!rel || rel === ".") return true;
  const parts = rel.split("/");
  if (EXCLUDED_TOP_DIRS.has(parts[0])) return false;
  if (!includeBuild && rel === "src/worker/html.generated.js") return false;
  if (rel === "packages/tooldrawer/node_modules" || rel.startsWith("packages/tooldrawer/node_modules/")) return false;
  if (rel === "packages/tooldrawer/src/video-runtime" || rel.startsWith("packages/tooldrawer/src/video-runtime/")) return false;
  if (parts[0] === "public" && parts.length >= 2) {
    if (!includeBuild && EXCLUDED_PUBLIC_DIRS.has(parts[1])) return false;
    if (includeBuild && (parts[1] === "edit-video-runtime" || parts[1] === "models")) return false;
    if (!includeBuild && parts.length === 2 && EXCLUDED_PUBLIC_FILES.test(parts[1])) return false;
  }
  return basename(srcPath) !== ".DS_Store";
}

export function cloneRepoInto(destDir, { repoRoot = REPO_ROOT, includeBuild = false } = {}) {
  rmSync(destDir, { recursive: true, force: true, maxRetries: 3 });
  mkdirSync(destDir, { recursive: true });
  cpSync(repoRoot, destDir, {
    recursive: true,
    dereference: false,
    filter: (src) => shouldCopyPath(repoRoot, src, { includeBuild }),
  });
  const rootNm = join(repoRoot, "node_modules");
  if (existsSync(rootNm)) symlinkSync(rootNm, join(destDir, "node_modules"), "dir");
  const pkgNm = join(repoRoot, "packages/tooldrawer/node_modules");
  if (existsSync(pkgNm) && existsSync(join(destDir, "packages/tooldrawer"))) {
    symlinkSync(pkgNm, join(destDir, "packages/tooldrawer/node_modules"), "dir");
  }
  return destDir;
}

export function createIsolatedRoot(prefix = "td-scale-") {
  installCleanupHooks();
  const dir = mkdtempSync(join(tmpdir(), prefix));
  activeTempDirs.add(dir);
  return dir;
}

export function removeIsolatedRoot(dir) {
  if (!dir) return;
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } finally {
    activeTempDirs.delete(dir);
  }
}

export async function withIsolatedClone(fn, { repoRoot = REPO_ROOT, prefix = "td-scale-", includeBuild = false } = {}) {
  const root = createIsolatedRoot(prefix);
  const workDir = join(root, "checkout");
  try {
    cloneRepoInto(workDir, { repoRoot, includeBuild });
    return await fn(workDir);
  } finally {
    removeIsolatedRoot(root);
  }
}

// Captures git working tree status so tests can prove zero edits occurred in the source checkout.
export function checkoutStatus(repoRoot = REPO_ROOT) {
  try {
    return execFileSync("git", ["status", "--porcelain=v1", "-uall"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

// Creates a valid, unique 360x360 VP8X WebP icon by cloning public/art/cutout.webp
// and appending a 16-byte custom RIFF chunk ('TDID') while updating RIFF length.
const templateCache = new Map();
export function makeUniqueWebp(id, repoRoot = REPO_ROOT) {
  let template = templateCache.get(repoRoot);
  if (!template) {
    template = readFileSync(join(repoRoot, "public/art/cutout.webp"));
    templateCache.set(repoRoot, template);
  }
  const digest = createHash("sha256").update("tooldrawer-scale:" + id).digest().subarray(0, 16);
  const pad = template.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0);
  const chunk = Buffer.concat([Buffer.from("TDID", "ascii"), Buffer.alloc(4), digest]);
  chunk.writeUInt32LE(digest.length, 4);
  const out = Buffer.concat([template, pad, chunk]);
  out.writeUInt32LE(out.length - 8, 4);
  return out;
}

export function makeUniqueToolSvg(id, title) {
  const h = createHash("sha256").update(id).digest();
  const hue = (h[0] * 360 / 256) | 0;
  const rx = 6 + (h[1] % 10);
  const cx = 24 + (h[2] % 40);
  const safe = title.replace(/[&<>"]/g, "");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 88 60" fill="none" stroke-linejoin="round" stroke-linecap="round">
  <rect x="10" y="8" width="68" height="44" rx="${rx}" fill="hsl(${hue} 45% 22%)" stroke="hsl(${hue} 70% 62%)" stroke-width="2"/>
  <circle cx="${cx}" cy="30" r="11" fill="hsl(${(hue + 140) % 360} 75% 58%)"/>
  <title>${safe}</title>
</svg>\n`;
}
