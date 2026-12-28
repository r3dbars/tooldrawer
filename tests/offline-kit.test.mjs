import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildKit, cacheFile, platformPackages } from "../scripts/agent-setup/offline-kit.mjs";
import { npmCommand, offlineEnv, runOffline } from "../scripts/agent-setup/offline-env.mjs";
import { archiveName, checkKit, hostTarget, installPackages, kitFiles } from "../scripts/install-offline.mjs";

const lock = JSON.parse(readFileSync(new URL("../packages/tooldrawer/package-lock.json", import.meta.url))).packages;
const prefix = "node_modules/tooldrawer";
const blocker = new URL("./local-package/no-network.mjs", import.meta.url);
const hash = data => createHash("sha256").update(data).digest("hex");

test("each offline plan pins the matching native archives and keeps the bundled dependencies in place", async () => {
  const platforms = {
    "darwin-arm64": ["darwin-arm64", "darwin-arm64"],
    "linux-arm64-glibc": ["linux-arm64", "linux-arm64-gnu"],
    "linux-x64-glibc": ["linux-x64", "linux-x64-gnu"],
    "win32-x64": ["win32-x64", "win32-x64-msvc"],
    "win32-arm64": ["win32-arm64", "win32-arm64-msvc"],
  };
  for (const [target, [sharp, canvas]] of Object.entries(platforms)) {
    const packages = platformPackages(lock, target);
    const plan = await buildKit({ target, plan: true });
    const names = plan.dependencies.map(row => row.name);
    const expected = ["@img/sharp-" + sharp, "@napi-rs/canvas-" + canvas];
    if (!target.startsWith("win32-")) expected.push("@img/sharp-libvips-" + sharp);
    assert.deepEqual(names.filter(name => lock["node_modules/" + name].optional).sort(), expected.sort());
    assert.ok(names.includes("onnxruntime-node"));
    for (const { name, version, integrity } of plan.dependencies) {
      const row = lock["node_modules/" + name];
      assert.equal(version, row.version);
      assert.equal(integrity, row.integrity);
      assert.match(archiveName(integrity), /^[a-f0-9]{128}\.tgz$/);
    }
    for (const name of ["@modelcontextprotocol/sdk", "zod", "es-errors"]) {
      const row = packages[prefix + "/node_modules/" + name];
      assert.equal(row.inBundle, true);
      assert.ok(!row.integrity && !names.includes(name));
    }
    for (const [key, row] of Object.entries(packages)) {
      assert.ok(!row.resolved);
      // Resolution can use a package nested here or at any parent.
      for (const name of Object.keys({ ...row.dependencies, ...row.optionalDependencies })) {
        const parents = key.split("/node_modules/");
        while (parents.length && !packages[parents.join("/node_modules/") + "/node_modules/" + name]) parents.pop();
        assert.ok(parents.length, `${target}: ${key} cannot load ${name}`);
      }
    }
    assert.deepEqual(Object.keys(packages[prefix + "/node_modules/sharp"].optionalDependencies).sort(),
      expected.filter(name => name.startsWith("@img/")));
  }
});

test("unsupported targets, missing native pins and incomplete archive hashes fail before a build", () => {
  for (const target of ["darwin-x64", "linux-x64-musl", "linux-x64", "win32-ia32"]) {
    assert.throws(() => platformPackages(lock, target), /Unsupported target/);
  }
  const partial = { ...lock };
  delete partial["node_modules/@img/sharp-win32-x64"];
  assert.throws(() => platformPackages(partial, "win32-x64"), /Missing native dependency.*sharp-win32-x64/);
  assert.throws(() => cacheFile("cache", "sha512-incomplete"), /SHA-512/);
});

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), "td kit "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("both commands reject existing destinations before trying to read archives", t => {
  const home = folder(t);
  for (const [script, args] of [["agent-setup/offline-kit.mjs", ["--tarball", "missing.tgz"]], ["install-offline.mjs", []]]) {
    const file = fileURLToPath(new URL("../scripts/" + script, import.meta.url));
    const result = runOffline(home, offlineEnv(home, blocker), [process.execPath, file, ...args, "--out", home]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /already exists.*new folder/);
  }
});

// Make a small transfer with real installer files and one pinned archive.
function transfer(dir, data) {
  const files = {};
  mkdirSync(join(dir, "agent-setup"));
  for (const file of kitFiles) {
    const bytes = readFileSync(file === "no-network.mjs" ? blocker : new URL("../scripts/" + file, import.meta.url));
    writeFileSync(join(dir, file), bytes);
    files[file] = hash(bytes);
  }
  const integrity = "sha512-" + createHash("sha512").update(data).digest("base64");
  const packages = { [prefix]: { name: "tooldrawer", version: "1.0.0", integrity } };
  const manifest = JSON.stringify({ format: 1, target: hostTarget(), files, packages });
  writeFileSync(join(dir, "manifest.json"), manifest);
  writeFileSync(join(dir, "manifest.sha256"), hash(manifest));
  mkdirSync(join(dir, "archives"));
  const archive = join(dir, "archives", archiveName(integrity));
  writeFileSync(archive, data);
  return archive;
}

test("a damaged transfer, missing network guard or wrong target cannot pass verification", async t => {
  const dir = folder(t);
  const file = transfer(dir, Buffer.from("fixture"));
  assert.equal((await checkKit(dir)).summary.archives, 1);
  await assert.rejects(checkKit(dir, "another-target"), /Prepare one for another-target/);
  writeFileSync(file, "changed");
  await assert.rejects(checkKit(dir), /Damaged archive/);
  rmSync(file);
  await assert.rejects(checkKit(dir), /Missing archive/);
  rmSync(join(dir, "no-network.mjs"));
  await assert.rejects(checkKit(dir), /no-network.mjs/);
  writeFileSync(join(dir, "manifest.json"), "{}");
  await assert.rejects(checkKit(dir), /Damaged kit manifest/);
});

test("npm installs a moved archive from a path with spaces, offline and without lifecycle scripts", async t => {
  const root = folder(t);
  const dir = join(root, "kit"), moved = join(root, "portable kit É #25% & tools");
  const home = join(root, "empty home"), out = join(root, "new project #25% & tools");
  mkdirSync(dir);
  mkdirSync(home);
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "tooldrawer", version: "1.0.0", scripts: { postinstall: 'node -e "process.exit(1)"' },
  }));
  const packHome = mkdtempSync(join(root, "pack-"));
  const packed = runOffline(dir, offlineEnv(packHome, blocker), [...npmCommand(), "pack", "--offline", "--ignore-scripts", "--silent"]);
  assert.equal(packed.status, 0, packed.stderr);
  const tarball = join(dir, packed.stdout.trim());
  const rejected = join(root, "incomplete");
  await assert.rejects(buildKit({ target: "darwin-arm64", tarball, out: rejected, cache: home }), /missing from the tarball/);
  assert.ok(!existsSync(rejected));
  transfer(dir, readFileSync(tarball));
  renameSync(dir, moved);
  const { packages } = await checkKit(moved);
  const env = offlineEnv(home, blocker);
  assert.ok(!existsSync(env.npm_config_cache));
  installPackages(moved, out, env, packages);
  const installed = join(out, "package.json");
  assert.equal(JSON.parse(readFileSync(installed)).name, "tooldrawer");
  assert.throws(() => installPackages(moved, out, env, packages), { code: "EEXIST" });
  assert.ok(existsSync(installed));
  packages[prefix].version = "1.0.1";
  const retry = join(root, "retry");
  assert.throws(() => installPackages(moved, retry, env, packages), /Wrong version/);
  assert.ok(!existsSync(retry));
});
