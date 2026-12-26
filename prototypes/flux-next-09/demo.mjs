// Offline fixture only. No model, file upload or network fallback.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { encodePng, parsePng } from "../../scripts/fixtures/encoders.mjs";
import { extend } from "./outpaint.mjs";

const directory = process.argv[2];
if (!directory) throw Error("Pass an output directory outside the checkout.");
await mkdir(directory, { recursive: true });

function scene(width, height, left, top) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const x = left + i % width, y = top + Math.floor(i / width);
    const hill = 340 + Math.sin(x / 93) * 58;
    const color = y > hill ? [36, 146 - y / 8, 108] :
      Math.hypot(x - 365, y - 196) < 62 ? [255, 212, 110] : [94 + y / 3, 165 + y / 8, 235];
    data.set([...color, 255], i * 4);
  }
  return { width, height, data };
}

async function save(name, { width, height, data }, type = 6) {
  const file = join(directory, name + ".png");
  await writeFile(file, encodePng(width, height, data, type), { flag: "wx" });
  const png = parsePng(await readFile(file));
  assert.deepEqual([png.width, png.height, png.colorType], [width, height, type]);
  assert.deepEqual(png.pixels, new Uint8Array(data));
}

const source = scene(512, 512, 256, 32);
const plan = extend(source, { width: 1024, height: 576 });
await save("original", source);
await save("reference", { ...plan, data: plan.reference });
await save("mask", { ...plan, data: plan.mask }, 0);
const fixture = scene(plan.width, plan.height, 0, 0);
const expected = fixture.data.slice();
for (let i = 0; i < plan.mask.length; i++)
  if (!plan.mask[i]) fixture.data.fill(0, 4 * i, 4 * i + 4);
const result = plan.composite(fixture);
assert.deepEqual(result.data, expected);
await save("synthetic-composite", result);
console.log(JSON.stringify({ synthetic: true, seams: result.seams }));
