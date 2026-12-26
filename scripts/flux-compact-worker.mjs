// Private preview only. Turn the unmodified image engine into one that loads
// a pinned four-bit or eight-bit package. Storage, resume, repair, locking and rendering
// stay the engine's own code. Only the inventory and the weight reads change.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import * as loader from "./flux-compact-loader.mjs";
import { packedWGSL } from "../prototypes/flux-quant/packed.mjs";
import { packedBody } from "../prototypes/flux-q8-render/trial.mjs";
import { fluxCompact } from "../src/tools/flux-compact.js";
import { modelPart, readPart } from "./flux-delivery.mjs";

const lab = join(homedir(), "tooldrawer-lab/flux/runs/q8-next");
const folders = { q4: join(lab, "q4pack/artifacts"), q8: join(lab, "package/artifacts") };
const source = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

export function compactWorker(pack, raw, pin = pack.pin) {
  if (createHash("sha256").update(raw).digest("hex") !== pin) throw Error("The " + pack.id + " manifest does not match its pin.");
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
  patch("await generate(prompt, files, a, grid, limit, picture);",
    "await generate(prompt, await verifyPackage({ manifest: new Blob([compactRaw]), files }, compactPin, compactShapes, compactOriginal, " + pack.bits + "), a, grid, limit);");
  patch("This can use up to 16 GB.", "This can use up to " + pack.size + ".");
  patch("  const { action, width = data.size, height = data.size } = data;\n", `
  const { action } = data;
  if (action === "generate" && data.reference != null)
    throw Object.assign(Error("Choose Original to edit a picture."), { code: "edit_unavailable" });
  const grid = action === "generate" ? imageGrid(data) : null;
  // Test harnesses can repeat a picture. The panel never sends a seed.
  compactSeed = Number.isInteger(data.seed) && data.seed >= 0 && data.seed <= 0xffffffff ? data.seed : null;
`);
  // The weights fit every size, so keep them when only the size changes. Ask
  // for the largest binding any size needs, or as much as this GPU allows.
  patch("  retain = !data.reference && action === \"generate\" && data.retain === true;\n", `
  ranOut = false;
  retain = action === "generate" && data.retain === true && fits(grid);
`);
  patch("    retain = false;\n    await prepare({", "    retain = false;\n    ranOut = true;\n    await prepare({");
  patch("  if (!retain || resident?.width !== width || resident?.height !== height) release();",
    "  if (!retain || resident?.limit < sizeLimit(grid)) release();");
  patch("await generate(data.prompt, null, null, resident.side);", "await generate(data.prompt, null, null, grid);");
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
`);
  patch("      blob,\n      width,", '      blob,\n      model: "' + pack.id + '",\n      pressure: ranOut,\n      width,');
  return `const compactRaw = ${JSON.stringify(raw.toString())};
const compactPin = ${JSON.stringify(pin)}, compactReader = ${JSON.stringify(packedWGSL(pack.bits))}, compactPacked = new WeakSet();
const compactShapes = ${source("public/flux/shapes.json")};
const compactOriginal = ${source("public/flux/manifest.json")};
let compactSeed = null, ranOut = false;
// Keep every weight on the GPU only while the busiest moment, decoding, stays
// under what the original engine needs for a 1024 picture. Decoding holds 4,608
// bytes a pixel beside the weights. Otherwise load and drop them in stages.
function fits({ width, height }) {
  return ${pack.bytes} + width * height * 4608 <= 9e9;
}
// The largest single GPU buffer a text picture needs at this size.
function sizeLimit({ width, height }) {
  return Math.max(805306368, width * height * 256 * 4);
}
${source("prototypes/flux-quant/packed.mjs").replaceAll("export ", "")}
${packedBody}
${Object.values(loader).join("\n")}
${source("public/flux/kernels.js")}
${code}`;
}

// Check each pin and all file sizes before the site starts. Blocks are
// checked again on every read, and by the browser before it stores them.
export async function openCompact(directories = {}) {
  const engines = new Map(), pins = {}, paths = {};
  for (const pack of Object.values(fluxCompact)) {
    const directory = directories[pack.id] ?? folders[pack.id];
    const raw = await readFile(join(directory, "manifest.json"));
    engines.set(pack.engine, compactWorker(pack, raw));
    let total = 0;
    for (const [name, pin] of Object.entries(JSON.parse(raw).files)) {
      const path = join(directory, name), info = await lstat(path);
      if (!info.isFile() || info.size !== pin.bytes) throw Error("The " + pack.id + " package has an incomplete file: " + name);
      total += pin.bytes;
      pins[pack.id + "/" + name] = pin;
      paths[pack.id + "/" + name] = path;
    }
    if (total !== pack.bytes) throw Error("The " + pack.id + " package size does not match the page.");
  }
  return {
    engines,
    // /flux/q4/files/text.bin?part=0 becomes the name q4/text.bin, block 0.
    part(url) {
      const [, id, rest] = /^\/flux\/(q[48])\/files\/([^/]+)$/.exec(url) ?? [];
      return id ? modelPart("/flux/files/" + id + "/" + rest, pins) : null;
    },
    read: part => readPart(paths[part.name], pins[part.name], part),
  };
}
