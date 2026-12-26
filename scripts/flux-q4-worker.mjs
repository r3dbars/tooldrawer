// Private preview only. Turn the unmodified image engine into one that loads
// the pinned four-bit package. Storage, resume, repair, locking and rendering
// stay the engine's own code. Only the inventory and the weight reads change.
// The loader comes from prototypes/flux-q4load (private commit 03679a8bd).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import * as loader from "../prototypes/flux-q4load/loader.mjs";
import { packedWGSL } from "../prototypes/flux-quant/packed.mjs";
import { packedBody } from "../prototypes/flux-q8-render/trial.mjs";
import { fluxQ4 } from "../src/tools/flux-q4.js";
import { modelPart, readPart } from "./flux-delivery.mjs";

export const q4Directory = join(homedir(), "tooldrawer-lab/flux/runs/q8-next/q4pack/artifacts");
const source = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

export function q4Worker(raw, pin = fluxQ4.pin) {
  if (createHash("sha256").update(raw).digest("hex") !== pin) throw Error("The four-bit manifest does not match its pin.");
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
  patch('return "klein-" + version;', "return " + JSON.stringify(fluxQ4.directory) + ";");
  patch(section("  let manifest;\n", "  if ((direct || revision"), "  const manifest = JSON.parse(q4Raw);\n");
  patch('"/flux/files/"', '"/flux/q4/files/"');
  patch("await generate(prompt, files, a, grid, limit, picture);",
    "await generate(prompt, await verifyPackage({ manifest: new Blob([q4Raw]), files }, q4Pin, q4Shapes, q4Original), a, grid, limit);");
  patch("This can use up to 16 GB.", "This can use up to " + fluxQ4.size + ".");
  patch("  const { action, width = data.size, height = data.size } = data;\n", `
  const { action, width = data.size, height = data.size } = data;
  if (action === "generate" && (data.reference || width !== 512 || height !== 512))
    throw Error("Choose a supported image size.");
  // Test harnesses can repeat a picture. The panel never sends a seed.
  q4Seed = Number.isInteger(data.seed) && data.seed >= 0 && data.seed <= 0xffffffff ? data.seed : null;
`);
  patch("crypto.getRandomValues(new Uint32Array(1))[0]", "q4Seed ?? crypto.getRandomValues(new Uint32Array(1))[0]");
  patch(section("  const meta = await (", "  const { model, added_tokens"), "  const meta = q4Shapes;\n");
  patch(section("  if (!self.fluxKernels)", "  const { mm, att }"), "");
  patch(section("          const [, , name, off, size]", "          weights.set(n, b);"), `
          const b = await uploadTensor(d, files, n);
          if (resident !== session || session.error) {
            b.destroy();
            throw session.error || Error("Stopped");
          }
          if (files.expected.get(n).bits) q4Packed.add(b);
          session.loaded = (session.loaded ?? 0) + 1;
`);
  patch("    let code =\n", "    if (q4Packed.has(inputs[1]?.w)) body = packedBody(body, q4Reader);\n    let code =\n");
  patch("    const blob = await main();\n", `    const blob = await main();
    if (!reused && session.loaded !== files.expected.size) throw Error("Incomplete model");
`);
  patch("      blob,\n      width,", '      blob,\n      model: "q4",\n      width,');
  return `const q4Raw = ${JSON.stringify(raw.toString())};
const q4Pin = ${JSON.stringify(pin)}, q4Reader = ${JSON.stringify(packedWGSL(4))}, q4Packed = new WeakSet();
const q4Shapes = ${source("public/flux/shapes.json")};
const q4Original = ${source("public/flux/manifest.json")};
let q4Seed = null;
${source("prototypes/flux-quant/packed.mjs").replaceAll("export ", "")}
${packedBody}
${Object.values(loader).join("\n")}
${source("public/flux/kernels.js")}
${code}`;
}

// Check the pin and all four file sizes before the site starts. Blocks are
// checked again on every read, and by the browser before it stores them.
export async function openQ4(directory = q4Directory) {
  const raw = await readFile(join(directory, "manifest.json"));
  const engine = q4Worker(raw);
  const { files } = JSON.parse(raw);
  let total = 0;
  for (const [name, pin] of Object.entries(files)) {
    const info = await lstat(join(directory, name));
    if (!info.isFile() || info.size !== pin.bytes) throw Error("The four-bit package has an incomplete file: " + name);
    total += pin.bytes;
  }
  if (total !== fluxQ4.bytes) throw Error("The four-bit package size does not match the page.");
  const names = Object.fromEntries(Object.entries(files).map(([name, pin]) => ["q4/" + name, pin]));
  return {
    engine,
    part: url => url.startsWith("/flux/q4/files/") ? modelPart(url.replace("/flux/q4/files/", "/flux/files/q4/"), names) : null,
    read: part => readPart(join(directory, part.name.slice(3)), names[part.name], part),
  };
}
