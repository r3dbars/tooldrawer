// Put every product photo in a folder on one saved backdrop, entirely offline.
// node run.mjs photos-folder backdrop.png results-folder
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { guardArgs, isMain, refuse } from "../../scripts/args.mjs";
import { IMAGES } from "../../packages/tooldrawer/src/core/composition.mjs";
import { atomicWriteFile, hashFile } from "../../packages/tooldrawer/src/core/io.mjs";
import { replaceBackground } from "../flux-product-photo/replace.mjs";
import { seeThrough } from "./see-through.mjs";

const require = createRequire(new URL("../../packages/tooldrawer/package.json", import.meta.url));

// Load the package's remover only when a photo needs it.
async function removeBackground(options) {
  const { cutout } = await import("../../packages/tooldrawer/src/tools/cutout.mjs");
  return cutout({ ...options, offline: true });
}

async function inspect(path) {
  const { data, info } = await require("sharp")(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return seeThrough(data, info.width, info.height);
}

const digest = async (path, signal) => (await hashFile(path, signal)).sha256;
const savedHash = path => digest(path).catch(error => {
  if (error.code === "ENOENT") return null;
  throw error;
});

export async function productSet({ photos, backdrop, output, signal, onItem }, remove = removeBackground) {
  const scene = resolve(backdrop), out = resolve(output), folder = resolve(photos);
  const sceneHash = await digest(scene, signal);
  const names = (await readdir(folder, { withFileTypes: true }))
    .filter(entry => entry.isFile() && !entry.name.startsWith(".") && IMAGES.includes(extname(entry.name).toLowerCase()) &&
      join(folder, entry.name) !== scene)
    .map(entry => entry.name).sort();
  if (!names.length) throw Error("No photos in that folder.");
  for (const part of ["cutouts", "pictures"]) await mkdir(join(out, part), { recursive: true });

  const ledger = join(out, "receipt.json");
  let items = {};
  try {
    items = JSON.parse(await readFile(ledger, "utf8")).items;
  } catch (error) {
    if (error.code !== "ENOENT") throw Error("Could not read receipt.json. Choose a new results folder.");
  }
  const record = async (name, item) => {
    items[name] = item;
    await atomicWriteFile(ledger, JSON.stringify({ items }, null, 2) + "\n");
  };

  let reused = 0;
  for (const name of names) {
    signal?.throwIfAborted();
    const input = join(folder, name);
    // The whole input name keeps mug.jpg and mug.png apart.
    const subject = join(out, "cutouts", `${name}.png`), picture = join(out, "pictures", `${name}.png`);
    const before = Object.hasOwn(items, name) ? items[name] : undefined;
    const source = await digest(input, signal);
    if (["ready", "check"].includes(before?.status) && before.source === source && before.backdrop === sceneHash &&
        await savedHash(picture) === before.sha256) {
      reused++;
      continue;
    }
    // Only clear files this receipt says we made. Someone's own edit stays.
    let blocked = false;
    for (const [path, made] of [[subject, before?.cutoutSha256], [picture, before?.sha256]]) {
      const found = await savedHash(path);
      if (!found) continue;
      if (before?.status === "started" || found === made) await rm(path);
      else blocked = true;
    }
    if (blocked) {
      await record(name, { ...before, status: "failed", error: "A different file is already saved under this name." });
      onItem?.(name, items[name]);
      continue;
    }
    await record(name, { status: "started", source, backdrop: sceneHash });
    try {
      await remove({ inputPath: input, outputPath: subject, signal });
      const inside = await inspect(subject);
      const placed = await replaceBackground({ cutout: subject, background: scene, output: picture, signal });
      await record(name, {
        status: inside.check ? "check" : "ready", source, backdrop: sceneHash,
        picture, width: placed.width, height: placed.height, sha256: placed.sha256,
        cutout: subject, cutoutSha256: await digest(subject), seeThrough: inside.ratio, upscaleEligible: placed.upscaleEligible,
      });
    } catch (error) {
      // An interrupted item stays "started" so the next run redoes it.
      if (signal?.aborted) throw error;
      await rm(subject, { force: true });
      await record(name, { status: "failed", source, backdrop: sceneHash, error: error.message });
    }
    onItem?.(name, items[name]);
  }
  const count = status => names.filter(name => items[name].status === status).length;
  return { receipt: ledger, photos: names.length, ready: count("ready"), check: count("check"), failed: count("failed"), reused };
}

if (isMain(import.meta)) {
  guardArgs(null, import.meta);
  const args = process.argv.slice(2);
  if (args.length !== 3 || args.some(arg => !arg.trim() || arg.startsWith("-")))
    refuse("Pass a folder of photos, a backdrop and a results folder.", import.meta);
  const [photos, backdrop, output] = args;
  try {
    const result = await productSet({
      photos, backdrop, output, onItem: (name, item) => console.error(`${item.status}  ${name}`),
    });
    console.log(JSON.stringify(result));
    if (result.failed) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
