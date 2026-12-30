// Every surface runs Real-ESRGAN 4×. Pin each decoded CPU result separately.
// docs/parity.md records where the pixels came from.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { maskScores } from "../bench/metrics.mjs";
import { readImage, sha256 } from "./media.mjs";
import { finishedBackend } from "./backend.mjs";
import reference from "./upscale-reference.json" with { type: "json" };

export function pngDiff(x, y) {
  if (x.width !== y.width || x.height !== y.height) return { size_equal: 0 };
  const ax = new Uint8Array(x.width * x.height), ay = new Uint8Array(ax.length);
  let sum = 0, varied = false;
  for (let i = 0; i < x.rgba.length; i++) sum += Math.abs(x.rgba[i] - y.rgba[i]);
  for (let p = 0; p < ax.length; p++) {
    ax[p] = x.rgba[4 * p + 3];
    ay[p] = y.rgba[4 * p + 3];
    varied ||= ax[p] !== 255 || ay[p] !== 255;
  }
  const f = { size_equal: 1, pixel_mae: sum / x.rgba.length / 255 };
  if (varied) {
    // Two transparent masks agree, but maskScores has no union to divide by.
    const empty = !ax.some(v => v >= 128) && !ay.some(v => v >= 128);
    const m = empty ? { iou: 1, alphaMAE: ax.reduce((s, v, i) => s + Math.abs(v - ay[i]), 0) / (255 * ax.length) } : maskScores(ax, ay);
    f.alpha_iou = m.iou;
    f.alpha_mae = m.alphaMAE;
  }
  return f;
}

export const fingerprint = ({ width, height, rgba }) => ({ width, height, sha256: sha256(rgba) });
const profile = { web: "web", panel: "panel", directory: "panel", cli: "package", "local-mcp": "package" };

// A hardware adapter can still lead to CPU execution. Use the upscaler's
// completed step for this save, ignoring model loads and failed attempts.
export function upscaleBackend(events, from = 0) {
  const done = events.find((e, i) => i >= from && e.tool === "upscale" &&
    e.event === "run_finished" && e.action === "step_complete");
  if (done?.backend === "wasm" || done?.backend === "webgpu") return done.backend;
}

// Match the normal website save against a separate CPU save of this exact input.
// On a CPU-only machine require exact agreement and report that no GPU ran.
export function checkDefault(tool, cpu, normal, backend, limits) {
  const diff = pngDiff(cpu, normal);
  const report = { ...fingerprint(normal), backend, ...diff, ok: false };
  if (!diff.size_equal) return report;
  if (backend === "wasm") report.ok = diff.pixel_mae === 0;
  else if (backend === "webgpu" && tool === "cutout") {
    report.ok = diff.pixel_mae <= limits.pixel_mae && diff.alpha_iou >= limits.alpha_iou && diff.alpha_mae <= limits.alpha_mae;
  } else if (backend === "webgpu" && tool === "upscale") {
    // Same limits as tests/qa/upscale-gpu.spec.mjs. Check alpha separately.
    let max = 0, sum = 0, alpha = 0;
    for (let i = 0; i < cpu.rgba.length; i++) {
      const delta = Math.abs(cpu.rgba[i] - normal.rgba[i]);
      if (i % 4 === 3) alpha = Math.max(alpha, delta);
      else { max = Math.max(max, delta); sum += delta; }
    }
    const mean = sum / (cpu.width * cpu.height * 3);
    Object.assign(report, { max, mean, alpha, ok: max <= 2 && mean < 0.01 && alpha === 0 });
  }
  return report;
}

// The exact picture a surface must save. The package has one per backend, chosen by the backend that
// finished. A backend nobody has measured has no reference, so its save cannot pass.
export function referenceFor(surface, backend) {
  const { backends, ...target } = reference[profile[surface]];
  if (!backends) return target;
  const sha256 = Object.hasOwn(backends, backend) ? backends[backend] : null;
  return { ...target, sha256, ...(!sha256 && { unverified: backend ? `no measured reference for ${backend}` : "the finished backend was not recorded" }) };
}

export async function inspectPhotos(c, results, dir, limits) {
  const outputs = {};
  for (const surface of c.surfaces) {
    if (results[surface]?.type !== "png") continue;
    const image = results[surface].image = await readImage(results[surface].bytes);
    const actual = outputs[surface] = fingerprint(image);
    if (c.tool === "upscale") {
      if (profile[surface] === "package") actual.backend = finishedBackend(
        await readFile(join(dir, surface + ".backend.json"), "utf8").then(JSON.parse).catch(() => null)) ?? null;
      const target = referenceFor(surface, actual.backend);
      actual.model = "Real-ESRGAN 4×";
      actual.sizeMatch = actual.width === target.width && actual.height === target.height;
      actual.pixelMatch = actual.sha256 === target.sha256;
      if (target.unverified) actual.unverified = target.unverified;
    }
  }
  if (!outputs.web) return { outputs };
  let webDefault;
  try {
    const meta = async name => JSON.parse(await readFile(join(dir, name + ".meta.json"), "utf8"));
    if ((await meta("web")).backend !== "wasm") throw Error("No CPU reference run");
    const normal = await readImage(await readFile(join(dir, "web-default.png")));
    webDefault = checkDefault(c.tool, results.web.image, normal, (await meta("web-default")).backend, limits);
  } catch (e) { webDefault = { ok: false, error: e.code || e.message }; }
  return { outputs, webDefault };
}

// Also gate a single selected surface, where there are no pairs to score.
export function photosPass(c) {
  if (!c.photos) return true;
  const { outputs, webDefault } = c.photos;
  return c.surfaces.every(s => outputs[s] && (s !== "web" || webDefault?.ok) &&
    (c.tool !== "upscale" || (outputs[s].sizeMatch && outputs[s].pixelMatch)));
}

export function checkPhotoPair(tool, photos, a, b, fields) {
  const web = a === "web" || b === "web";
  if (web) fields.web_default_equal = Number(photos.webDefault?.ok === true);
  if (tool !== "upscale") return;
  const both = [photos.outputs[a], photos.outputs[b]];
  fields.reference_size_equal = Number(both.every(out => out?.sizeMatch));
  fields.reference_pixels_equal = Number(both.every(out => out?.pixelMatch));
  if (web) {
    // Both native sizes are checked against their pins. All four 4× outputs
    // share a pixel grid, so keep the measured pixel difference as well.
    delete fields.size_equal;
    return "shipped-models";
  }
}
