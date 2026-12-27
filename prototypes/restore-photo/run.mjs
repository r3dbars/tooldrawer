// Private offline runner for small, trusted PNG fixtures. No registered tool.
import { closeSync, openSync, readSync, statSync, writeFileSync } from "node:fs";
import { decodePngRgba } from "../../.agents/skills/new-tool/scripts/model-proof-formats.mjs";
import { isMain } from "../../scripts/args.mjs";
import { encodePng } from "../../scripts/fixtures/encoders.mjs";
import { checkSize, restore } from "./restore.mjs";

export function restoreFile(input, output) {
  if (!input || !output || !/\.png$/i.test(output)) throw Error("Provide an input and a new .png path.");
  const file = statSync(input);
  if (!file.isFile() || file.size > 12e6) throw Error("Choose a PNG up to 12 MB.");
  // Apply the tighter trial limit before the shared decoder inflates IDAT.
  const header = Buffer.alloc(24);
  const fd = openSync(input, "r");
  try {
    if (readSync(fd, header) !== header.length || header.toString("ascii", 12, 16) !== "IHDR")
      throw Error("Choose a valid PNG.");
    checkSize(header.readUInt32BE(16), header.readUInt32BE(20));
  } finally {
    closeSync(fd);
  }
  const { width, height, rgba, changed } = restore(decodePngRgba(input));
  writeFileSync(output, encodePng(width, height, rgba), { flag: "wx" });
  return { output, width, height, changed };
}

if (isMain(import.meta)) {
  console.log(JSON.stringify(restoreFile(...process.argv.slice(2))));
}
