import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const transcribeJs = readFileSync(new URL("../src/tools/transcribe.js", import.meta.url), "utf8");
const transportCss = readFileSync(new URL("../src/ui/atelier/transport.css", import.meta.url), "utf8");

test("recording always places Cancel before Stop so Stop stays in Record's column", () => {
  assert.match(transcribeJs, /recBtn\.before\(cancelBtn\)/);
  assert.doesNotMatch(transcribeJs, /recBtn\.after\(cancelBtn\)/);
  // Chat light mode overrides tape-keys white text on #tx-cancel with --ink.
  assert.match(transportCss, /\.standalone\s+\.recording\s+\.tx\s+\.td-keys\s+#tx-cancel\s*\{\s*color:\s*var\(--ink\);?\s*\}/);
});

test("standalone Speech to Text enables Edit text whenever words exist", () => {
  assert.match(transcribeJs, /edit\.hidden\s*=\s*!words;/);
  assert.doesNotMatch(transcribeJs, /edit\.hidden\s*=\s*simple\s*\|\|\s*!words/);
});

test("decodeTo16kMono passes ArrayBuffer directly without eager slice(0) and re-reads Blob only in catch", () => {
  const fnMatch = transcribeJs.match(/async function decodeTo16kMono\([^)]*\)\s*\{[\s\S]*?\n\}/);
  assert.ok(fnMatch, "decodeTo16kMono definition found");
  const body = fnMatch[0];
  assert.doesNotMatch(body, /\.slice\(\s*0\s*\)/);
  assert.match(body, /catch\s*\([^)]*\)\s*\{[\s\S]*?blob\.arrayBuffer\(\)[\s\S]*?mp4AudioToAdts/);
  assert.match(transcribeJs, /decodeTo16kMono\(buffer,\s*source\)/);
});

test("chat intake copy reflects Moonshine Tiny Q8 download size and avoids premature alert flash", () => {
  // tests/tool-facts.test.mjs holds the constant to the pinned files.
  assert.ok(transcribeJs.includes("About ${DOWNLOAD_SIZE.transcribe} on first use"));
  // File picker helper watches window blur and uses a soft status role instead of a 1s alert flash.
  assert.match(transcribeJs, /addEventListener\("blur",\s*pickerBlur/);
  assert.match(transcribeJs, /pickerHelp\(true\)/);
  assert.match(transcribeJs, /showError\("No file picker\? Open ",\s*soft\s*\?\s*"status"\s*:\s*"alert"\)/);
});

test("chat Speech to Text results omit unrelated Redact and Sort notes cross-links", () => {
  const nextBlock = transcribeJs.match(/const nextTools = document\.createElement\("div"\);[\s\S]*?if \(nextTools\.childElementCount\) resultWrap\.append\(nextTools\);/);
  assert.ok(nextBlock, "nextTools block found");
  assert.doesNotMatch(nextBlock[0], /transcribe\.open_redact|transcribe\.open_cluster/);
});
