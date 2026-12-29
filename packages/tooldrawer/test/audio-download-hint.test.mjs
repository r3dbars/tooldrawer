import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fetchAsset } from "../src/core/assets.mjs";

test("only promise to resume an interrupted audio download when bytes survived", async t => {
  const previous = process.env.TOOLDRAWER_CACHE_DIR;
  const cache = await mkdtemp(join(tmpdir(), "audio-hint-"));
  process.env.TOOLDRAWER_CACHE_DIR = cache;
  t.after(async () => {
    if (previous === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
    else process.env.TOOLDRAWER_CACHE_DIR = previous;
    await rm(cache, { recursive: true, force: true });
  });
  let sendBytes = false;
  t.mock.method(globalThis, "fetch", async (_url, { headers }) => {
    if (!sendBytes) throw new TypeError("disconnected");
    let sent = false;
    return new Response(new ReadableStream({
      pull(controller) {
        if (sent) return controller.error(new TypeError("disconnected"));
        sent = true;
        controller.enqueue(new Uint8Array(4096));
      },
    }), { status: headers?.Range ? 206 : 200, headers: { "content-encoding": "gzip" } });
  });
  async function check(model, file, resume) {
    await assert.rejects(fetchAsset(model, file, { allowFallbackCache: false }), err => {
      assert.equal(err.code, "network_error");
      assert.match(err.hint, /run the same command again/);
      assert.equal(err.hint.includes("carries on where it stopped"), resume, file);
      return true;
    });
  }
  const moonshine = ["moonshine-tiny-ONNX", "onnx/encoder_model_quantized.onnx"];
  await check(...moonshine, false);
  sendBytes = true;
  await check("Kokoro-82M-v1.0-ONNX", "voices/af_heart.bin", false);
  await check(...moonshine, true);
});
