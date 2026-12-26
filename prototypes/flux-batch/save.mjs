// Node harness only. The caller chooses a trusted local folder. Neither the
// prompt nor the worker supplies a path. A failed write leaves the PNG ready.
import { resolve } from "node:path";
import { writeOutputFile } from "../../packages/tooldrawer/src/core/io.mjs";

export async function saveImage(queue, id, directory, { signal } = {}) {
  const row = queue.snapshot().items.find(item => item.id === id);
  const blob = queue.result(id);
  if (row?.state !== "ready" || !blob) throw Error("Image is not ready.");
  if (!/^tooldrawer-[a-f0-9-]{36}-\d{3}-\d+x\d+\.png$/.test(row.filename))
    throw Error("Invalid image filename.");
  signal?.throwIfAborted();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const path = await writeOutputFile(resolve(directory, row.filename), bytes, {
    signal,
    beforeCommit() {
      if (queue.result(id) !== blob) throw Error("Image was released.");
    },
  });
  queue.release(id);
  return { id, path, bytes: bytes.length };
}
