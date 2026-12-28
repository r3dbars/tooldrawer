import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeMug, verifyMug } from "../scripts/agent-setup/mug.mjs";
import { npmCommand, offlineEnv, runOffline } from "../scripts/agent-setup/offline-env.mjs";

const blocker = new URL("./local-package/no-network.mjs", import.meta.url);

test("offline setup finds npm beside Node in both layouts without a command shell", t => {
  const root = mkdtempSync(join(tmpdir(), "td npm & node "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [node, modules] of [["node.exe", "node_modules"], ["bin/node", "lib/node_modules"]]) {
    const dir = join(root, modules, "npm/bin");
    mkdirSync(dir, { recursive: true });
    const cli = join(dir, "npm-cli.js");
    writeFileSync(cli, "");
    assert.deepEqual(npmCommand(join(root, node)), [join(root, node), cli]);
  }
});

test("offline setup uses a disposable home, catches swallowed requests and marks each run", t => {
  const home = mkdtempSync(join(tmpdir(), "td home "));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = offlineEnv(home, blocker);
  for (const key of ["HOME", "USERPROFILE", "LOCALAPPDATA", "TEMP"]) assert.equal(env[key], home);
  assert.equal(env.PATH.split(delimiter)[0], dirname(process.execPath));
  assert.equal(env.npm_config_cache, join(home, "npm-cache"));
  assert.equal(env.npm_config_offline, "true");
  assert.equal(env.QA_MODEL_DIR, env.TOOLDRAWER_CACHE_DIR);
  assert.equal(env.TOOLDRAWER_DIAGNOSTICS, "audit");
  assert.match(env.TOOLDRAWER_QA_RUN, /^[a-f0-9]{10}$/);
  assert.notEqual(env.TOOLDRAWER_QA_RUN, offlineEnv(home, blocker).TOOLDRAWER_QA_RUN);
  assert.throws(() => runOffline(home, env, [process.execPath, "-e", 'fetch("data:,probe").catch(() => {})']), /network request/);
});

test("the offline cutout proof checks the actual PNG, including the enclosed white handle", async t => {
  const home = mkdtempSync(join(tmpdir(), "td mug "));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const sharp = createRequire(new URL("../packages/tooldrawer/package.json", import.meta.url))("sharp");
  const path = join(home, "sticker.png");
  writeFileSync(join(home, "mug.png"), await makeMug(sharp));
  const bin = fileURLToPath(new URL("../packages/tooldrawer/bin/tooldrawer.mjs", import.meta.url));
  const result = runOffline(home, offlineEnv(home, blocker), [
    process.execPath, bin, "cutout", "mug.png", "--offline", "--json", "--full", "--solid-background", "-o", path,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  const png = await verifyMug(sharp, path, receipt, true);
  assert.equal(png.sha256, receipt.sha256);
  await assert.rejects(verifyMug(sharp, path, { ...receipt, bytes: 0 }, true));
  const pixels = await sharp(path).raw().toBuffer();
  pixels[(134 * 256 + 200) * 4 + 3] = 0;
  const changed = await sharp(pixels, { raw: { width: 256, height: 256, channels: 4 } }).png().toBuffer();
  writeFileSync(path, changed);
  await assert.rejects(verifyMug(sharp, path, {
    ...receipt, bytes: changed.length, sha256: createHash("sha256").update(changed).digest("hex"),
  }, true), /handle/);
});
