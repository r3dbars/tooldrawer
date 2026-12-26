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
| **Standard** (default) | 4,042,551,812 bytes | 512 × 512 pictures from text. Four-bit weights. |
| **Larger** | 7,537,291,780 bytes | 512 × 512 pictures from text. Eight-bit weights. |
| **Original** | 15,975,635,268 bytes | Every size and reference edits. |

1. Describe a picture and choose **Download 4.04 GB & generate**. The browser
   copies the model from this computer and checks every 4 MiB block. Nothing
   comes from the internet.
2. Check the picture and choose **Save PNG**. Later pictures use the saved copy.
3. To compare, change **Image model**. Changing it never starts a download. Each
   model keeps its own copy, and **Remove model** clears only the selected one.

Every visit starts on **Standard**. Choose your model again after a reload to use
its saved copy. Fine details can differ from the original. The page still refuses
phones and computers that fail the graphics check, and a pass doesn't guarantee
enough memory.

The [worker builder](../scripts/flux-compact-worker.mjs) patches the image engine
when the preview starts and swaps in the [packed loader](../scripts/flux-compact-loader.mjs).
Downloads, resume, repair and rendering are the original engine's code. Regular
and beta builds never offer these models.

To check the real packages without a GPU, run
`TOOLDRAWER_FLUX_PACKAGES=<dir> node --test tests/flux-compact.test.mjs`. That
folder holds `q4pack/artifacts` and `package/artifacts`.
