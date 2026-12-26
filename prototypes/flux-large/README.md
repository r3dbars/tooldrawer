# Private native-resolution experiment

For a prompt and requested dimensions, the goal is a local image the person can inspect at full size and save as a PNG. There is no UI change. Large images are unverified.

## Composition

Run `node --test tests/flux-large.test.mjs` offline. The proof exercises the original worker schedule at `e7825e70` independently of changes to the app. [baseline.mjs](baseline.mjs) uses Node built-ins to decompress and verify the SHA-256 of the original `public/flux/engine.js` and `shapes.json` from the [static fixtures](e7825e70/). They contain source and tensor metadata only. No Git checkout, model files or network access are needed for the test.

In a private Node harness, import `engine` from [baseline.mjs](baseline.mjs) and `buildLargeWorker` from [worker.mjs](worker.mjs). Call `buildLargeWorker(engine, tiledAttention)` with **trusted local source** beginning with `function att(`. The return value is the complete classic worker source for the existing Blob worker. Apply other worker edits after composition. The builder expects the original source anchors. Never accept code from a prompt or request.

The replacement must synchronously enqueue tiled attention in the scope of `generate`, using `buf` and `dispatch` for checked allocations and dispatches. Return one FP32 buffer shaped like Q. Preserve `att(q, k, v, n, h, dim = 128, causal = false)`, including causal Qwen with 8 KV heads and `valid` keys, joint attention with 24 heads and 128 channels, and the VAE with one head and 512 channels. At 2048 the VAE sees **65,536** tokens. Map workgroups across dimensions if necessary. Do not flush or destroy caller buffers. The builder supplies no attention implementation.

Send integer `width` and `height`, or omit both for square `size` (default 512). The experiment accepts 512, 1024, 1536 and 2048 squares plus 576 × 1024 and 768 × 1024 in either orientation. The result includes `width`, `height`, `blob` and square-only `size`. The original noise grid, RoPE coordinates, four denoising steps and PNG target all use the requested dimensions. `mm(A, name, M, convWidth = 0, first = 0, count)` takes optional output column bounds. For a convolution the input height is `M / convWidth`.

## Memory and accuracy

- With 2048 × 2048 pixels, N = 128² image tokens and L = N + 512. Joint attention scores alone would use 4 × 24 × L² = 27,405,582,336 bytes. VAE scores would use 4 × (4N)² = 17,179,869,184 bytes. Both require tiled attention.
- The 9 × 3072 wide single-stream projection would use 1,868,562,432 bytes. Q, K and V are projected separately at full context length. The feed-forward branches expand at most 2048 rows × 18432 columns × 4 bytes = 144 MiB per expansion. Each dot product keeps its original reduction dimension.
- A full 2048² × 256 FP32 activation would need 4 GiB in one binding. The decoder instead holds whole fields as arrays of strips. Each 3 × 3 convolution receives a one-row halo above and below, cropped after convolution. At most 66 × 2048 × 256 × 4 = 132 MiB per such strip. Group statistics span all strips, with FP32 lane sums carried across strip boundaries before reduction. Only the model's own nearest-neighbor decoder stages expand features.
- The largest simulated binding is the original embedding table at 777,912,320 bytes. The experiment requests 768 MiB per binding and rejects more than 12 GiB of live tracked buffers or any dispatch beyond device limits. This budget is a local experiment choice. It cannot reserve memory or predict GPU availability. The resident transformer weights alone use 7,751,089,152 bytes.
- Size-only simulation with output-only attention estimates 9,206,247,424 live bytes at 1536 and 10,266,882,048 at 2048. Actual attention scratch, browser and driver allocations, staging, JS memory and canvas storage can increase usage. The tests check control flow, copies, lifetimes, shapes, limits and synthetic CPU examples. They execute no WGSL.

Before considering integration, compare fixed-seed output with the baseline at the same dimensions, inspect boundaries and image quality, measure peak memory and elapsed time, and reopen the saved PNG. Check device errors during each run. No speed, quality or large-image support claim follows from the simulation.
