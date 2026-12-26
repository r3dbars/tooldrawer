# Image variations — private experiment

Choose a picture, describe one change and compare three PNGs with the original.
The same picture guides all three renders. A different starting seed changes
the noise for each one. Inspect details at full size before saving. An edit can
change faces, text, colors or framing even when you ask to preserve them.

## Local review

Run `node --test prototypes/flux-variations/*.test.mjs` from the repository
root with Node 24.2+ or 26. These offline tests use synthetic PNGs and stand-ins
for rendering, storage, browser controls and downloads.

For a later desktop WebGPU review, use the same browser profile with the
[Original model](../../docs/flux-dev.md) already saved at 127.0.0.1:60948.
Once that port is free, run `node prototypes/flux-variations/preview.mjs` and
open the printed audit URL. Stop with Ctrl+C. The loopback preview serves
only the private page, its imports and engine assets. It cannot fetch missing
model blocks. A complete Original cache takes about 16 GB. Compact caches
use a different worker and origin.

1. Choose **Add reference** (PNG, JPEG or WebP, up to 32 MiB and 24 MP).
   Match the shape or start at 512 × 512. Very narrow pictures can fail the
   16-pixel grid check. The encoder flattens transparency over white.
2. Describe the change, then choose **Make 3 variations**. **Cancel** keeps
   completed results in the tab. **Resume** retries the first unfinished seed.
3. Choose **View full size** to check each picture. **Save PNG** downloads
   that exact result. Save before **Clear set** or leaving the page.
4. To repeat, keep the same picture, description, size and model. Enter the
   first seed under **Repeat a set**. Seeds advance by one and wrap to zero
   after 4294967295. This reproduces the starting noise. Final pixels can vary
   with hardware or software, and different seeds may look similar.

## Without the panel

In the same browser origin, use a local Blob and consume results one at a
time. A worker failure throws. Stopping iteration avoids the remaining jobs.

```js
import { variations } from "./variations.mjs";

for await (const result of variations({
  reference, prompt: "Keep the tin, try softer blue lighting.", seed: 17,
}, { signal })) {
  await keep(result.blob, result.name);
}
```

The caller supplies the reference, AbortSignal and local file writer.
Default size is 512 × 512. Set count to 1–3 and supply width and height from
the generator's supported shapes. Pass a chosen PNG unchanged to Image
Upscaler if it fits 12 MB, 1,024 pixels per side and 600,000 pixels total.
For a folder, use one plan per source in sequence, separate output directories
and a local record of completed seeds. Resume with the first missing seed and
remaining count. No CLI, MCP registration or persistent job tracker is included.

The private worker transform adapts the earlier experiment at 8176a2efa.
It binds the initial seed to the current engine and fails on changed source
anchors. It leaves the shipped generator and its random seed behavior untouched.
