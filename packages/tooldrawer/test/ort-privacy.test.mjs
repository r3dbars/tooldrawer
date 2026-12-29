import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src/", import.meta.url));

test("only the guarded module loads native ONNX Runtime, including lazy imports", async () => {
  const loaders = [];
  for (const root of ["src", "bin", "test"]) {
    const dir = join(src, "..", root);
    for (const file of await readdir(dir, { recursive: true })) {
      if (!file.endsWith(".mjs")) continue;
      const code = await readFile(join(dir, file), "utf8");
      if (/(?:from|import|require|\))\s*\(?\s*["']onnxruntime-node["']/.test(code)) loaders.push(join(root, file));
    }
  }
  assert.deepEqual(loaders, [join("src", "core", "ort.mjs")]);
});

test("native startup sees reporting disabled before evaluation and keeps ToolDrawer settings", async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-ort-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // Run the real loader against a fake package, isolated from installed native modules.
  const fake = join(dir, "node_modules", "onnxruntime-node");
  await mkdir(fake, { recursive: true });
  await writeFile(join(fake, "index.js"), 'exports.atLoad = process.env.ORT_DISABLE_TELEMETRY;');
  for (const name of ["ort.mjs", "ort-env.mjs"]) {
    await writeFile(join(dir, name), await readFile(join(src, "core", name)));
  }
  const probe = `
    import ort, { atLoad } from "./ort.mjs";
    const { TOOLDRAWER_DIAGNOSTICS, TOOLDRAWER_QA_RUN, DO_NOT_TRACK } = process.env;
    console.log(JSON.stringify([ort.atLoad, atLoad, TOOLDRAWER_DIAGNOSTICS, TOOLDRAWER_QA_RUN, DO_NOT_TRACK]));
  `;
  for (const initial of [undefined, "0", "1"]) {
    const env = { TOOLDRAWER_DIAGNOSTICS: "audit", TOOLDRAWER_QA_RUN: "test123456", DO_NOT_TRACK: "1" };
    if (initial !== undefined) env.ORT_DISABLE_TELEMETRY = initial;
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", probe], { cwd: dir, env });
    assert.deepEqual(JSON.parse(output), ["1", "1", "audit", "test123456", "1"]);
  }
  // Even an explicit worker env can disagree with what the native binding sees.
  const workerProbe = `
    import { Worker } from "node:worker_threads";
    const worker = new Worker("./ort.mjs", { execArgv: [], env: { ORT_DISABLE_TELEMETRY: "1" } });
    worker.on("error", error => {
      if (!error.message.includes("ORT_DISABLE_TELEMETRY")) throw error;
      console.log("blocked");
    });
    worker.on("exit", code => { if (!code) console.log("loaded"); });
  `;
  for (const [initial, expected] of [["0", "blocked"], ["1", "loaded"]]) {
    const env = { ORT_DISABLE_TELEMETRY: initial };
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", workerProbe], { cwd: dir, env });
    assert.equal(output.toString().trim(), expected);
  }
});
