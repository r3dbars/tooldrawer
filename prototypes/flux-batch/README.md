# Private local image batch

Given an ordered list of descriptions, inspect each finished image by its position and keep the PNGs that work. A selected PNG can go straight to Background Remover to make a sticker.

Run the offline harness with Node 24 from the repository root.

```sh
node --test prototypes/flux-batch/queue.test.mjs
```

The tests use synthetic PNGs, a fake worker and an empty storage inspection with the checkout's engine. They need no installed dependencies, weights, network or GPU. No page, command or MCP tool registers this experiment.

## Private integration

```js
import { imageQueue } from "./queue.mjs";
import { offlineWorkers } from "./offline.mjs";

const queue = imageQueue([
  { prompt: "A paper boat on a pond" },
  { prompt: "A paper boat at sunset", width: 1024, height: 576 },
], offlineWorkers(assets), { onChange });
```

Supply trusted local strings for `assets.engine`, `kernels`, `manifest` and `shapes` from the matching original FLUX build. A real run needs a compatible desktop browser with the pinned model already saved at that origin. Missing files or a revision mismatch pause the batch. The worker cannot fetch weights. Keep prompts and local receipts out of telemetry.

- Submit 1–100 descriptions, each up to 1,200 characters. The default is 512 square. The six [preview sizes](../../docs/flux-dev.md) work as input. Invalid requests reject the whole plan before it starts.
- `onChange(snapshot)` receives the same ordered rows as `queue.snapshot()`. IDs are one-based positions within this batch. Duplicates get distinct IDs. A random batch prefix keeps filenames separate across runs. The engine still chooses its own noise seed.
- `queue.cancel(id)` or `queue.cancelAll()` stops queued and active work. `queue.retry(id)` appends a failed or cancelled row. `queue.retryAll()` retries those rows in input order. After a model block, retries go first and repeat inspection. A two-minute stall or 15-minute attempt limit ends that attempt.
- `queue.result(id)` returns a validated PNG Blob for a ready row. Four retained PNGs pause new jobs. Each is limited to 6 MiB. Call `queue.release(id)` after keeping or discarding the image. In the Node harness, inject a PNG decoder as in the tests and use `await saveImage(queue, id, directory, { signal })` from `save.mjs` with a trusted output folder. The writer refuses existing files and releases a result only after saving. Cancel the write separately with its signal.
- `queue.dispose()` terminates the worker and drops prompts and unsaved results. State lives in memory for this session only.
