// Extend a PNG on this computer. No model or network access.
// node extend.mjs --input photo.png --size 1024x576 --output banner.png
// Optional --x and --y place the top left corner. The default centers the image.
// Optional --candidate full.png uses its margins instead of extending edge colors.
import { statSync, writeFileSync } from "node:fs";
import { readArgs } from "../../scripts/args.mjs";
import { encodePng } from "../../scripts/fixtures/encoders.mjs";
import { decodePngRgba } from "../../.agents/skills/new-tool/scripts/model-proof-formats.mjs";
import { extend } from "./outpaint.mjs";

function readImage(path) {
  const file = statSync(path);
  if (!file.isFile() || file.size > 8 * 1024 ** 2) throw Error("Choose a PNG up to 8 MiB.");
  const { width, height, rgba } = decodePngRgba(path);
  return { width, height, data: rgba };
}

const string = { type: "string" };
const args = readArgs(null, import.meta, {
  input: string, output: string, size: string, candidate: string, x: string, y: string,
});

try {
  if (!args.input || !/\.png$/i.test(args.output ?? "") || !/^\d+x\d+$/.test(args.size) ||
      [args.x, args.y].some(n => n !== undefined && !/^\d+$/.test(n)))
    throw Error("Specify --input, --size WIDTHxHEIGHT and --output FILE.png. Use whole pixel offsets.");
  const [width, height] = args.size.split("x").map(Number);
  const source = readImage(args.input);
  const plan = extend(source, {
    width, height, x: args.x && Number(args.x), y: args.y && Number(args.y),
  });
  const result = args.candidate ? plan.composite(readImage(args.candidate)) : plan.fillEdges();
  writeFileSync(args.output, encodePng(width, height, result.data), { flag: "wx" });
  const saved = readImage(args.output);
  if (saved.width !== width || saved.height !== height || !saved.data.equals(new Uint8Array(result.data.buffer)))
    throw Error("Could not verify the saved PNG.");
  console.log(JSON.stringify({
    output: args.output, method: args.candidate ? "candidate" : "edge", width, height,
    original: { x: plan.x, y: plan.y, width: source.width, height: source.height },
    seams: result.seams,
  }));
} catch (error) {
  console.error(error.code === "EEXIST" ? "Choose a new output file." :
    error.syscall ? "Could not read or write the file. Check the paths and permissions." : error.message);
  process.exitCode = 1;
}
