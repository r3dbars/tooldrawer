#!/usr/bin/env node
// Compile src/tools/denoise-simd.wat and store its one function body in
// src/tools/denoise-simd.js. Run it after editing the .wat file, then run
// tests/denoise-simd.test.mjs with the denoiser cached.
//
//   node scripts/denoise-simd.mjs          write the body
//   node scripts/denoise-simd.mjs --check  exit 1 if it is out of date
//
// Uses the pinned wabt package through npx. It is not a project dependency.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { functionBody } from "../src/tools/denoise-simd.js";
import { readArgs } from "./args.mjs";

const { check } = readArgs(null, import.meta, { check: { type: "boolean" } });
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "src/tools/denoise-simd.js");
const dir = mkdtempSync(path.join(tmpdir(), "denoise-simd-"));
try {
  const file = path.join(dir, "out.wasm");
  execFileSync("npx", ["--yes", "--package=wabt@1.0.39", "wat2wasm", path.join(root, "src/tools/denoise-simd.wat"), "-o", file], { stdio: "inherit" });
  const wasm = new Uint8Array(readFileSync(file)), { start, end } = functionBody(wasm, 0);
  const body = Buffer.from(wasm.subarray(start, end)).toString("base64");
  const source = readFileSync(out, "utf8"), next = source.replace(/(const BODY = ")[^"]*(";)/, `$1${body}$2`);
  if (check) {
    if (next !== source) throw new Error("denoise-simd.js is out of date. Run node scripts/denoise-simd.mjs");
  } else writeFileSync(out, next);
  console.log(`${end - start} byte body, ${next === source ? "unchanged" : "written"}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
