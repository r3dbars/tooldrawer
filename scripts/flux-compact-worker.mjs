// Private preview only. Turn the unmodified image engine into one that loads
// a pinned four-bit or eight-bit package. Storage, resume, repair, locking and rendering
// use the engine's code with the compact inventory and local block reader.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { expectedEncoder, openEncoder, verifyEncoder } from "./flux-compact-encoder.mjs";
import * as loader from "./flux-compact-loader.mjs";
import { packedWGSL } from "../prototypes/flux-quant/packed.mjs";
import { packedBody } from "../prototypes/flux-q8-render/trial.mjs";
import { fluxCompact } from "../src/tools/flux-compact.js";
import { modelPart, readPart } from "./flux-delivery.mjs";

const lab = join(homedir(), "tooldrawer-lab/flux/runs/q8-next");
const folders = { q4: join(lab, "q4pack/artifacts"), q8: join(lab, "package/artifacts") };
const source = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

const sha256 = raw => createHash("sha256").update(raw).digest("hex");

// Pass the opened encoder package to offer edits. Without it a reference is refused.
export function compactWorker(pack, raw, pin = pack.pin, encoder = null) {
  if (sha256(raw) !== pin) throw Error("The " + pack.id + " manifest does not match its pin.");
  let code = source("public/flux/engine.js");
  // Fail the launch if the engine moved, instead of serving a half-patched one.
  function patch(before, after) {
    if (code.split(before).length !== 2) throw Error("The image engine changed near: " + before.slice(0, 60));
    code = code.replace(before, () => after);
  }
  function section(start, end) {
    const a = code.indexOf(start), b = code.indexOf(end, a);
    if (a < 0 || b < 0) throw Error("The image engine changed near: " + start.slice(0, 60));
    return code.slice(a, b);
  }
  patch('return "klein-" + version;', "return " + JSON.stringify(pack.directory) + ";");
  patch(section("  let manifest;\n", "  if ((direct || revision"), "  const manifest = JSON.parse(compactRaw);\n");
  patch('"/flux/files/"', JSON.stringify("/flux/" + pack.id + "/files/"));
  patch(`      const response = await fetch(url, { cache: "no-store", redirect: "error" });
      if (!response.ok) throw Error();
      return new Uint8Array(await response.arrayBuffer());`, "      return await compactBlock(url);");
  // Repair totals grow as later files are checked. Hold the last progress
  // update until every file has passed readback, even on a one-block repair.
  patch("postMessage({ transfer });", "if (received < transferTotal) postMessage({ transfer });");
  patch("await generate(prompt, files, a, grid, limit, picture);", `
  const model = await verifyPackage({ manifest: new Blob([compactRaw]), files }, compactPin, compactShapes, compactOriginal, ${pack.bits});
  if (picture) {
    const extra = await verifyEncoder({ manifest: new Blob([compactEncoder.raw]), file: encoder.file },
      compactEncoder.pin, compactShapes, compactOriginal);
    model.blobs = { ...model.blobs, "encoder.bin": encoder.file };
    model.expected = new Map([...model.expected, ...extra.expected]);
    model.tensors = { ...model.tensors, ...extra.tensors };
  }
  await generate(prompt, model, a, grid, limit, picture);
`);
  patch("    handle, size: files[name].size, stamp: files[name].lastModified,\n  }));\n", `
    handle, size: files[name].size, stamp: files[name].lastModified,
  })).concat(picture ? { handle: encoder.handle, size: encoder.file.size, stamp: encoder.file.lastModified } : []);
  if (resident && picture) resident.edits = true;
`);
  // Edits need one extra file with its own consent. Check it whenever the model
  // is checked, but fetch it only for an edit, after the model itself is whole.
  patch("  if (action === \"inspect\") {\n    let ready", `
  let encoder;
  async function checkEncoder() {
    encoder = compactEncoder && await readEncoder(dir, compactEncoder.file, digest);
    keepEncoder();
  }
  function keepEncoder() {
    compactEdit = encoder?.edit;
    compactSaved = encoder?.file && { handle: encoder.handle, size: encoder.file.size, stamp: encoder.file.lastModified };
  }
  if (action === "inspect") {
    await checkEncoder();
    let ready`);
  patch("      stored, total, revision: manifest.revision,\n      ready,\n", `
      stored, total, revision: manifest.revision,
      ready, ...(compactEdit && { edit: compactEdit }),
`);
  patch("  if (stored < total) requireDownload();\n", `
  if (stored < total) requireDownload();
  await checkEncoder();
  if (picture && !encoder.file && request.allowEditDownload !== true)
    throw Object.assign(Error("Edit download needed"), { code: "needs_edit_download" });
  // The space check above counts only the model. Refuse before either copy starts.
  if (picture && !encoder.file && quota - usage < total - stored + compactEdit.total - compactEdit.stored)
    throw Error("Free more disk space for this browser, then try again.");
`);
  patch('  postMessage({\n    status: received ? "Download complete.', `
  if (received) postMessage({ transfer: { received, total: transferTotal } });
  if (picture && !encoder.file) {
    status("Copying the picture encoder…");
    encoder = await saveEncoder(dir, compactEncoder.file, digest,
      self.location.origin + "/flux/${pack.id}/encoder/encoder.bin", transfer => postMessage({ transfer }));
    keepEncoder();
  }
  postMessage({
    status: received ? "Download complete.`);
  patch('  if (action === "remove") {\n', `
  if (action === "remove" && request.part === "encoder") {
    try {
      await remove(await root.getDirectoryHandle(directory(pinnedRevision)), "encoder", true);
    } catch (error) {
      if (error.name !== "NotFoundError") throw error;
    }
    return prepare({ ...request, action: "inspect" });
  }
  if (action === "remove") {
`);
  patch('    self.importScripts(self.location.origin + "/flux/edit.js");\n    picture = await self.fluxEdit.prepare(reference);\n',
    "    picture = await readPicture(reference);\n");
  patch("This can use up to 16 GB.", "This can use up to " + pack.size + ".");
  patch("  const { action, width = data.size, height = data.size } = data;\n", `
  const { action } = data;
  // A warm job never reaches prepare(), which checks this for the others.
  if (data.revision !== undefined && data.revision !== compactOriginal.revision)
    throw Error("Invalid model revision. Reload and try again.");
  const reference = action === "generate" && data.reference != null;
  if (reference && !compactEncoder)
    throw Object.assign(Error("Choose Original to edit a picture."), { code: "edit_unavailable" });
  const grid = action === "generate" ? imageGrid(data) : null;
  // Test harnesses can repeat a picture. The panel never sends a seed.
  compactSeed = Number.isInteger(data.seed) && data.seed >= 0 && data.seed <= 0xffffffff ? data.seed : null;
`);
  // The weights fit every size, so keep them when only the size changes. Ask
  // for the largest binding any size needs, or as much as this GPU allows.
  patch("  retain = !data.reference && action === \"generate\" && data.retain === true;\n", `
  ranOut = false;
  retain = action === "generate" && data.retain === true && fits(grid, reference);
`);
  patch("    retain = false;\n    await prepare({ ...data, allowDownload: false });",
    "    retain = false;\n    ranOut = true;\n    await prepare({ ...data, allowDownload: false, allowEditDownload: false });");
  patch("  if (!retain || resident?.width !== width || resident?.height !== height) release();",
    "  if (!retain || resident?.limit < sizeLimit(grid) || reference && !resident?.edits) release();");
  patch("    if (resident) {\n      status(", `
    const picture = resident && reference ? await readPicture(data.reference) : null;
    if (picture && resident.limit < editLimit(grid, picture)) release();
    if (resident) {
      status(`);
  patch("await generate(data.prompt, null, null, resident.side);", "await generate(data.prompt, null, null, grid, null, picture);");
  patch("    resident.width = width;\n    resident.height = height;\n", "");
  patch("      maxStorageBufferBindingSize: limit,\n      maxBufferSize: limit,\n    },\n  });\n  const session = { d, side,", `
      maxStorageBufferBindingSize: granted,
      maxBufferSize: granted,
    },
  });
  const session = { d, limit: granted, loaded: new Set(),`);
  patch("  const d = await a.requestDevice({\n", `
  const granted = Math.max(limit,
    Math.min(a.limits.maxStorageBufferBindingSize, a.limits.maxBufferSize, sizeLimit({ width: 1024, height: 1024 })));
  const d = await a.requestDevice({
`);
  patch('  if (error?.code === "needs_download")', `
  if (error?.code === "edit_unavailable") return { code: error.code, error: error.message };
  if (error?.code === "needs_edit_download")
    return { code: error.code, error: "Editing a picture needs one more file, " + Math.ceil(compactEdit.total / 1e6) + " MB.", edit: compactEdit };
  if (error?.code === "bad_reference")
    return { code: error.code, error: "Couldn’t read that picture. Try another PNG or JPEG." };
  if (error?.code === "needs_download")`);
  patch("crypto.getRandomValues(new Uint32Array(1))[0]", "compactSeed ?? crypto.getRandomValues(new Uint32Array(1))[0]");
  patch(section("  const meta = await (", "  const { model, added_tokens"), "  const meta = compactShapes;\n");
  patch(section("  if (!self.fluxKernels)", "  const { mm, att }"), "");
  patch(section("          const [, , name, off, size]", "          weights.set(n, b);"), `
          const b = await uploadTensor(d, files, n);
          if (resident !== session || session.error) {
            b.destroy();
            throw session.error || Error("Stopped");
          }
          if (files.expected.get(n).bits) compactPacked.add(b);
          session.loaded.add(n);
`);
  patch("    let code =\n", "    if (compactPacked.has(inputs[1]?.w)) body = packedBody(body, compactReader);\n    let code =\n");
  patch("    const blob = await main();\n", `    const blob = await main();
    if (!reused && session.loaded.size !== files.expected.size) throw Error("Incomplete model");
    // Another tab may have removed the editing files since they were checked.
    if (compactSaved && !await stillSaved([compactSaved])) {
      compactSaved = null;
      compactEdit = { ...compactEdit, stored: 0, ready: false };
    }
`);
  patch("      blob,\n      width,", '      blob,\n      model: "' + pack.id + '",\n      pressure: ranOut,\n      ...(compactEdit && { edit: compactEdit }),\n      width,');
  return `const compactRaw = ${JSON.stringify(raw.toString())};
const compactPin = ${JSON.stringify(pin)}, compactReader = ${JSON.stringify(packedWGSL(pack.bits))}, compactPacked = new WeakSet();
const compactShapes = ${source("public/flux/shapes.json")};
const compactOriginal = ${source("public/flux/manifest.json")};
const compactEncoder = ${encoder ? JSON.stringify({ raw: encoder.raw.toString(), pin: sha256(encoder.raw), file: encoder.pin }) : "null"};
let compactSeed = null, compactEdit, compactSaved, ranOut = false;
// Keep every weight on the GPU only while the busiest moment, decoding, stays
// under what the original engine needs for a 1024 picture. Decoding holds 4,608
// bytes a pixel beside the weights. An edit adds its encoder, and reading the
// largest reference holds 3.24 GB. Otherwise load and drop weights in stages.
function fits({ width, height }, reference) {
  const work = width * height * 4608;
  return ${pack.bytes} + (reference ? compactEncoder.file.bytes + Math.max(work, 3.24e9) : work) <= 9e9;
}
// The largest single GPU buffer a text picture needs at this size.
function sizeLimit({ width, height }) {
  return Math.max(805306368, width * height * 256 * 4);
}
// The fused projection covers the text, the picture and the reference.
function editLimit(grid, picture) {
  return Math.max(sizeLimit(grid), (512 + grid.N + picture.width * picture.height / 256) * 9 * 3072 * 4);
}
async function readPicture(blob) {
  try {
    return await self.fluxEdit.prepare(blob);
  } catch {
    throw Object.assign(Error("Bad reference"), { code: "bad_reference" });
  }
}
${source("prototypes/flux-quant/packed.mjs").replaceAll("export ", "")}
${packedBody}
${Object.values(loader).join("\n")}
${expectedEncoder}
${verifyEncoder}
${source("public/flux/kernels.js")}
${encoder ? source("public/flux/edit.js") : ""}
${code}`;
}

// Only a missing package file can qualify for an explicit fallback. Missing
// engine code, failed pins and unreadable files must still stop the launch.
async function packageFile(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// Check each pin and all file sizes before the site starts. Blocks are
// checked again on every read, and by the browser before it stores them.
export async function openCompact(directories = {}) {
  const engines = new Map(), pins = {}, paths = {};
  const missing = new Set();
  // Text pictures never need the encoder, so a missing or bad one only hides edits.
  const encoder = await openEncoder(directories.encoder).catch(error => {
    if (error.code !== "ENOENT") console.warn("Reference edits are off. " + error.message);
    return null;
  });
  for (const pack of Object.values(fluxCompact)) {
    const directory = directories[pack.id] ?? folders[pack.id];
    const manifest = join(directory, "manifest.json"), info = await packageFile(manifest);
    if (!info) {
      missing.add(pack.id);
      continue;
    }
    if (!info.isFile() || info.size > 2 * 1024 ** 2) throw Error("Invalid " + pack.id + " manifest.");
    const raw = await readFile(manifest);
    engines.set(pack.engine, compactWorker(pack, raw, pack.pin, encoder));
    let total = 0;
    for (const [name, pin] of Object.entries(JSON.parse(raw).files)) {
      const path = join(directory, name), file = await packageFile(path);
      if (!file) missing.add(pack.id);
      else if (!file.isFile() || file.size !== pin.bytes) throw Error("The " + pack.id + " package has an incomplete file: " + name);
      total += pin.bytes;
      pins[pack.id + "/" + name] = pin;
      paths[pack.id + "/" + name] = path;
    }
    if (encoder) {
      pins[pack.id + "/encoder.bin"] = encoder.pin;
      paths[pack.id + "/encoder.bin"] = encoder.path;
    }
    if (total !== pack.bytes) throw Error("The " + pack.id + " package size does not match the page.");
  }
  if (missing.size) throw Object.assign(Error("Missing local package files for " + [...missing].join(" and ") + "."), {
    code: "MISSING_COMPACT",
  });
  return {
    engines,
    // /flux/q4/files/text.bin?part=0 becomes the name q4/text.bin, block 0.
    // The encoder has its own route, so a model's own files never include it.
    part(url) {
      const [, id, kind, rest] = /^\/flux\/(q[48])\/(files|encoder)\/([^/]+)$/.exec(url) ?? [];
      return id && (kind === "encoder") === rest.startsWith("encoder.bin?") ? modelPart("/flux/files/" + id + "/" + rest, pins) : null;
    },
    read: part => readPart(paths[part.name], pins[part.name], part),
  };
}
