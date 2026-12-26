# Product photo experiment

I have a centered 512 × 512 product photo and a description of a setting. I want to compare the label and edges with the original and save a PNG of the product in that setting.

## Offline demo

From this directory with Node 24.2+ or 26, pass a **new** destination under an existing folder.

```sh
node --test compose.test.mjs demo.test.mjs
node demo.mjs "$HOME/tooldrawer-lab/flux/wire/17/example"
```

Open the printed `review` path (index.html) directly in a browser. Compare the original and result, then choose **Save PNG**. The standalone page embeds the two saved files and uses a native download link so it works without a server, scripts, website telemetry or the chat host. Reopen product-photo.png and compare it byte for byte with product.png using `cmp`. If the browser blocks saving, product.png remains in the output folder.

For intermediate checks, open photo.png, subject.png, reference.png, scene.png and product.png in order. The synthetic red tin should retain four blue bars. The gray background should become teal above a sand-colored tabletop. The demo substitutes a known mask and painted scene for both models. It exercises the same composition function and writes PNGs with Node built-ins. It never starts a browser, downloads models or sends events.

## Private desktop browser QA (pending)

This is a module for a private website harness with the existing tool context. It adds no route, panel or registered command. Use an audit-marked local website session at `?td_probe=audit` with a fresh QA run ID. Use only synthetic inputs. Bundle the module with the website so the existing inference worker has its normal manifest and build flags. Serve the existing classic worker assets at /flux/. Use a supported high-memory WebGPU desktop with the verified model already saved. Block external network during this test. The FLUX request disables weight downloads. Background Remover and Image Upscaler have their own normal delivery paths and can request missing assets if online.

1. Use the site's device and storage preflight. Supply a fresh cutout context with tool.id "cutout", status callback and AbortController signal. Pass the site's bound openLocal callback. From the harness, after selecting photo.png, run

   ```js
   const { output, subject, scene, upscale } = await productPhoto(
     file, "Teal wall, sand-colored tabletop, soft side light", ctx, openLocal
   );
   await save(output, output.name);
   ```

   Import productPhoto from browser.mjs and save from src/tools/controls.js. Trigger save from a user gesture after review. Keep output available if saving fails.
2. Inspect subject and scene with canvas putImageData. Reject missing bars, clipped edges, duplicate products, extra text, a floating base or implausible shadows. The worker sees a white-backed reference and may still draw another product. There is no automatic quality check. Only fully opaque cutout pixels are copied exactly. Compare the reopened product-photo.png at 100% with the input and verify 512 × 512 dimensions.
3. Invoke upscale() separately if available. Check that Image Upscaler receives the saved PNG unchanged, save at native website 4× and reopen at 2048 × 2048. Recheck the bars. Omit openLocal and confirm the base file remains available.
4. Cancel during removal and generation, then retry with a fresh context. Check no stale result replaces a prior success. Try a non-square file, an empty description and a missing FLUX cache. Expect failure without automatic resizing or hosted inference. Verify network and audit events separately, including zero adoption matches when testing connected reporting.

No Pro call or fallback exists. A future hosted run needs measured local limitations, separate infrastructure approval and explicit per-job consent covering uploads, cost and retention before transfer.
