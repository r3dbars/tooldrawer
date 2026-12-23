#!/usr/bin/env node
// Keep the video tools' pinned model files in dist/qa-models. QA_MODEL_CACHE=1
// can then replay the actual downloads offline, including speaker tracking.
//
//   node scripts/qa/video-models.mjs                  # download what is missing
//   node scripts/qa/video-models.mjs --from <folder>  # first copy matching files from a folder
//
// Every file is checked against its pinned SHA-256 before it is kept, whatever its source.
// `npm run models -- --cache` runs this too.
import { createHash } from "node:crypto";
import { constants, createReadStream, createWriteStream, realpathSync } from "node:fs";
import { copyFile, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import origins from "../../src/tools/edit-video/origins.json" with { type: "json" };
import clarity from "../../src/tools/edit-video/clarity-origin.json" with { type: "json" };
import reframe from "../../src/tools/reframe-video/origins.json" with { type: "json" };

export const QA_MODELS = fileURLToPath(new URL("../../dist/qa-models", import.meta.url));

// The exact addresses the tool requests. tests/qa-video-models.test.mjs compares them with the
// tool's own list.
const allPins = [origins, clarity, reframe].flatMap(Object.entries).flatMap(([key, { base, repo = "onnx-community/" + key, revision, files }]) =>
  Object.entries(files).map(([name, { bytes, sha256 }]) =>
    ({ name, url: (base ?? `https://huggingface.co/${repo}/resolve/${revision}/`) + name, bytes, sha256 })));
// Both analyzers request the same speech detector.
export const VIDEO_PINS = [...new Map(allPins.map(pin => [pin.url, pin])).values()];

const size = path => stat(path).then(s => s.size, () => -1);

async function matches(path, pin) {
  if (await size(path) !== pin.bytes) return false;
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex") === pin.sha256;
}

async function download(url, path) {
  const response = await fetch(url, { signal: AbortSignal.timeout(1_800_000) });
  if (!response.ok || !response.body) throw Error("HTTP " + response.status);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(path));
}

// Returns how many files were already there, copied and downloaded.
export async function cacheVideoModels({ from = [], dir = QA_MODELS, pins = VIDEO_PINS, fetchTo = download, log = console.log } = {}) {
  await mkdir(dir, { recursive: true });
  // Local copies are found by size and proved by hash, so their names do not matter.
  const local = [];
  for (const folder of from) for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    local.push({ path, bytes: await size(path) });
  }
  const count = { kept: 0, copied: 0, downloaded: 0 };
  for (const pin of pins) {
    const target = join(dir, pin.sha256 + ".bin"), temp = target + "." + process.pid;
    if (await matches(target, pin)) { count.kept++; continue; }
    try {
      let how;
      for (const { path } of local.filter(file => file.bytes === pin.bytes)) {
        await copyFile(path, temp, constants.COPYFILE_FICLONE);
        if (await matches(temp, pin)) { how = "copied"; break; }
      }
      if (!how) {
        await fetchTo(pin.url, temp);
        if (!await matches(temp, pin)) throw Error("the file does not match its pin");
        how = "downloaded";
      }
      await rename(temp, target);
      count[how]++;
      log(how, pin.name, pin.bytes);
    } catch (error) {
      throw Error(`Could not cache ${pin.name}: ${error.message}`, { cause: error });
    } finally {
      await rm(temp, { force: true });
    }
  }
  return count;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), from = [];
  while (args.length) {
    if (args.shift() !== "--from" || !args.length) throw Error("Usage: node scripts/qa/video-models.mjs [--from <folder>]...");
    from.push(args.shift());
  }
  console.log("Edit Video models:", await cacheVideoModels({ from }));
}
