import { assetLookup, download } from "./diagnostics.mjs";
import { statSync } from "node:fs";
import { lstat, readdir, readFile, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { decodeKokoroCompact } from "../shared/kokoro-compact.js";
import manifest from "../shared/model-files.json" with { type: "json" };
import { inputError, networkError } from "./errors.mjs";
import { withModelLock } from "./model-lock.mjs";
import { atomicWriteFile, sha256 } from "./io.mjs";

export const MODEL_ORIGIN = "https://models.tooldrawer.app";

const INACTIVITY_TIMEOUT_MS = 30_000;
const REPO_QA_MODELS_DIR = fileURLToPath(new URL("../../../../dist/qa-models", import.meta.url));

function isExistingDir(dirPath) {
  try {
    return statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

export function getCacheDir() {
  const explicit = process.env.TOOLDRAWER_CACHE_DIR?.trim();
  if (explicit) return resolve(explicit);
  const xdg = process.env.XDG_CACHE_HOME?.trim();
  if (xdg) return resolve(xdg, "tooldrawer");
  return join(homedir(), ".cache", "tooldrawer");
}

export function getFallbackCacheDirs() {
  const candidates = [];
  const qaDir = process.env.QA_MODEL_DIR?.trim();
  if (qaDir) candidates.push(resolve(qaDir));
  candidates.push(resolve(REPO_QA_MODELS_DIR));
  candidates.push(resolve(process.cwd(), "dist/qa-models"));

  const seen = new Set();
  const existing = [];
  for (const dir of candidates) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    if (isExistingDir(dir)) existing.push(dir);
  }
  return existing;
}

function getSearchDirs() {
  const dirs = [getCacheDir(), ...getFallbackCacheDirs()];
  return [...new Set(dirs)];
}

async function readVerifiedFile(filePath, { expectedBytes = null, expectedSha256 }) {
  try {
    if (expectedBytes !== null) {
      const info = await stat(filePath);
      if (!info.isFile() || info.size !== expectedBytes) return null;
    }
    const bytes = await readFile(filePath);
    if (expectedBytes !== null && bytes.length !== expectedBytes) return null;
    if (sha256(bytes) !== expectedSha256) return null;
    return bytes;
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
    return null;
  }
}

function isGzipBuffer(buf) {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

function downloadBuffer(...args) { return download(downloadBufferImpl, args); }
async function downloadBufferImpl(
  url,
  { expectedTotal = 0, modelKey, fileName, onProgress, signal, headers } = {},
) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  let timedOut = false;
  let timer = null;

  const resetTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, INACTIVITY_TIMEOUT_MS);
  };

  const onCallerAbort = () => controller.abort();
  signal?.addEventListener("abort", onCallerAbort, { once: true });

  try {
    resetTimer();
    let response;
    try {
      response = await fetch(url, {
        signal: controller.signal,
        headers,
      });
    } catch (err) {
      if (signal?.aborted) throw signal.reason ?? err;
      if (timedOut) {
        throw networkError(
          `Timed out while downloading ${modelKey}/${fileName}.`,
          "Check your network connection and retry.",
          { url, modelKey, fileName },
        );
      }
      throw networkError(
        `Failed to download ${modelKey}/${fileName}: ${err?.message || err}`,
        "Check your network connection and retry.",
        { url, modelKey, fileName },
      );
    }

    if (!response.ok) {
      throw networkError(
        `Download failed with HTTP ${response.status} for ${modelKey}/${fileName}.`,
        "Check your connection or retry later.",
        { url, status: response.status, modelKey, fileName },
      );
    }

    const contentLength = Number(response.headers.get("content-length"));
    const hasContentEncoding = Boolean(response.headers.get("content-encoding"));
    const total =
      !hasContentEncoding && Number.isFinite(contentLength) && contentLength > 0
        ? contentLength
        : expectedTotal;

    if (!response.body) {
      resetTimer();
      const buf = Buffer.from(await response.arrayBuffer());
      onProgress?.({ modelKey, fileName, loaded: buf.length, total: total || buf.length });
      return buf;
    }

    const reader = response.body.getReader();
    const chunks = [];
    let loaded = 0;

    try {
      for (;;) {
        resetTimer();
        const { done, value } = await reader.read();
        if (done) break;
        if (value?.length) {
          chunks.push(value);
          loaded += value.length;
          onProgress?.({ modelKey, fileName, loaded, total: total || loaded });
        }
      }
    } catch (err) {
      await reader.cancel(err).catch(() => {});
      if (signal?.aborted) throw signal.reason ?? err;
      if (timedOut) {
        throw networkError(
          `Download stalled for ${modelKey}/${fileName}.`,
          "Check your network connection and retry.",
          { url, modelKey, fileName },
        );
      }
      throw networkError(
        `Interrupted download for ${modelKey}/${fileName}: ${err?.message || err}`,
        "Retry the command to resume a fresh download.",
        { url, modelKey, fileName },
      );
    }

    return Buffer.concat(chunks, loaded);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onCallerAbort);
  }
}

async function lookupCached(file, preferCompact, searchDirs) {
  for (const dir of searchDirs) {
    const standardPath = join(dir, `${file.sha256}.bin`);
    const standardBytes = await readVerifiedFile(standardPath, {
      expectedBytes: file.bytes,
      expectedSha256: file.sha256,
    });
    if (standardBytes) {
      return {
        bytes: standardBytes,
        path: standardPath,
        sha256: file.sha256,
        cached: true,
        source: "cache",
      };
    }

    if (preferCompact && file.compact?.decoded) {
      const compactPath = join(dir, `${file.compact.decoded}.bin`);
      const compactBytes = await readVerifiedFile(compactPath, {
        expectedSha256: file.compact.decoded,
      });
      if (compactBytes) {
        return {
          bytes: compactBytes,
          path: compactPath,
          sha256: file.compact.decoded,
          cached: true,
          source: "compact-cache",
        };
      }
    }
  }
  return null;
}

// Read-only check for `tooldrawer doctor`: is a verified copy of this file in
// the cache or a fallback cache? Never downloads, copies or writes.
export async function findCachedAsset(modelKey, fileName, { preferCompact = false } = {}) {
  const file = manifest[modelKey]?.files?.[fileName];
  if (!file) {
    throw inputError(
      `Unknown model asset: ${modelKey}/${fileName}`,
      "Verify the model key and file path in the asset manifest.",
      { modelKey, fileName },
    );
  }
  const found = await lookupCached(file, preferCompact, getSearchDirs());
  return found ? { path: found.path, sha256: found.sha256, source: found.source } : null;
}

// The same places ensureTesseractLangDir looks, read-only.
export async function findCachedTesseract() {
  const fileName = "eng.traineddata.gz";
  const file = manifest.tesseract?.files?.[fileName];
  if (!file) return null;
  const expected = { expectedBytes: file.bytes, expectedSha256: file.sha256 };
  const paths = [join(getCacheDir(), `tesseract-${file.sha256}`, fileName)];
  for (const dir of getSearchDirs()) {
    paths.push(join(dir, `${file.sha256}.bin`), join(dir, fileName), join(dir, `tesseract-${file.sha256}`, fileName));
  }
  for (const path of paths) {
    if (await readVerifiedFile(path, expected)) return { path, sha256: file.sha256, source: "cache" };
  }
  return null;
}

export function fetchAsset(...args) { return assetLookup(fetchAssetImpl, args); }
async function fetchAssetImpl(
  modelKey,
  fileName,
  { preferCompact = false, offline = false, onProgress, signal } = {},
) {
  signal?.throwIfAborted();
  const file = manifest[modelKey]?.files?.[fileName];
  if (!file) {
    throw inputError(
      `Unknown model asset: ${modelKey}/${fileName}`,
      "Verify the model key and file path in the asset manifest.",
      { modelKey, fileName },
    );
  }

  const cacheDir = getCacheDir();
  const searchDirs = getSearchDirs();

  const lookup = () => lookupCached(file, preferCompact, searchDirs);
  const cached = await lookup();
  if (cached) return cached;

  if (offline) {
    throw networkError(
      "Model asset not found in local cache while --offline is set.",
      "Run once without --offline to download verified weights.",
      { modelKey, fileName, sha256: file.sha256 },
    );
  }

  return withModelLock(cacheDir, file.sha256, signal, async () => {
    const filled = await lookup();
    if (filled) return filled;
    return downloadAsset(file, modelKey, fileName, cacheDir, preferCompact, onProgress, signal);
  });
}

async function downloadAsset(file, modelKey, fileName, cacheDir, preferCompact, onProgress, signal) {
  if (preferCompact && file.compact) {
    try {
      const compactUrl = `${MODEL_ORIGIN}/v1/${file.compact.sha256}.bin`;
      const compactBytes = await downloadBuffer(compactUrl, {
        expectedTotal: file.compact.bytes,
        modelKey,
        fileName,
        onProgress,
        signal,
      });
      if (
        compactBytes.length !== file.compact.bytes ||
        sha256(compactBytes) !== file.compact.sha256
      ) {
        throw networkError(
          `Compact asset checksum mismatch for ${modelKey}/${fileName}.`,
          "Falling back to standard model download.",
        );
      }
      const decodedRaw = await decodeKokoroCompact(compactBytes);
      const decoded = Buffer.from(
        decodedRaw.buffer,
        decodedRaw.byteOffset,
        decodedRaw.byteLength,
      );
      if (sha256(decoded) !== file.compact.decoded) {
        throw networkError(
          `Decoded compact asset checksum mismatch for ${modelKey}/${fileName}.`,
          "Falling back to standard model download.",
        );
      }
      const targetPath = join(cacheDir, `${file.compact.decoded}.bin`);
      await atomicWriteFile(targetPath, decoded);
      return {
        bytes: decoded,
        path: targetPath,
        sha256: file.compact.decoded,
        cached: false,
        source: "compact",
      };
    } catch (err) {
      if (signal?.aborted) throw err;
      // Fall through to standard download when compact download or decode fails.
    }
  }

  const baseUrl = `${MODEL_ORIGIN}/v1/${file.sha256}.bin`;
  const candidates = file.gzip
    ? [
        { url: `${baseUrl}.gz`, gzip: true },
        { url: baseUrl, gzip: false },
      ]
    : [{ url: baseUrl, gzip: false }];

  let lastError = null;
  for (const candidate of candidates) {
    try {
      let data = await downloadBuffer(candidate.url, {
        expectedTotal: file.bytes,
        modelKey,
        fileName,
        onProgress,
        signal,
      });

      const matchesRaw = data.length === file.bytes && sha256(data) === file.sha256;
      if (!matchesRaw && candidate.gzip && isGzipBuffer(data)) {
        try {
          data = gunzipSync(data);
        } catch (unzipErr) {
          throw networkError(
            `Failed to decompress ${modelKey}/${fileName}: ${unzipErr?.message || unzipErr}`,
            "Retry the download.",
            { url: candidate.url, modelKey, fileName },
          );
        }
      }

      if (data.length !== file.bytes || sha256(data) !== file.sha256) {
        throw networkError(
          `Downloaded asset failed integrity check for ${modelKey}/${fileName}.`,
          "Check your connection and retry.",
          {
            url: candidate.url,
            expectedBytes: file.bytes,
            actualBytes: data.length,
            expectedSha256: file.sha256,
          },
        );
      }

      const targetPath = join(cacheDir, `${file.sha256}.bin`);
      await atomicWriteFile(targetPath, data);
      return {
        bytes: data,
        path: targetPath,
        sha256: file.sha256,
        cached: false,
        source: "network",
      };
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err;
    }
  }

  throw (
    lastError ??
    networkError(
      `Failed to download ${modelKey}/${fileName}.`,
      "Check your network connection and retry.",
      { modelKey, fileName },
    )
  );
}

export function ensureTesseractLangDir(...args) { return assetLookup(ensureTesseractLangDirImpl, args); }
async function ensureTesseractLangDirImpl({ offline = false, onProgress, signal } = {}) {
  signal?.throwIfAborted();
  const tesseract = manifest.tesseract;
  const fileName = "eng.traineddata.gz";
  const file = tesseract?.files?.[fileName];
  if (!file) {
    throw inputError(
      "Tesseract language manifest entry is missing.",
      "Verify model-files.json contains tesseract/eng.traineddata.gz.",
    );
  }

  const cacheDir = getCacheDir();
  const langDir = join(cacheDir, `tesseract-${file.sha256}`);
  const targetFilePath = join(langDir, fileName);

  const existingTarget = await readVerifiedFile(targetFilePath, {
    expectedBytes: file.bytes,
    expectedSha256: file.sha256,
  });
  if (existingTarget) {
    return {
      langPath: langDir,
      filePath: targetFilePath,
      sha256: file.sha256,
      cached: true,
    };
  }

  for (const dir of getSearchDirs()) {
    const candidatePaths = [
      join(dir, `${file.sha256}.bin`),
      join(dir, fileName),
      join(dir, `tesseract-${file.sha256}`, fileName),
    ];
    for (const candidatePath of candidatePaths) {
      const found = await readVerifiedFile(candidatePath, {
        expectedBytes: file.bytes,
        expectedSha256: file.sha256,
      });
      if (found) {
        await atomicWriteFile(targetFilePath, found);
        return {
          langPath: langDir,
          filePath: targetFilePath,
          sha256: file.sha256,
          cached: true,
        };
      }
    }
  }

  if (offline) {
    throw networkError(
      "OCR language asset not found in local cache while --offline is set.",
      "Run once without --offline to download verified OCR weights.",
      { modelKey: "tesseract", fileName, sha256: file.sha256 },
    );
  }

  return withModelLock(cacheDir, file.sha256, signal, async () => {
    const filled = await readVerifiedFile(targetFilePath, {
      expectedBytes: file.bytes, expectedSha256: file.sha256,
    });
    if (filled) return { langPath: langDir, filePath: targetFilePath, sha256: file.sha256, cached: true };
    return downloadLanguage(tesseract, file, fileName, langDir, targetFilePath, onProgress, signal);
  });
}

async function downloadLanguage(tesseract, file, fileName, langDir, targetFilePath, onProgress, signal) {
  const urls = [`${MODEL_ORIGIN}/v1/${file.sha256}/${fileName}`];
  if (tesseract.base) {
    urls.push(`${tesseract.base}${fileName}`);
  }

  let lastError = null;
  for (const url of urls) {
    try {
      const data = await downloadBuffer(url, {
        expectedTotal: file.bytes,
        modelKey: "tesseract",
        fileName,
        onProgress,
        signal,
        headers: { "accept-encoding": "identity" },
      });
      if (data.length !== file.bytes || sha256(data) !== file.sha256) {
        throw networkError(
          "Downloaded OCR language data failed integrity check.",
          "Check your connection and retry.",
          {
            url,
            expectedBytes: file.bytes,
            actualBytes: data.length,
            expectedSha256: file.sha256,
          },
        );
      }
      await atomicWriteFile(targetFilePath, data);
      return {
        langPath: langDir,
        filePath: targetFilePath,
        sha256: file.sha256,
        cached: false,
      };
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err;
    }
  }

  throw (
    lastError ??
    networkError(
      "Failed to download OCR language data.",
      "Check your network connection and retry.",
      { modelKey: "tesseract", fileName },
    )
  );
}

// A user-configured cache directory may also contain unrelated files.
// Inventory and remove only the precise model names in this release.
async function modelFiles(cacheDir) {
  const names = new Set();
  for (const model of Object.values(manifest)) {
    for (const file of Object.values(model.files)) {
      names.add(file.sha256 + ".bin");
      if (file.compact?.decoded) names.add(file.compact.decoded + ".bin");
    }
  }
  const lang = manifest.tesseract.files["eng.traineddata.gz"];
  const subdir = "tesseract-" + lang.sha256;
  const entries = await readdir(cacheDir, { withFileTypes: true }).catch(e => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  const files = [];
  for (const entry of entries) {
    let name = entry.name;
    if (entry.isDirectory() && name === subdir) name += "/eng.traineddata.gz";
    else if (!entry.isFile() || !names.has(name)) continue;
    try {
      const info = await lstat(join(cacheDir, name));
      if (info.isFile()) files.push({ name, bytes: info.size });
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  return files;
}

export async function listCache() {
  const cacheDir = getCacheDir();
  const fallbackDirs = getFallbackCacheDirs();
  const files = await modelFiles(cacheDir);
  files.sort((a, b) => a.name.localeCompare(b.name));
  const totalBytes = files.reduce((sum, entry) => sum + entry.bytes, 0);
  return {
    cacheDir,
    fallbackDirs,
    fileCount: files.length,
    totalBytes,
    files,
  };
}

export async function clearCache() {
  const cacheDir = getCacheDir();
  let removedFiles = 0, freedBytes = 0;
  for (const file of await modelFiles(cacheDir)) {
    try {
      await unlink(join(cacheDir, file.name));
      removedFiles++;
      freedBytes += file.bytes;
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  return { cacheDir, removedFiles, freedBytes };
}
