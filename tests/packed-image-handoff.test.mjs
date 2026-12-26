import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { readJson } from "./helpers.mjs";
import { readTarGz } from "./local-package/checks.mjs";

// Exercise discovery from npm's file selection without building video or
// installing dependencies. The release verifier checks the complete bundle.
test("packed image discovery never sends an agent to a developer's machine", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "td-pack-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filename = execFileSync("npm", [
    "pack", "--offline", "--ignore-scripts", "--silent", "--pack-destination", dir,
  ], { cwd: new URL("../packages/tooldrawer/", import.meta.url), encoding: "utf8" }).trim();
  const entries = readTarGz(readFileSync(join(dir, filename)));
  for (const { path, data, type } of entries) {
    if (type !== "file" || !/^package\/(?:package\.json$|bin\/|src\/(?!video-runtime\/))/.test(path)) continue;
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
  }

  const pkg = JSON.parse(readFileSync(join(dir, "package/package.json"), "utf8"));
  const server = readJson("server.json");
  const npm = server.packages.find((item) => item.registryType === "npm");
  assert.equal(pkg.name, npm.identifier);
  assert.equal(pkg.mcpName, server.name);
  assert.equal(pkg.version, npm.version);
  assert.equal(pkg.version, server.version);

  const preload = new URL("./local-package/no-network.mjs", import.meta.url).href;
  for (const [beta, flags] of [["0", ["--json"]], ["1", []], ["1", ["--json"]]]) {
    const result = spawnSync(process.execPath, [
      "--import", preload, join(dir, "package", pkg.bin.tooldrawer), "generate-image", ...flags,
    ], {
      cwd: dir, encoding: "utf8", timeout: 5000,
      env: { ...process.env, TOOLDRAWER_FLUX_BETA: beta, TOOLDRAWER_DIAGNOSTICS: "audit",
        TOOLDRAWER_QA_RUN: randomUUID(), TD_VERIFY_NET_MODE: "block" },
    });
    assert.ifError(result.error);
    assert.ok([0, 2].includes(result.status), result.stderr);
    if (flags.length) assert.equal(JSON.parse(result.stdout).ok, result.status === 0);
    assert.doesNotMatch(result.stdout + result.stderr, /https?:\/\/(?:localhost|127\.[\d.]+|\[::1\]|0\.0\.0\.0)/i);
  }
});
