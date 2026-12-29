# Image Generator desktop beta

Describe a picture or edit one you have, then save a PNG. This free, private
[local web preview](flux-dev.md) runs on your computer without an account or
API key. Regular builds omit it. There’s no hosted rendering, CPU fallback,
chat panel, CLI command or MCP tool for image generation.

## Run the private beta

Run `npm run dev:flux:beta` and open the [desktop beta](http://127.0.0.1:61548/generate-image?td_probe=audit).
This starts the local website on port 61548. The browser requests pinned files
directly from Hugging Face after you approve the download. Use the same port
and profile on later visits. The [local cache preview](flux-dev.md) uses a
different port and separate browser storage.

With the beta running, `TOOLDRAWER_FLUX_BETA=1 node packages/tooldrawer/bin/tooldrawer.mjs generate-image`
prints the local link. The full beta MCP endpoint can also suggest the page for
an image generation request. Both handoffs leave the prompt and file selection
to the person in the browser. Neither runs inference.

## Before you download

Use a high-memory desktop or laptop with hardware WebGPU and allow the site
to store files. Leave **16 GB of browser storage plus extra free disk space**.
Each browser profile and site address (including the port) can keep a separate
copy, even if you already have the model on disk.

The browser checks storage, GPU limits and a small calculation before transfer.
It can’t tell how much GPU memory a full image will need. Phones and tablets
are excluded. We haven’t verified 24 GB or 32 GB computers.

## Make and keep a picture

1. Start with **512 × 512**. Try “A blue tool chest on a wooden bench.”
   To edit, choose **Add reference**, pick a picture and describe the change.
   Match its shape to avoid an unexpected crop.
2. Choose **Download 16 GB & generate** on first use. Once the browser has
   verified the model, choose **Generate image** for another picture.
3. Inspect the preview. An edit like “Make the chest red” can also change
   the tools inside. Choose **Save PNG** and reopen the download before the
   next successful render replaces the preview. If offered, **Upscale PNG**
   opens the result in Image Upscaler.

## If something goes wrong

- **Interrupted or short on space?** Choose **Cancel** to stop a transfer or
  render. The previous picture stays available. Return to the same browser
  profile and address to resume. Allow repair if a saved part fails verification.
  To reclaim space, confirm **Remove model**. This clears this site’s browser
  copy, including partial files. Saved PNGs and the native model cache stay put.
- **Graphics check or render failed?** Enable hardware WebGPU, close other
  GPU-heavy apps and retry at 512 × 512. A larger size may exceed GPU limits.
- **No PNG in Downloads?** Allow browser downloads and try **Save PNG** again
  while the preview is still open.

## Model and privacy

The [manifest](../public/flux/manifest.json) pins five original files from
[Black Forest Labs’ FLUX.2 \[klein\] 4B](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/tree/e7b7dc27f91deacad38e78976d1f2b499d76a294)
totaling 15,975,635,268 bytes. The browser checks each block against its SHA-256
hash. Your prompt, reference and generated image stay on the device.

The development relay reads the local Hugging Face cache by default. If files
are missing, use the [Hugging Face option](flux-dev.md#choose-where-to-get-the-model).
After you authorize the download, Hugging Face sees model requests and normal
connection metadata.

## Evidence and rollout checks

In the T3 browser on one M5 Max with 128 GB unified memory, a cached model
produced two images in 14.0 and 11.2 seconds and a reference edit in 20.9 seconds.
A cancelled 1024 × 1024 render preserved the previous image and retry worked.
A captured PNG download matched the reopened preview by SHA-256. The native
save location remains unverified.

Before widening access, test a fresh download, cancellation, resume, repair,
removal and reuse on each target configuration. Reopen the actual saved PNG
and check the upscaler handoff in a real browser. Run the [release checks](tool-quality.md)
on the integrated candidate. Verify [audit events](telemetry.md) separately
and confirm zero adoption matches. The local relay drops POSTs, so it can’t
prove delivery.

## Turning a public beta off

Publish the next release without `--flux-beta`. If a beta release fails its
checks, follow the [recovery checklist](../scripts/release-recovery/README.md)
to find a version whose beta was off. Never run a rollback without a version ID:
after two beta uploads, Cloudflare's default is the first beta. A beta release
stops before deploying if it can't find an earlier full-traffic version with the
beta off.

People keep their saved model after the page closes. **Clear cache** on any
tool page deletes it after they confirm, and leaves it alone while a picture
or download is running in any tab.
