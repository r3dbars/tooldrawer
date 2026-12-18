import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { installDelivery } from "../src/tools/delivery.js";

test("delivery respects backpressure when one chunk crosses two block boundaries", async () => {
  const size = 4 * 1024 * 1024;
  const data = Buffer.alloc(2 * size + 37, "abcdefg");
  const blocks = [data.subarray(0, size), data.subarray(size, 2 * size), data.subarray(2 * size)];
  const sha = bytes => createHash("sha256").update(bytes).digest();
  const parts = blocks.map(block => sha(block).toString("base64"));
  const weights = { bytes: data.length, parts, sha256: sha(data).toString("hex") };

  const ends = [size - 1, 2 * size + 3, data.length];
  let pulls = 0;
  const scope = { fetch: () => new Response(new ReadableStream({
    pull(controller) {
      controller.enqueue(data.subarray(ends[pulls - 1] ?? 0, ends[pulls]));
      if (++pulls === ends.length) controller.close();
    },
  }, { highWaterMark: 0 })) };
  installDelivery({ test: { revision: "pinned", files: { weights } } }, scope);

  const response = await scope.fetch("https://huggingface.co/onnx-community/test/resolve/main/weights");
  const reader = response.body.getReader();
  await setImmediate();
  assert.equal(pulls, 0);
  for (const [i, block] of blocks.entries()) {
    const { value } = await reader.read();
    assert.deepEqual(Buffer.from(value), block);
    await setImmediate();
    assert.equal(pulls, i === 2 ? 3 : 2);
  }
  assert.equal((await reader.read()).done, true);
});
