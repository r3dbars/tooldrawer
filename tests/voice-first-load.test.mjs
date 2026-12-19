import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const voiceSource = readFileSync(new URL("src/tools/voice.js", root), "utf8");
const generated = new URL("src/worker/html.generated.js", root);

// The device-voice fallback opens only in a frame that cannot compile the model.
// The /voice page must not download it before the first click.
test("voice loads the device-voice fallback on demand, warmed only in restricted frames", () => {
  assert.doesNotMatch(voiceSource, /^import[^;]*from "\.\/device-speech\.js"/m, "no static import of device-speech.js");
  assert.match(voiceSource, /import\("\.\/device-speech\.js"\)/, "device-speech.js loads through import()");
  assert.match(voiceSource, /if \(restricted\) loadDeviceSpeech\(\)/, "a restricted frame starts the load at mount");
  assert.doesNotMatch(voiceSource, /[^?]device\.reset\(\);\n\s+return;/, "onActivate tolerates a fallback still loading");
});

test("the built /voice preloads leave out the device-voice fallback", { skip: !existsSync(generated) && "no build: run npm run build:ui" }, async () => {
  const { SITE_TOOL_CHUNKS, CHUNK_PATHS } = await import(generated.href);
  const read = path => readFileSync(new URL("public" + path, root), "utf8");
  const preloaded = [...SITE_TOOL_CHUNKS.shared, ...SITE_TOOL_CHUNKS.voice];
  assert.ok(SITE_TOOL_CHUNKS.voice.length, "voice lists its chunks");
  // A fixed error message from device-speech.js marks its code.
  const marker = "Speech synthesis failed";
  for (const path of preloaded) assert.ok(!read(path).includes(marker), `${path} carries the device-voice fallback`);
  assert.ok(CHUNK_PATHS.some(path => path.startsWith("/chunk-") && read(path).includes(marker)), "the fallback still ships as its own chunk");
});
