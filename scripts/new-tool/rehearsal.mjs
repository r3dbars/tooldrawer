// Run node scripts/new-tool/rehearsal.mjs after npm ci --prefix packages/tooldrawer.
// Exercise the offline scaffold, inspect unfinished work and verify clean undo.
// Uses synthetic files in a temporary directory. No model, browser or live service.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain, readArgs } from "../args.mjs";
import { formatPreflight, preflightTool } from "./preflight.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const helper = name => join(root, ".agents/skills/new-tool/scripts", name + ".mjs");

function run(cwd, script, args, expected = 0) {
  const result = spawnSync(process.execPath, [helper(script), ...args], {
    cwd, encoding: "utf8", timeout: 120_000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, expected, result.stderr + result.stdout);
  return result;
}

// Compare product files only. The smoke helper also leaves receipts, caches,
// batch inputs and a symlink to installed package dependencies in its sandbox.
const digest = path => createHash("sha256").update(readFileSync(path)).digest("hex");

function snapshot(cwd) {
  const files = new Map();
  function visit(dir) {
    for (const entry of readdirSync(join(cwd, dir), { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) visit(path);
      if (entry.isFile()) files.set(path, digest(join(cwd, path)));
    }
  }
  for (const dir of ["src", "public", "art", "tests", "scripts", "packages", ".github"]) visit(dir);
  for (const path of ["README.md", "AGENTS.md", "package.json", "LICENSE"]) files.set(path, digest(join(cwd, path)));
  return files;
}

async function rehearse(temp) {
  console.log("Running synthetic intake and scaffold checks with a mock adapter.");
  run(root, "smoke", [temp]);
  const dirs = readdirSync(temp, { withFileTypes: true }).filter(entry => entry.isDirectory());
  assert.equal(dirs.length, 1);
  const cwd = join(temp, dirs[0].name);
  const read = name => readFileSync(join(cwd, name), "utf8");
  const id = "label-note";
  const resumed = JSON.parse(read("resumed.json"));
  assert.equal(resumed.firstFailure.file, "99.txt");
  assert.equal(resumed.firstFailure.reason, "empty_input");
  console.log("Passed mock CLI, stdio MCP, overwrite refusal and batch checks.");
  console.log(`Resume reused ${resumed.skipped} completed files. The empty input failed as expected.`);

  // The smoke adapter was deliberately edited to simulate inference and SIGINT.
  // Force only inside this disposable copy, after proving normal undo protects it.
  const undo = ["--remove", id];
  const edited = snapshot(cwd);
  const refusal = run(cwd, "scaffold", undo, 1);
  assert.match(refusal.stderr, /Refusing to delete edited scaffold file.*\s+packages\/tooldrawer\/src\/tools\/label-note\.mjs/);
  assert.deepEqual(snapshot(cwd), edited);
  run(cwd, "scaffold", [...undo, "--force"]);
  const baseline = snapshot(cwd);
  for (const [path, hash] of baseline) {
    assert.equal(hash, digest(join(root, path)), path);
  }

  // Replay the same fixture with origins, this time leaving both adapters untouched.
  const args = ["candidate.json", id, "Label Note", "Label a note and save the category.", "text", "txt", "txt", "--origins", "pins.json"];
  run(cwd, "scaffold", args);
  assert.deepEqual(snapshot(cwd), baseline, "Preview changed product files");
  run(cwd, "scaffold", [...args, "--apply", "--evidence", "checks.json"]);
  const applied = snapshot(cwd);
  const report = await preflightTool(cwd, id);
  console.log(formatPreflight(report));
  assert.equal(report.ready, false);
  const status = Object.fromEntries(report.checks.map(check => [check.id, check.status]));
  assert.equal(status.catalog, "pass");
  for (const gate of ["implementation", "quality", "discovery", "snapshot"]) {
    assert.equal(status[gate], "blocked", gate);
  }
  run(cwd, "scaffold", [...undo, "--dry-run"]);
  assert.deepEqual(snapshot(cwd), applied, "Undo preview changed product files");
  run(cwd, "scaffold", undo);
  assert.deepEqual(snapshot(cwd), baseline, "Undo did not restore the original files");
  console.log("Passed preview, apply, unfinished-tool detection, edit protection and byte-for-byte undo.");
}

if (isMain(import.meta)) {
  readArgs(null, import.meta);
  const temp = mkdtempSync(join(tmpdir(), "td-rehearsal-"));
  try {
    await rehearse(temp);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
