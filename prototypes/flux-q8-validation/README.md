# FLUX Q8 decoder validation

This private experiment checks the existing [packed reader](../flux-quant/packed.mjs) with synthetic data. It reads no model weights and touches no transfers. Exact reconstruction here means the FP32 product of an already stored scale and integer. Converting BF16 to Q8 changes weights.

## Offline CPU checks

From the repository root with Node 24 and a Python environment containing NumPy, run

```sh
node --test prototypes/flux-q8-validation/verify.test.mjs
python3 -B prototypes/flux-q8-validation/limits.py
```

The byte generator visits all 31,744 nonnegative finite binary16 scale patterns, including zero and subnormals. For each scale an odd multiplier permutes all 256 bytes across eight groups of 32, alternating header positions. The oracle computes the value from the exponent and fraction without using the reader or a half conversion API. Signed zeros compare equal. Byte zero exercises the reader's −128 case even though the encoder only emits −127 through 127 after removing the bias. Negative and nonfinite scales are outside the encoder contract. This test assumes trusted records and does not validate transport integrity.

## WebGPU check for the integration run

In an isolated secure browser context with the repository modules available at the indicated paths, evaluate

```js
const { verifyGPU } = await import("/prototypes/flux-q8-validation/verify.mjs");
const adapter = await navigator.gpu.requestAdapter();
if (!adapter) throw Error("WebGPU unavailable");
const device = await adapter.requestDevice();
try {
  console.log(await verifyGPU(device));
} finally {
  device.destroy();
}
```

The function compiles the actual `packedWGSL(8)` reader, dispatches 62 batches and compares every mapped FP32 result with the oracle. Pass a second argument containing WGSL defining `fn readPacked(i:u32)->f32` against `b: array<u32>` to check a replacement reader. The harness initializes output with NaNs before every dispatch and throws on mismatch or validation failure. Require `backend: "WebGPU"`, `checked: 8126464` and `maxAbsoluteError: 0`. Missing WebGPU or a CPU result leaves this check unverified.

## Numerical limits

- A finite half has at most 11 significant bits. Multiplication by the decoded integer needs at most 19 significant bits. Nonzero products range in magnitude from 2⁻²⁴ to 8,384,512, within normal FP32 range and exactly representable. Casting the product back to FP16 can overflow above the half range. The shader check ends before any tile cast or accumulation.
- The converter accepts zero and positive BF16 group peaks from 3.7997961044311523e−6 through 8,290,304 inclusive. The Python test checks all 32,640 finite nonnegative BF16 magnitudes as peaks, including rejection outside that range. It samples group members at signed powers of two times the peak and tests rounding ties separately.
- For the sampled groups the absolute error stays within the larger of half the stored step and the peak minus 127 steps. For example, a peak of 190 × 2⁻²⁴ gives a stored step of 2⁻²⁴ and clips to 127 steps, losing 63 steps. A half-step bound alone would miss this case.

These probes cannot establish model quality, cache behavior, actual download savings or saved PNG correctness. Those require separate integration evidence.
