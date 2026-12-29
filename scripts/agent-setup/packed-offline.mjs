// Time a packed CLI install through a verified transparent PNG in three temporary homes.
//   node scripts/agent-setup/packed-offline.mjs --tarball /path/to/package.tgz [--out NEW_DIR]
// Use a trusted checkout pack, installed checkout dependencies and existing caches.
// npm_config_cache (default npm cache) and TOOLDRAWER_CACHE_DIR (default ~/.cache/tooldrawer)
// supply the dependency cache and pinned cutout model. Nothing is downloaded.
// --out keeps the synthetic input and verified outputs. Timings exclude staging.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { constants, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isMain, readArgs, refuse } from "../args.mjs";
import { makeMug, verifyMug } from "./mug.mjs";
import { defaultCache, npmCommand, offlineEnv, runOffline } from "./offline-env.mjs";

const hash = data => createHash("sha256").update(data).digest("hex");
const elapsed = start => Math.round(performance.now() - start);
const blocker = new URL("../../tests/local-package/no-network.mjs", import.meta.url);

async function measure({ tarball, out }) {
  const require = createRequire(new URL("../../packages/tooldrawer/package.json", import.meta.url));
  const sharp = require("sharp");
  const pin = require("../../src/tools/model-files.json")["ormbg-ONNX"].files["onnx/model_quantized.onnx"];
  const cache = defaultCache();
  const models = process.env.TOOLDRAWER_CACHE_DIR || join(homedir(), ".cache/tooldrawer");
  const input = await makeMug(sharp);
  if (out) {
    mkdirSync(out);
    writeFileSync(join(out, "mug.png"), input);
  }
  const pack = readFileSync(tarball);
  console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch,
    packBytes: pack.length, packSha256: hash(pack), modelSha256: pin.sha256 }));
  for (const scenario of ["empty", "npm-only", "prepared"]) {
    const home = mkdtempSync(join(tmpdir(), "td-onboard-"));
    try {
      const stage = performance.now();
      const env = offlineEnv(home, blocker);
      const modelDir = env.TOOLDRAWER_CACHE_DIR;
      writeFileSync(join(home, "package.json"), "{}");
      writeFileSync(join(home, "mug.png"), input);
      if (scenario !== "empty") {
        cpSync(join(cache, "_cacache"), join(env.npm_config_cache, "_cacache"),
          { recursive: true, mode: constants.COPYFILE_FICLONE });
      }
      if (scenario === "prepared") {
        mkdirSync(modelDir);
        const name = pin.sha256 + ".bin";
        copyFileSync(join(models, name), join(modelDir, name));
        assert.equal(hash(readFileSync(join(modelDir, name))), pin.sha256);
      }
      const row = { scenario, qaRun: env.TOOLDRAWER_QA_RUN, stagingMs: elapsed(stage) };
      const start = performance.now();
      const install = runOffline(home, env, [...npmCommand(), "install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", resolve(tarball)]);
      row.installMs = install.ms;
      const shim = join(home, "node_modules/.bin", process.platform === "win32" ? "tooldrawer.cmd" : "tooldrawer");
      if (scenario === "empty") {
        assert.notEqual(install.status, 0);
        assert.match(install.stderr, /ENOTCACHED/);
        assert.ok(!existsSync(shim));
        console.log(JSON.stringify({ ...row, error: "ENOTCACHED", verifiedMs: null }));
        continue;
      }
      assert.equal(install.status, 0, "Offline npm install failed. Check the local npm dependency cache.");
      assert.ok(existsSync(shim), "Missing installed command");
      const cli = process.platform === "win32" ? [process.execPath, join(home, "node_modules/tooldrawer/bin/tooldrawer.mjs")] : [shim];
      const path = join(home, "sticker.png");
      const args = ["cutout", "mug.png", "--offline", "--json", "--full", "-o", path];
      const solid = scenario === "npm-only";
      if (solid) {
        const miss = runOffline(home, env, [...cli, ...args]);
        assert.equal(miss.status, 3);
        const { error } = JSON.parse(miss.stdout);
        assert.equal(error.details.sha256, pin.sha256);
        assert.match(error.hint, /cache prepare cutout.*--solid-background/);
        assert.ok(!existsSync(path));
        row.modelMissMs = miss.ms;
        args.push("--solid-background");
      }
      const job = runOffline(home, env, [...cli, ...args]);
      assert.equal(job.status, 0, "Offline cutout failed");
      row.cutoutMs = job.ms;
      const check = performance.now();
      row.png = await verifyMug(sharp, path, JSON.parse(job.stdout), solid);
      row.verifyMs = elapsed(check);
      row.verifiedMs = elapsed(start);
      if (out) copyFileSync(path, join(out, scenario + ".png"));
      console.log(JSON.stringify(row));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
}

if (isMain(import.meta)) {
  const options = readArgs(null, import.meta, { tarball: { type: "string" }, out: { type: "string" } });
  if (!options.tarball) refuse("Provide --tarball.", import.meta);
  await measure(options);
}
