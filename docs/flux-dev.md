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
