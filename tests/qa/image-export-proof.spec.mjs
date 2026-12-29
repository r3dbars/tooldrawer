import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, rpc, localMedia } from "./fixture.mjs";
import { intercepted } from "./capture-metrics.mjs";
import { webUpscaler } from "../../src/tools/real-upscale.js";
import { qaRunHeaders } from "../../scripts/loop/qa-run.mjs";
import { routeImageRuntime } from "./helpers/image-preview.mjs";

test.use({ extraHTTPHeaders: qaRunHeaders() });

// Reopens actual exported PNG files from both the local website and a simulated
// MCP chat panel for Background Remover and Image Upscaler, using saved
// authorized fixtures only. Verifies transparency, retained subject detail,
// upscaled dimensions, nonblank pixels, second-input replacement (exposing
// stale exports), cached model reuse, and negative controls proving wrong
// outputs fail. All traffic stays local and audit-only.

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const FIXTURES = {
  daisy: join(ROOT, "public/examples/daisy.png"),
  studio: join(ROOT, "public/examples/studio.webp"),
  butterfly: join(ROOT, "public/examples/butterfly.png"),
  macaw: join(ROOT, "public/examples/macaw.webp"),
  dial: join(ROOT, "public/examples/dial.webp"),
};

const WEB_UPSCALE_SHA = webUpscaler.object.match(/\/([0-9a-f]{64})\.bin$/)?.[1] || "";

function findCachedFile(sha, expectedBytes) {
  if (!sha) return null;
  const candidates = [
    join(ROOT, "dist/qa-models", sha + ".bin"),
    ...(process.env.QA_MODEL_DIR ? [join(process.env.QA_MODEL_DIR, sha + ".bin")] : []),
    join(homedir(), ".cache/tooldrawer", sha + ".bin"),
  ];
  for (const path of candidates) {
    if (existsSync(path) && (!expectedBytes || statSync(path).size === expectedBytes)) return path;
  }
  return null;
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function assertCheck(condition, message) {
  if (!condition) throw new Error(message);
}

// Strict PNG header + IEND check on reopened file bytes.
function parsePngFile(bytes) {
  assertCheck(bytes instanceof Buffer && bytes.length >= 33, "export is too small to be a PNG");
  assertCheck(bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a", "export lacks PNG signature");
  assertCheck(bytes.subarray(12, 16).toString("ascii") === "IHDR", "export lacks IHDR chunk");
  const iend = bytes.subarray(bytes.length - 12);
  assertCheck(iend.readUInt32BE(0) === 0 && iend.subarray(4, 8).toString("ascii") === "IEND", "export PNG is truncated (missing IEND)");
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  assertCheck(width > 0 && height > 0, `invalid PNG dimensions ${width}x${height}`);
  return { width, height };
}

function mimeFor(pathOrName) {
  return pathOrName.toLowerCase().endsWith(".webp") ? "image/webp" : "image/png";
}

// Decode any PNG/WebP byte buffer in Chrome and compute a 32x32 RGB fingerprint
// plus raw RGBA bytes (unpremultiplied when supported).
async function decodeImage(page, bytes, mime = "image/png") {
  const { width, height, rgbaBase64, fp32 } = await page.evaluate(async ({ base64, mime }) => {
    const raw = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const blob = new Blob([raw], { type: mime });
    const bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none" });
    const { width, height } = bitmap;
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    const rgba = ctx.getImageData(0, 0, width, height).data;

    // 32x32 RGB fingerprint for cross-input stale-export detection.
    const small = new OffscreenCanvas(32, 32);
    const sg = small.getContext("2d", { willReadFrequently: true });
    sg.drawImage(bitmap, 0, 0, 32, 32);
    const spx = sg.getImageData(0, 0, 32, 32).data;
    const fp32 = Array.from(spx);
    bitmap.close();

    let s = "";
    for (let i = 0; i < rgba.length; i += 32768) s += String.fromCharCode(...rgba.subarray(i, i + 32768));
    return { width, height, rgbaBase64: btoa(s), fp32 };
  }, { base64: bytes.toString("base64"), mime });
  return { width, height, rgba: Buffer.from(rgbaBase64, "base64"), fp32 };
}

function fingerprintMae(a, b) {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < a.length; i += 4) {
    sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    count += 3;
  }
  return sum / count;
}

// Reopen and verify a Background Remover transparent PNG export against its
// reopened input file and (for second inputs) against the prior export.
async function verifyCutoutExport(page, { exportBytes, inputBytes, inputMime, expectedName, actualName, priorExport }) {
  assertCheck(expectedName.test(actualName.toLowerCase()), `cutout filename mismatch: got ${actualName}, expected ${expectedName}`);
  const header = parsePngFile(exportBytes);
  const [cut, src] = await Promise.all([
    decodeImage(page, exportBytes, "image/png"),
    decodeImage(page, inputBytes, inputMime),
  ]);
  assertCheck(cut.width === header.width && cut.height === header.height, `decoded cutout size ${cut.width}x${cut.height} != PNG header ${header.width}x${header.height}`);
  assertCheck(cut.width === src.width && cut.height === src.height, `cutout dimensions ${cut.width}x${cut.height} != input ${src.width}x${src.height}`);

  const total = cut.width * cut.height;
  const alphaAt = (x, y) => cut.rgba[(y * cut.width + x) * 4 + 3];
  const inset = Math.min(4, Math.floor(Math.min(cut.width, cut.height) / 10));
  const corners = [
    [inset, inset],
    [cut.width - 1 - inset, inset],
    [inset, cut.height - 1 - inset],
    [cut.width - 1 - inset, cut.height - 1 - inset],
  ].map(([x, y]) => alphaAt(x, y));
  assertCheck(corners.every((a) => a === 0), `cutout background corners are not transparent: [${corners.join(",")}]`);

  let clearCount = 0;
  let solidCount = 0;
  let faintCount = 0;
  let nearOpaqueCount = 0;
  let subjectRgbErrorSum = 0;
  let subjectLumaSum = 0;
  let subjectLumaSqSum = 0;
  let inputSubjectLumaSum = 0;
  let inputSubjectLumaSqSum = 0;
  let subjectEdgeSum = 0;
  let subjectEdgePairs = 0;

  const luma = (buf, idx) => 0.299 * buf[idx] + 0.587 * buf[idx + 1] + 0.114 * buf[idx + 2];

  for (let y = 0; y < cut.height; y++) {
    for (let x = 0; x < cut.width; x++) {
      const idx = (y * cut.width + x) * 4;
      const a = cut.rgba[idx + 3];
      if (a === 0) clearCount++;
      else if (a >= 250) {
        solidCount++;
        subjectRgbErrorSum +=
          Math.abs(cut.rgba[idx] - src.rgba[idx]) +
          Math.abs(cut.rgba[idx + 1] - src.rgba[idx + 1]) +
          Math.abs(cut.rgba[idx + 2] - src.rgba[idx + 2]);
        const yCut = luma(cut.rgba, idx);
        const ySrc = luma(src.rgba, idx);
        subjectLumaSum += yCut;
        subjectLumaSqSum += yCut * yCut;
        inputSubjectLumaSum += ySrc;
        inputSubjectLumaSqSum += ySrc * ySrc;
        if (x + 1 < cut.width && cut.rgba[idx + 7] >= 250) {
          subjectEdgeSum += Math.abs(yCut - luma(cut.rgba, idx + 4));
          subjectEdgePairs++;
        }
        if (y + 1 < cut.height && cut.rgba[idx + cut.width * 4 + 3] >= 250) {
          subjectEdgeSum += Math.abs(yCut - luma(cut.rgba, idx + cut.width * 4));
          subjectEdgePairs++;
        }
      }
      if (a > 0 && a < 5) faintCount++;
      if (a > 250 && a < 255) nearOpaqueCount++;
    }
  }

  const clearRatio = clearCount / total;
  const solidRatio = solidCount / total;
  assertCheck(clearRatio >= 0.25, `cutout transparent ratio too low: ${clearRatio.toFixed(4)}`);
  assertCheck(faintCount === 0, `cutout retains ${faintCount} faint background pixels (alpha 1..4)`);
  assertCheck(nearOpaqueCount === 0, `cutout retains ${nearOpaqueCount} near-opaque pixels (alpha 251..254)`);
  assertCheck(solidRatio >= 0.10 && solidRatio <= 0.85, `cutout solid subject ratio out of range: ${solidRatio.toFixed(4)}`);

  // Center region check ensures the subject itself survived, not just stray edge pixels.
  let centerSolid = 0;
  let centerTotal = 0;
  const x0 = Math.floor(cut.width * 0.3);
  const x1 = Math.ceil(cut.width * 0.7);
  const y0 = Math.floor(cut.height * 0.3);
  const y1 = Math.ceil(cut.height * 0.7);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      centerTotal++;
      if (alphaAt(x, y) === 255) centerSolid++;
    }
  }
  const centerSolidRatio = centerSolid / centerTotal;
  assertCheck(centerSolidRatio >= 0.20, `cutout lost central subject pixels: centerSolidRatio=${centerSolidRatio.toFixed(4)}`);

  const subjectMae = subjectRgbErrorSum / (solidCount * 3);
  const meanCut = subjectLumaSum / solidCount;
  const subjectLumaStd = Math.sqrt(Math.max(0, subjectLumaSqSum / solidCount - meanCut * meanCut));
  const meanSrc = inputSubjectLumaSum / solidCount;
  const inputSubjectLumaStd = Math.sqrt(Math.max(0, inputSubjectLumaSqSum / solidCount - meanSrc * meanSrc));
  const subjectEdgeMean = subjectEdgePairs ? subjectEdgeSum / subjectEdgePairs : 0;

  assertCheck(subjectMae <= 6, `cutout subject RGB fidelity failed: subjectMae=${subjectMae.toFixed(2)}`);
  assertCheck(subjectLumaStd >= 15, `cutout subject detail collapsed (flat fill): subjectLumaStd=${subjectLumaStd.toFixed(2)}`);
  assertCheck(subjectEdgeMean >= 4, `cutout subject texture/edge detail missing: subjectEdgeMean=${subjectEdgeMean.toFixed(2)}`);
  assertCheck(Math.abs(subjectLumaStd - inputSubjectLumaStd) <= 6,
    `cutout subject contrast diverged from input: ${subjectLumaStd.toFixed(2)} vs ${inputSubjectLumaStd.toFixed(2)}`);

  const digest = sha256(exportBytes);
  let priorFpMae = null;
  if (priorExport) {
    assertCheck(digest !== priorExport.sha256, "stale cutout export: second export has identical SHA-256 to first export");
    priorFpMae = fingerprintMae(cut.fp32, priorExport.fp32);
    assertCheck(priorFpMae >= 15, `stale cutout export: visual fingerprint too close to prior export (mae=${priorFpMae.toFixed(2)})`);
  }

  return {
    tool: "cutout",
    file: actualName,
    width: cut.width,
    height: cut.height,
    bytes: exportBytes.length,
    sha256: digest,
    corners,
    clearRatio: Number(clearRatio.toFixed(4)),
    solidRatio: Number(solidRatio.toFixed(4)),
    centerSolidRatio: Number(centerSolidRatio.toFixed(4)),
    faintCount,
    nearOpaqueCount,
    subjectMae: Number(subjectMae.toFixed(2)),
    subjectLumaStd: Number(subjectLumaStd.toFixed(2)),
    inputSubjectLumaStd: Number(inputSubjectLumaStd.toFixed(2)),
    subjectEdgeMean: Number(subjectEdgeMean.toFixed(2)),
    priorFpMae: priorFpMae === null ? null : Number(priorFpMae.toFixed(2)),
    fp32: cut.fp32,
  };
}

// Reopen and verify an Image Upscaler PNG export against its reopened input
// file, exact scale factor, nonblank pixel detail, and (for second inputs)
// against the prior export to expose stale exports.
async function verifyUpscaleExport(page, { exportBytes, inputBytes, inputMime, scale, expectedName, actualName, priorExport }) {
  assertCheck(expectedName.test(actualName.toLowerCase()), `upscale filename mismatch: got ${actualName}, expected ${expectedName}`);
  const header = parsePngFile(exportBytes);
  const [big, src] = await Promise.all([
    decodeImage(page, exportBytes, "image/png"),
    decodeImage(page, inputBytes, inputMime),
  ]);
  const expectedWidth = src.width * scale;
  const expectedHeight = src.height * scale;
  assertCheck(header.width === expectedWidth && header.height === expectedHeight,
    `upscale PNG header ${header.width}x${header.height} != expected ${expectedWidth}x${expectedHeight} (${scale}x)`);
  assertCheck(big.width === expectedWidth && big.height === expectedHeight,
    `decoded upscale size ${big.width}x${big.height} != expected ${expectedWidth}x${expectedHeight}`);

  const total = big.width * big.height;
  let opaqueCount = 0;
  let minLuma = 255;
  let maxLuma = 0;
  let lumaSum = 0;
  let lumaSqSum = 0;
  let edgeSum = 0;
  let edgePairs = 0;
  const luma = (buf, idx) => 0.299 * buf[idx] + 0.587 * buf[idx + 1] + 0.114 * buf[idx + 2];

  for (let y = 0; y < big.height; y++) {
    for (let x = 0; x < big.width; x++) {
      const idx = (y * big.width + x) * 4;
      if (big.rgba[idx + 3] >= 250) opaqueCount++;
      const lv = luma(big.rgba, idx);
      if (lv < minLuma) minLuma = lv;
      if (lv > maxLuma) maxLuma = lv;
      lumaSum += lv;
      lumaSqSum += lv * lv;
      if (x + 1 < big.width) {
        edgeSum += Math.abs(lv - luma(big.rgba, idx + 4));
        edgePairs++;
      }
      if (y + 1 < big.height) {
        edgeSum += Math.abs(lv - luma(big.rgba, idx + big.width * 4));
        edgePairs++;
      }
    }
  }

  const opaqueRatio = opaqueCount / total;
  const lumaMean = lumaSum / total;
  const lumaStd = Math.sqrt(Math.max(0, lumaSqSum / total - lumaMean * lumaMean));
  const lumaRange = maxLuma - minLuma;
  const edgeMean = edgePairs ? edgeSum / edgePairs : 0;

  // Scale-invariant spatial detail: compare step-`scale` gradients in the
  // upscaled output against 1-px gradients in the reopened input.
  let scaledEdgeSum = 0;
  let scaledEdgePairs = 0;
  for (let y = 0; y < big.height; y += scale) {
    for (let x = 0; x < big.width; x += scale) {
      const idx = (y * big.width + x) * 4;
      const lv = luma(big.rgba, idx);
      if (x + scale < big.width) {
        scaledEdgeSum += Math.abs(lv - luma(big.rgba, idx + scale * 4));
        scaledEdgePairs++;
      }
      if (y + scale < big.height) {
        scaledEdgeSum += Math.abs(lv - luma(big.rgba, idx + big.width * scale * 4));
        scaledEdgePairs++;
      }
    }
  }
  const scaledEdgeMean = scaledEdgePairs ? scaledEdgeSum / scaledEdgePairs : 0;

  let inputEdgeSum = 0;
  let inputEdgePairs = 0;
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const idx = (y * src.width + x) * 4;
      const lv = luma(src.rgba, idx);
      if (x + 1 < src.width) {
        inputEdgeSum += Math.abs(lv - luma(src.rgba, idx + 4));
        inputEdgePairs++;
      }
      if (y + 1 < src.height) {
        inputEdgeSum += Math.abs(lv - luma(src.rgba, idx + src.width * 4));
        inputEdgePairs++;
      }
    }
  }
  const inputEdgeMean = inputEdgePairs ? inputEdgeSum / inputEdgePairs : 0;

  assertCheck(opaqueRatio >= 0.95, `upscale export is transparent/blank: opaqueRatio=${opaqueRatio.toFixed(4)}`);
  assertCheck(lumaRange >= 100, `upscale export appears blank/flat: lumaRange=${lumaRange.toFixed(2)}`);
  assertCheck(lumaStd >= 25, `upscale export lacks pixel variance (blank/flat): lumaStd=${lumaStd.toFixed(2)}`);
  assertCheck(edgeMean >= 1.5, `upscale export lacks pixel transitions: edgeMean=${edgeMean.toFixed(2)}`);
  // Box-downsample the reopened upscaled image back to input resolution and
  // compare RGB against the reopened input file to prove content fidelity.
  let downErr = 0;
  const blockPixels = scale * scale;
  for (let sy = 0; sy < src.height; sy++) {
    for (let sx = 0; sx < src.width; sx++) {
      let r = 0, g = 0, b = 0;
      const baseY = sy * scale;
      const baseX = sx * scale;
      for (let dy = 0; dy < scale; dy++) {
        const row = (baseY + dy) * big.width;
        for (let dx = 0; dx < scale; dx++) {
          const bi = (row + baseX + dx) * 4;
          r += big.rgba[bi];
          g += big.rgba[bi + 1];
          b += big.rgba[bi + 2];
        }
      }
      const si = (sy * src.width + sx) * 4;
      downErr +=
        Math.abs(r / blockPixels - src.rgba[si]) +
        Math.abs(g / blockPixels - src.rgba[si + 1]) +
        Math.abs(b / blockPixels - src.rgba[si + 2]);
    }
  }
  const downsampleMae = downErr / (src.width * src.height * 3);
  assertCheck(downsampleMae <= 22, `upscale content does not match input image: downsampleMae=${downsampleMae.toFixed(2)}`);
  assertCheck(scaledEdgeMean >= Math.max(4, inputEdgeMean * 0.6),
    `upscale export lost input sharpness/detail: scaledEdgeMean=${scaledEdgeMean.toFixed(2)} vs inputEdgeMean=${inputEdgeMean.toFixed(2)}`);

  const digest = sha256(exportBytes);
  let priorFpMae = null;
  if (priorExport) {
    assertCheck(digest !== priorExport.sha256, "stale upscale export: second export has identical SHA-256 to first export");
    priorFpMae = fingerprintMae(big.fp32, priorExport.fp32);
    assertCheck(priorFpMae >= 25, `stale upscale export: visual fingerprint too close to prior export (mae=${priorFpMae.toFixed(2)})`);
  }

  return {
    tool: "upscale",
    scale,
    file: actualName,
    inputWidth: src.width,
    inputHeight: src.height,
    width: big.width,
    height: big.height,
    bytes: exportBytes.length,
    sha256: digest,
    opaqueRatio: Number(opaqueRatio.toFixed(4)),
    lumaRange: Number(lumaRange.toFixed(2)),
    lumaStd: Number(lumaStd.toFixed(2)),
    edgeMean: Number(edgeMean.toFixed(2)),
    scaledEdgeMean: Number(scaledEdgeMean.toFixed(2)),
    inputEdgeMean: Number(inputEdgeMean.toFixed(2)),
    downsampleMae: Number(downsampleMae.toFixed(2)),
    priorFpMae: priorFpMae === null ? null : Number(priorFpMae.toFixed(2)),
    fp32: big.fp32,
  };
}

// Route locally cached model binaries so tests reuse cached weights without
// redundant downloads, and keep all telemetry/app traffic local and audit-only.
async function setupLocalAuditRouting(page, { allowExamples = false } = {}) {
  const events = [];
  const liveSiteBlocked = [];
  const cachedHits = [];

  const headers = { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" };
  // Use real local runtime builds. This exercises inference, not CDN delivery.
  await page.route(/^https?:/, async route => {
    const url = new URL(route.request().url());
    if (["localhost", "127.0.0.1"].includes(url.hostname)) return route.fallback();
    const media = localMedia(route, { examples: allowExamples });
    if (media) return media;
    // The chat card shows the tool's own icon.
    if (/^\/art\/tools\/[a-z-]+\.svg$/.test(url.pathname)) return route.fulfill({ path: join(ROOT, "public", url.pathname), headers });
    if (url.hostname === "cdn.jsdelivr.net") {
      // The bundled library defaults to a directory string. The panel expects
      // separate module and WASM paths when choosing a runtime mirror.
      if (url.pathname.startsWith("/npm/@huggingface/transformers@")) {
        return route.fulfill({ headers, contentType: "text/javascript", body: `
          import { env } from "./transformers.min.js";
          export * from "./transformers.min.js";
          env.backends.onnx.wasm.wasmPaths = {
            mjs: new URL("./ort-wasm-simd-threaded.mjs", import.meta.url).href,
            wasm: new URL("./ort-wasm-simd-threaded.wasm", import.meta.url).href,
          };
        ` });
      }
      const file = basename(url.pathname);
      const dir = file === "transformers.min.js" ? "public/edit-video-runtime" : "node_modules/onnxruntime-web/dist";
      if (file === "transformers.min.js" || /^ort[.a-z-]+\.(mjs|wasm)$/.test(file)) {
        return route.fulfill({ path: join(ROOT, dir, file), headers });
      }
    }
    const mirror = /^https:\/\/models\.tooldrawer\.app\/v1\/([a-f0-9]{64})\.bin(?:\.gz)?$/.exec(url.href);
    const sha = url.href === webUpscaler.url ? WEB_UPSCALE_SHA : mirror?.[1];
    if (sha) {
      const path = findCachedFile(sha, sha === WEB_UPSCALE_SHA ? webUpscaler.bytes : undefined);
      if (path) {
        cachedHits.push(sha);
        return route.fulfill({ path, headers, contentType: "application/octet-stream" });
      }
    }
    liveSiteBlocked.push(url.origin + url.pathname);
    return route.abort("blockedbyclient");
  });
  await routeImageRuntime(page);

  // Intercept every telemetry event batch locally; nothing leaves the machine.
  await page.route(/\/api\/(panel-)?events$/, async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      intercepted.add(req);
      try {
        const body = JSON.parse(req.postData() || "[]");
        events.push(...(body.events ?? body));
      } catch {}
    }
    return route.fulfill({ status: 202, headers: { "access-control-allow-origin": "*" } });
  });

  return { events, liveSiteBlocked, cachedHits };
}

async function openWebsite(page, id) {
  const audit = await setupLocalAuditRouting(page, { allowExamples: false });
  await page.goto("/" + id + "?td_probe=audit");
  const root = page.locator(`main[data-panel="${id}"]`);
  await expect(root).toBeVisible();
  const save = async (button, label) => {
    const pending = page.waitForEvent("download", { timeout: 120_000 });
    await button.click();
    const file = await pending;
    const savedPath = await file.path();
    expect(savedPath, "browser wrote download to disk").toBeTruthy();
    const bytes = await readFile(savedPath);
    const name = file.suggestedFilename();
    await persistEvidence(`web-${label}-${name}`, bytes);
    return { bytes, name };
  };
  return { root, save, audit };
}

async function openSimulatedPanel(page, request, id) {
  const headers = { "User-Agent": "ChatGPT-local-QA" };
  const { resources } = await rpc(request, "resources/list", {}, headers);
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri }, headers);
  await page.goto("/health");
  const audit = await setupLocalAuditRouting(page, { allowExamples: true });
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe></iframe>`);
  await page.evaluate((html) => {
    const frame = document.querySelector("iframe");
    Object.assign(window, { methods: [], saves: [] });
    window.addEventListener("message", (event) => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.methods.push(method);
      if (method === "ui/download-file") window.saves.push(params.contents[0].resource);
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion,
        hostInfo: { name: "ChatGPT", version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {}, openLinks: {} },
        hostContext: {},
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, contents[0].text);
  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 10_000 });

  const result = await rpc(request, "tools/call", { name: id, arguments: {} }, headers);
  await page.evaluate((params) => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params,
  }, "*"), result);

  const app = page.frameLocator("iframe");
  const root = app.locator(`main[data-panel="${id}"]`);
  await expect(root).toBeVisible();
  await expect(root.locator(".pick")).toBeVisible();

  const save = async (button, label) => {
    const before = await page.evaluate(() => window.saves.length);
    await button.click();
    await app.getByRole("button", { name: "Save via chat app" }).click();
    await expect.poll(() => page.evaluate(() => window.saves.length), { timeout: 60_000 }).toBe(before + 1);
    const file = await page.evaluate((n) => window.saves[n], before);
    const name = basename(file.uri);
    const raw = file.blob ? Buffer.from(file.blob, "base64") : Buffer.from(file.text || "");
    // Write to disk and reopen to prove the exported file round-trips cleanly.
    const outPath = test.info().outputPath(`panel-${label}-${name}`);
    await writeFile(outPath, raw);
    const bytes = await readFile(outPath);
    await persistEvidence(`panel-${label}-${name}`, bytes);
    return { bytes, name };
  };
  return { root, save, audit };
}

async function persistEvidence(name, content) {
  const dir = process.env.PROOF_EVIDENCE_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), content);
}

const btn = (root, name) => root.getByRole("button", { name, exact: true });

async function waitReady(root, button, audit) {
  const retry = btn(root, "Retry");
  await expect(button.or(retry)).toBeVisible({ timeout: 180_000 });
  expect(audit.liveSiteBlocked, "uncached requests").toEqual([]);
  await expect(retry).toBeHidden();
  await expect(button).toBeEnabled();
  await expect(root.locator(".readout")).toHaveText("", { timeout: 15_000 });
}

for (const surface of ["web", "panel"]) {
  const web = surface === "web";
  for (const tool of ["cutout", "upscale"]) {
    const cutout = tool === "cutout";
    const scale = 4;
    const inputs = cutout ? ["daisy", "studio"] : ["butterfly", "macaw"];
    test(`${web ? "@site website" : "@mcp simulated panel"} @${tool} reopens both ${cutout ? "transparent cutouts" : scale + "x upscales"} and rejects stale exports`, async ({ page, request }) => {
      test.setTimeout(300_000);
      const { root, save, audit } = web ? await openWebsite(page, tool) : await openSimulatedPanel(page, request, tool);
      const verify = cutout ? verifyCutoutExport : verifyUpscaleExport;
      const button = btn(root, cutout ? "Save transparent PNG" : "Save PNG");
      const results = [];
      let priorExport;
      for (const [i, key] of inputs.entries()) {
        if (i) {
          await btn(root, "Start over").click();
          await expect(root.locator(".pick")).toBeVisible();
          await expect(button).toBeHidden();
        }
        const path = FIXTURES[key];
        await root.locator('input[type="file"]').setInputFiles(path);
        await waitReady(root, button, audit);
        const file = await save(button, tool + "-" + (i + 1));
        priorExport = await verify(page, {
          inputBytes: await readFile(path), inputMime: mimeFor(path), scale,
          exportBytes: file.bytes, actualName: file.name, priorExport,
          expectedName: new RegExp("^" + key + "-" + (cutout ? "cutout" : "upscaled") + "\\.png$"),
        });
        results.push({ ...priorExport, fp32: undefined });
      }
      expect(audit.events.filter(e => e.event === "error")).toEqual([]);
      expect(audit.liveSiteBlocked).toEqual([]);
      expect(audit.cachedHits.length).toBeGreaterThan(0);
      const body = JSON.stringify({ surface, tool, models: audit.cachedHits, results }, null, 2);
      const name = surface + "-" + tool + "-proof.json";
      await test.info().attach(name, { body, contentType: "application/json" });
      await persistEvidence(name, body + "\n");
    });
  }
}

// Encode helper for negative-control PNG files (all reopened through the exact
// same verifiers used on real exports).
async function encodePngFromCanvas(page, kind, payload) {
  const base64 = await page.evaluate(async ({ kind, payload }) => {
    const c = new OffscreenCanvas(payload.width, payload.height);
    const g = c.getContext("2d");
    if (kind === "blank-transparent") {
      g.clearRect(0, 0, payload.width, payload.height);
    } else if (kind === "blank-white") {
      g.fillStyle = "#ffffff";
      g.fillRect(0, 0, payload.width, payload.height);
    } else if (kind === "flat-silhouette") {
      // Valid transparent background + centered opaque silhouette (clean snapped
      // alpha), but flat gray RGB (zero retained subject detail).
      g.clearRect(0, 0, payload.width, payload.height);
      const img = g.createImageData(payload.width, payload.height);
      const { data } = img;
      const cx = payload.width / 2, cy = payload.height / 2;
      const rx = payload.width * 0.28, ry = payload.height * 0.35;
      for (let y = 0; y < payload.height; y++) {
        for (let x = 0; x < payload.width; x++) {
          const dx = (x - cx) / rx, dy = (y - cy) / ry;
          if (dx * dx + dy * dy <= 1) {
            const i = (y * payload.width + x) * 4;
            data[i] = 128;
            data[i + 1] = 128;
            data[i + 2] = 128;
            data[i + 3] = 255;
          }
        }
      }
      g.putImageData(img, 0, 0);
    } else if (kind === "reencode-scaled" || kind === "wrong-subject-cutout") {
      const raw = Uint8Array.from(atob(payload.base64), (ch) => ch.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([raw], { type: payload.mime }));
      g.drawImage(bmp, 0, 0, payload.width, payload.height);
      bmp.close();
      if (kind === "wrong-subject-cutout") {
        // Punch transparent corners so transparency checks pass while subject content is wrong.
        const img = g.getImageData(0, 0, payload.width, payload.height);
        const { data } = img;
        const cx = payload.width / 2, cy = payload.height / 2;
        const rx = payload.width * 0.35, ry = payload.height * 0.38;
        for (let y = 0; y < payload.height; y++) {
          for (let x = 0; x < payload.width; x++) {
            const dx = (x - cx) / rx, dy = (y - cy) / ry;
            if (dx * dx + dy * dy > 1) data[(y * payload.width + x) * 4 + 3] = 0;
          }
        }
        g.putImageData(img, 0, 0);
      }
    }
    const blob = await c.convertToBlob({ type: "image/png" });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = "";
    for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(s);
  }, { kind, payload });
  return Buffer.from(base64, "base64");
}

async function expectRejection(label, fn, pattern) {
  let caught = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  expect(caught, `negative control "${label}" MUST fail`).toBeTruthy();
  expect(caught.message, `negative control "${label}" error message`).toMatch(pattern);
  return { label, error: caught.message };
}

test("@site @cutout @upscale negative control proves wrong, blank, flattened and stale exports fail", async ({ page }) => {
  await page.goto("/health");
  const daisyBytes = await readFile(FIXTURES.daisy);
  const butterflyBytes = await readFile(FIXTURES.butterfly);
  const macawBytes = await readFile(FIXTURES.macaw);
  const dialBytes = await readFile(FIXTURES.dial);

  const results = [];

  // 1. Cutout with unremoved opaque background (original daisy.png) fails transparency.
  results.push(await expectRejection("cutout-no-transparency", () => verifyCutoutExport(page, {
    exportBytes: daisyBytes,
    inputBytes: daisyBytes,
    inputMime: "image/png",
    expectedName: /^daisy-cutout\.png$/,
    actualName: "daisy-cutout.png",
  }), /corners are not transparent/i));

  // 2. Cutout blank/all-transparent PNG fails retained subject check.
  const blankCutout = await encodePngFromCanvas(page, "blank-transparent", { width: 680, height: 440 });
  results.push(await expectRejection("cutout-blank-transparent", () => verifyCutoutExport(page, {
    exportBytes: blankCutout,
    inputBytes: daisyBytes,
    inputMime: "image/png",
    expectedName: /^daisy-cutout\.png$/,
    actualName: "daisy-cutout.png",
  }), /solid subject ratio out of range/i));

  // 3. Cutout with valid transparency mask but flattened gray subject fails retained detail / RGB fidelity.
  const flatSilhouette = await encodePngFromCanvas(page, "flat-silhouette", { width: 680, height: 440 });
  results.push(await expectRejection("cutout-lost-subject-detail", () => verifyCutoutExport(page, {
    exportBytes: flatSilhouette,
    inputBytes: daisyBytes,
    inputMime: "image/png",
    expectedName: /^daisy-cutout\.png$/,
    actualName: "daisy-cutout.png",
  }), /subject RGB fidelity failed|subject detail collapsed/i));

  // 4. Cutout stale export from Input 1 (daisy dimensions) submitted for Input 2 (butterfly) fails.
  const wrongDimCutout = await encodePngFromCanvas(page, "wrong-subject-cutout", {
    width: 680, height: 440, base64: daisyBytes.toString("base64"), mime: "image/png",
  });
  results.push(await expectRejection("cutout-stale-wrong-dimensions", () => verifyCutoutExport(page, {
    exportBytes: wrongDimCutout,
    inputBytes: butterflyBytes,
    inputMime: "image/png",
    expectedName: /^butterfly-cutout\.png$/,
    actualName: "butterfly-cutout.png",
  }), /cutout dimensions 680x440 != input 240x160/i));

  // 5. Cutout same-dimension wrong-subject export (daisy content at 240x160) submitted for butterfly fails.
  const wrongSubjectSameDim = await encodePngFromCanvas(page, "wrong-subject-cutout", {
    width: 240, height: 160, base64: daisyBytes.toString("base64"), mime: "image/png",
  });
  results.push(await expectRejection("cutout-same-dim-wrong-subject", () => verifyCutoutExport(page, {
    exportBytes: wrongSubjectSameDim,
    inputBytes: butterflyBytes,
    inputMime: "image/png",
    expectedName: /^butterfly-cutout\.png$/,
    actualName: "butterfly-cutout.png",
  }), /subject RGB fidelity failed/i));

  // 6. Upscale wrong dimensions (1x un-upscaled butterfly.png when 4x expected) fails.
  results.push(await expectRejection("upscale-unscaled-1x", () => verifyUpscaleExport(page, {
    exportBytes: butterflyBytes,
    inputBytes: butterflyBytes,
    inputMime: "image/png",
    scale: 4,
    expectedName: /^butterfly-upscaled\.png$/,
    actualName: "butterfly-upscaled.png",
  }), /240x160 != expected 960x640/i));

  // 7. Upscale blank white PNG at exact 4x dimensions fails nonblank pixel check.
  const blankWhite4x = await encodePngFromCanvas(page, "blank-white", { width: 960, height: 640 });
  results.push(await expectRejection("upscale-blank-white-4x", () => verifyUpscaleExport(page, {
    exportBytes: blankWhite4x,
    inputBytes: butterflyBytes,
    inputMime: "image/png",
    scale: 4,
    expectedName: /^butterfly-upscaled\.png$/,
    actualName: "butterfly-upscaled.png",
  }), /blank\/flat/i));

  // 8. Upscale blank transparent PNG at exact 4x dimensions fails nonblank pixel check.
  const blankClear4x = await encodePngFromCanvas(page, "blank-transparent", { width: 960, height: 640 });
  results.push(await expectRejection("upscale-blank-transparent-4x", () => verifyUpscaleExport(page, {
    exportBytes: blankClear4x,
    inputBytes: butterflyBytes,
    inputMime: "image/png",
    scale: 4,
    expectedName: /^butterfly-upscaled\.png$/,
    actualName: "butterfly-upscaled.png",
  }), /transparent\/blank/i));

  // 9. Upscale stale export from Input 1 (butterfly 960x640) submitted for Input 2 (macaw 896x896) fails.
  const staleButterfly4x = await encodePngFromCanvas(page, "reencode-scaled", {
    width: 960, height: 640, base64: butterflyBytes.toString("base64"), mime: "image/png",
  });
  results.push(await expectRejection("upscale-stale-prior-input", () => verifyUpscaleExport(page, {
    exportBytes: staleButterfly4x,
    inputBytes: macawBytes,
    inputMime: "image/webp",
    scale: 4,
    expectedName: /^macaw-upscaled\.png$/,
    actualName: "macaw-upscaled.png",
  }), /960x640 != expected 896x896/i));

  // 10. Upscale same-dimension wrong-image export (dial.webp scaled to 896x896) submitted for macaw.webp fails.
  const wrongContent4x = await encodePngFromCanvas(page, "reencode-scaled", {
    width: 896, height: 896, base64: dialBytes.toString("base64"), mime: "image/webp",
  });
  results.push(await expectRejection("upscale-same-dim-wrong-content", () => verifyUpscaleExport(page, {
    exportBytes: wrongContent4x,
    inputBytes: macawBytes,
    inputMime: "image/webp",
    scale: 4,
    expectedName: /^macaw-upscaled\.png$/,
    actualName: "macaw-upscaled.png",
  }), /content does not match input image/i));

  // 11. Identical digest/fingerprint stale check triggers even when dimensions and content otherwise match.
  const referenceMacaw4x = await encodePngFromCanvas(page, "reencode-scaled", {
    width: 896, height: 896, base64: macawBytes.toString("base64"), mime: "image/webp",
  });
  const firstValid = await verifyUpscaleExport(page, {
    exportBytes: referenceMacaw4x,
    inputBytes: macawBytes,
    inputMime: "image/webp",
    scale: 4,
    expectedName: /^macaw-upscaled\.png$/,
    actualName: "macaw-upscaled.png",
  });
  results.push(await expectRejection("upscale-stale-identical-digest", () => verifyUpscaleExport(page, {
    exportBytes: referenceMacaw4x,
    inputBytes: macawBytes,
    inputMime: "image/webp",
    scale: 4,
    expectedName: /^macaw-upscaled\.png$/,
    actualName: "macaw-upscaled.png",
    priorExport: firstValid,
  }), /stale upscale export: second export has identical SHA-256/i));

  await test.info().attach("negative-controls-proof.json", { body: JSON.stringify(results, null, 2), contentType: "application/json" });
  await persistEvidence("negative-controls-proof.json", JSON.stringify(results, null, 2) + "\n");
});
