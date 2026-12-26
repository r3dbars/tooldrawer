# Image Generator in development

Run `npm run dev:flux` from the repository root after installing the normal
development dependencies. Open the printed [local image page](http://127.0.0.1:60948/generate-image?td_probe=audit)
in a desktop browser with WebGPU and substantial free GPU memory. The command
builds the site, starts Wrangler on port 60949 and starts a loopback relay on
60948. Use the relay URL. Stop both with Ctrl+C.

## Choose where to get the model

- The default reads the pinned FLUX.2 [klein] 4B files from the local Hugging
  Face Hub cache. It respects `HF_HUB_CACHE` and `HF_HOME`. An existing verified
  browser copy works even if the native cache is missing.
- On a fresh machine, run `npm run dev:flux -- --hugging-face`. This lets the
  browser request missing model blocks directly from Hugging Face after you
  click Download. That host sees the model requests and standard connection
  metadata. Requests contain no prompt or reference image. The relay drops
  POSTs, so this preview cannot verify event delivery.
- Allow about 16 GB of browser storage, plus headroom. The browser keeps its
  own copy even when the native cache is present. Reuse the same profile,
  host and relay port. Retry to resume an interruption. Remove the model
  in the panel to clear its browser copy. This leaves the native files alone.

Describe an image or add a reference and describe an edit. Start at 512 × 512.
Check the result and save the PNG before replacing it. A device check can
rule out incompatible hardware but cannot guarantee the render will fit.

The preview is website-only. Regular builds omit the generator module.
The Worker requires the local preview binding and relay header on loopback.
Use a separate checkout for a concurrent regular build because both commands
write the same generated assets. The model weights stay outside Git.

## Try the smaller models

Run `npm run dev:flux:compact` and open the [private preview](http://127.0.0.1:61748/generate-image?td_probe=audit).
It uses ports 61748 and 61749, so it gets its own browser storage. The command
needs both private packages on this computer. Point `--q4-package <dir>` or
`--q8-package <dir>` at another copy. It stops before building if a manifest,
a file size or the image engine has changed.

| Image model | Browser copy | What it does |
| --- | --- | --- |
| **Standard** (default) | 4,042,551,812 bytes | All six sizes from text. Four-bit weights. |
| **Larger** | 7,537,291,780 bytes | All six sizes from text. Eight-bit weights. |
| **Original** | 15,975,635,268 bytes | Every size and reference edits. |

1. Describe a picture. Start with **Quick square** (512 × 512). Try **Large
   square** (1024 × 1024), **Landscape** (1024 × 768), **Portrait** (768 × 1024),
   **Wide** (1024 × 576) or **Tall** (576 × 1024) if you need a different shape.
   Choose **Original** to edit a reference picture.
2. On Standard, choose **Download 4.04 GB & generate**. The browser copies
   the model from this computer and checks every 4 MiB block.
3. Choose **View full size** to inspect the PNG in a new tab. **Save PNG**
   keeps the same file. A failed or cancelled attempt leaves the last picture
   available. Save it before another successful render replaces it.
4. Change **Image model** to compare. Your prompt and dimensions stay selected.
   Switching never starts a model download. Each model keeps its own copy,
   and **Remove model** clears only the selected one.

Every visit starts on **Standard**. Choose your model again after a reload to use
its saved copy. Fine details can differ from the original. Use a desktop
browser with WebGPU. A larger output needs more memory and can still fail
after the graphics check. If that happens, try **Quick square**.

The [worker builder](../scripts/flux-compact-worker.mjs) patches the image engine
when the preview starts and swaps in the [packed loader](../scripts/flux-compact-loader.mjs).
Downloads, resume, repair and rendering are the original engine's code. Regular
and beta builds never offer these models.

To check the real packages without a GPU, run
`TOOLDRAWER_FLUX_PACKAGES=<dir> node --test tests/flux-compact.test.mjs`. That
folder holds `q4pack/artifacts` and `package/artifacts`.
