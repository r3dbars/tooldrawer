# Private FLUX render comparison

Can a person describe an image and save a PNG with the same detail after Q8 rounding? This isolated experiment compares two cold BF16 runs with a cold Q8 run. It **still requires the complete original snapshot**. Q8 is lossy and exists only in memory. No delivery change, download savings or visual equivalence has been demonstrated.

## Offline smoke test

From the repo root with Node 24, run `node --test prototypes/flux-q8-render/trial.test.mjs`. No dependencies or weights are needed. Tests cover scale pairs and ties, malformed inputs, chunk offsets, source verification, kernel rewriting and a size-only simulation of the three full render schedules. The simulation stubs verification and upload (tested separately), device operations and canvas output. It cannot validate WGSL, pixels, real timing or peak memory.

## Integration for a separately scheduled desktop trial

1. In the private Node driver, import `buildWorker` from [worker.mjs](worker.mjs). Pass its returned string unchanged into the isolated browser page. It embeds the checkout's trusted engine sections, kernels, shapes and manifest. Never interpolate user input into worker source. The composer targets base `606cfbed`. Re-run the smoke tests after any engine change.
2. Supply a plain `files` object keyed by all five relative paths in [the manifest](../../public/flux/manifest.json). Values must be immutable local File or Blob snapshots from an independent lab copy. Avoid the preview origin, OPFS, existing profiles and active transfers. No URL or file handle is accepted. Each new worker checks lengths and all 4 MiB SHA-256 parts before requesting an adapter.
3. In a secure, isolated desktop context with WebGPU, OffscreenCanvas and DataView float16 support, use a fresh classic worker per prompt. For example, with `source`, `files` and a driver-supplied local PNG sink `save` in scope:

```js
const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
const worker = new Worker(url);
try {
  const results = await new Promise((resolve, reject) => {
    const runs = [];
    worker.onerror = worker.onmessageerror = () => reject(Error("Worker failed"));
    worker.onmessage = ({ data }) => {
      if (data.error) reject(Error("Failed during " + data.mode));
      if (data.blob) runs.push(data);
      if (data.done) resolve(runs);
    };
    worker.postMessage({
      files, prompt: "Three blue pears on a white plate", seed: 17,
      width: 512, height: 512,
    });
  });
  if (results.map(r => r.mode).join() !== "bf16,repeat,q8") throw Error("Incomplete");
  for (const { mode, blob, width, height } of results) {
    const image = await createImageBitmap(blob);
    try {
      if (image.width !== width || image.height !== height) throw Error("Wrong size");
      await save(mode + ".png", blob);
    } finally {
      image.close();
    }
  }
} finally {
  worker.terminate();
  URL.revokeObjectURL(url);
}
```

Use a unique private output folder for each case and a driver timeout. Abort by terminating only that worker. Ignore status messages for scoring. Discard incomplete comparisons. A failed Q8 trial never substitutes a BF16 result. Keep prompts and PNGs out of logs and Git.

## What to check

Freeze held-out descriptions and uint32 seeds before rendering, including counts, legible text, faces and texture. Keep dimensions, browser and physical adapter fixed. Each run requests a fresh adapter and device, so confirm device consistency externally. The original four-step sampler, vectors and decoder stay unchanged. Q8 packs only loaded text and transformer matrices (including embedding) in 1 MiB source slices using [flux-g32-v1](../flux-quant/README.md). The three parallel loaders can each hold a slice. Queue staging and driver allocations are additional. Shaders read packed values directly.

Each result includes mode, seed, dimensions, PNG Blob, elapsed ms including device setup and packing but excluding initial verification, matrix count, original matrix bytes and packed matrix bytes. Expect 299 matrices and 13,978,959,872 original bytes per run at this base. Packed bytes count only Q8 matrices. Measure actual memory separately. Reopen saved files, compare decoded RGB against BF16 repeat variation, and blind-review prompt fidelity and artifacts. Record failures alongside successes. Keep any change to shipped weights subject to separate approval.
