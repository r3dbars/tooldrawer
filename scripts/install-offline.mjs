// Install a trusted ToolDrawer kit in a new folder. Requires Node and npm.
//   node kit/install-offline.mjs --check
//   node kit/install-offline.mjs --out NEW_DIR
// --check verifies the target and every archive without writing. An install
// also runs the installed CLI and checks the pixels of NEW_DIR/sticker.png.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { constants, copyFileSync, cpSync, createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync,
  readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMain, readArgs, refuse } from "./args.mjs";
import { npmCommand, offlineEnv, runOffline } from "./agent-setup/offline-env.mjs";
import { makeMug, verifyMug } from "./agent-setup/mug.mjs";

export function hostTarget() {
  const target = process.platform + "-" + process.arch;
  if (process.platform !== "linux") return target;
  return target + (process.report.getReport().header.glibcVersionRuntime ? "-glibc" : "-unknown-libc");
}

export const kitFiles = ["install-offline.mjs", "args.mjs", "agent-setup/mug.mjs", "agent-setup/offline-env.mjs", "no-network.mjs"];

export function archiveName(integrity) {
  if (!/^sha512-[a-zA-Z0-9+/]{86}==$/.test(integrity)) throw Error("Expected a pinned SHA-512 archive.");
  return Buffer.from(integrity.slice(7), "base64").toString("hex") + ".tgz";
}

async function verifyArchive(file, pin, label) {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw Error("Missing archive for " + label);
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if ("sha512-" + hash.digest("base64") !== pin) throw Error("Damaged archive for " + label);
}

export async function checkKit(dir, target = hostTarget()) {
  const source = readFileSync(join(dir, "manifest.json"));
  const sha256 = createHash("sha256").update(source).digest("hex");
  if (readFileSync(join(dir, "manifest.sha256"), "utf8").trim() !== sha256) throw Error("Damaged kit manifest.");
  const manifest = JSON.parse(source);
  if (manifest.format !== 1) throw Error("Unsupported kit format.");
  if (manifest.target !== target) throw Error(`This kit is for ${manifest.target}. Prepare one for ${target}.`);
  for (const file of kitFiles) {
    const path = join(dir, file);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile() ||
        createHash("sha256").update(readFileSync(path)).digest("hex") !== manifest.files?.[file]) {
      throw Error("Missing or damaged installer file: " + file);
    }
  }
  const { packages } = manifest;
  const pkg = packages["node_modules/tooldrawer"];
  if (pkg?.name !== "tooldrawer" || !pkg.integrity || !pkg.version || pkg.inBundle) throw Error("Missing ToolDrawer archive pin.");
  let archives = 0;
  for (const [key, row] of Object.entries(packages)) {
    if (!/^node_modules\/tooldrawer(?:\/node_modules\/(?:@[\w.-]+\/)?[\w.-]+)*$/.test(key) ||
        key.split("/").some(part => part === "." || part === "..") || row.resolved || row.link) throw Error("Invalid kit package path.");
    if (row.inBundle) continue;
    await verifyArchive(join(dir, "archives", archiveName(row.integrity)), row.integrity, key);
    archives++;
  }
  return { packages, summary: { target, version: pkg.version, sha256, archives } };
}

function run(cwd, env, args) {
  const result = runOffline(cwd, env, args);
  if (result.status !== 0) throw Error((result.stderr || result.stdout).trim() || "Offline command failed.");
  return result.stdout;
}

export function installPackages(dir, out, env, packages) {
  // npm ci removes node_modules. Never let it operate on an existing project.
  mkdirSync(out, { mode: 0o700 });
  try {
    const stage = realpathSync(mkdtempSync(join(env.HOME, "project-")));
    mkdirSync(join(stage, "archives"));
    // npm versions disagree on escaping spaces, # and % in file: URLs.
    // Give them only predictable relative paths, even on a different drive.
    const rows = structuredClone(packages);
    for (const row of Object.values(rows)) {
      if (row.inBundle) continue;
      const path = "archives/" + archiveName(row.integrity);
      copyFileSync(join(dir, path), join(stage, path), constants.COPYFILE_FICLONE);
      row.resolved = "file:" + path;
    }
    const project = { name: "tooldrawer-offline", private: true, dependencies: { tooldrawer: rows["node_modules/tooldrawer"].resolved } };
    const lock = { name: project.name, lockfileVersion: 3, requires: true, packages: { "": project, ...rows } };
    writeFileSync(join(stage, "package.json"), JSON.stringify(project));
    writeFileSync(join(stage, "package-lock.json"), JSON.stringify(lock));
    run(stage, env, [...npmCommand(), "ci", "--prefix", stage, "--offline", "--engine-strict", "--ignore-scripts",
      "--include=optional", "--no-audit", "--no-fund"]);
    for (const [key, row] of Object.entries(packages)) {
      const installed = JSON.parse(readFileSync(join(stage, key, "package.json")));
      assert.equal(installed.name, key.split("node_modules/").at(-1), "Wrong package at " + key);
      assert.equal(installed.version, row.version, "Wrong version of " + key);
    }
    // All dependencies are nested. Keep just the installed package and its
    // binaries, without a second copy of the archives or links to the kit.
    const pkg = join(stage, "node_modules/tooldrawer");
    for (const name of readdirSync(pkg)) {
      const from = join(pkg, name), to = join(out, name);
      try {
        renameSync(from, to);
      } catch (error) {
        if (error.code !== "EXDEV") throw error;
        cpSync(from, to, { recursive: true, verbatimSymlinks: true });
      }
    }
    rmSync(stage, { recursive: true, force: true });
  } catch (error) {
    rmSync(out, { recursive: true, force: true });
    throw error;
  }
}

async function install(dir, out, packages) {
  const home = mkdtempSync(join(tmpdir(), "td-offline-"));
  try {
    const env = offlineEnv(home, pathToFileURL(join(dir, "no-network.mjs")));
    const start = performance.now();
    installPackages(dir, out, env, packages);
    const installMs = Math.round(performance.now() - start);
    const cli = join(out, "bin/tooldrawer.mjs");
    const sharp = createRequire(cli)("sharp");
    const path = join(out, "sticker.png");
    writeFileSync(join(out, "mug.png"), await makeMug(sharp));
    const cutout = performance.now();
    const receipt = JSON.parse(run(out, env, [process.execPath, cli, "cutout", "mug.png", "--solid-background",
      "--offline", "--json", "--full", "-o", path]));
    const cutoutMs = Math.round(performance.now() - cutout);
    const png = await verifyMug(sharp, path, receipt, true);
    return { qaRun: env.TOOLDRAWER_QA_RUN, installMs, cutoutMs, cli, path, png };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

if (isMain(import.meta)) {
  const { out, check } = readArgs(null, import.meta, { out: { type: "string" }, check: { type: "boolean" } });
  if (!!out === !!check) refuse("Choose --check or --out NEW_DIR.", import.meta);
  if (out && existsSync(out)) refuse("The destination already exists. Choose a new folder.", import.meta);
  const start = performance.now();
  const dir = dirname(fileURLToPath(import.meta.url));
  try {
    const { packages, summary } = await checkKit(dir);
    const result = out ? await install(dir, resolve(out), packages) : {};
    console.log(JSON.stringify({ ok: true, ...summary, ...result, totalMs: Math.round(performance.now() - start) }));
  } catch (error) {
    console.error("Offline setup failed.", error.message);
    process.exitCode = 1;
  }
}
