# Optional FLUX Q8 screen

Desktop users need to inspect and save the image they requested. This private CPU experiment asks whether Q8 merits a paired render trial. It changes no defaults, cache entries, model files or delivery paths. BF16 remains the reference. Any use of changed weights needs separate approval. There is no Pro or network fallback.

## Repeat offline

Run from the repository root with Python 3.10+ and NumPy. Only the second command needs the existing local FLUX.2 klein 4B snapshot at the revision pinned in the preview manifest.

```sh
export VECLIB_MAXIMUM_THREADS=1 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
P=prototypes/flux-q8-study
PY="$HOME/tooldrawer-lab/flux/.venv/bin/python"
"$PY" -B "$P/test_compare.py"
"$PY" -B "$P/compare.py" --cached-samples
```

The [existing codec](../flux-quant/packed.py) checks file lengths and SHA-256 for touched 4 MiB blocks, retaining two blocks. It reads eight complete rows at the start, middle and end of each matrix. The largest sample is 24 × 12,288 weights. Missing or corrupt blocks fail the run. The JSON records the manifest source pins, row offsets, sample payload hashes, scores and separate full-matrix size estimates. No packed bytes leave memory.

## Paired projection error

For each width, PCG64 seeded with [20261226, width] draws 32 standard normal vectors. Each vector passes through the same 24 output rows with BF16 values and with each decoded flux-g32-v1 variant. Projection arithmetic uses float64 to isolate weight rounding. The table gives mean and linearly interpolated p95 across vectors of 100 × ‖trial − reference‖₂ / ‖reference‖₂. Zero reference norms fail the comparison.

Snapshot e7b7dc27f91deacad38e78976d1f2b499d76a294, NumPy 2.5.5. Two consecutive runs produced identical JSON locally. Floating point reductions can vary across machines.

| Sample | Q8 mean % | Q8 p95 % | Q4 mean % | Q4 p95 % |
| --- | ---: | ---: | ---: | ---: |
| Text layer 0 query | 0.563 | 0.733 | 10.078 | 13.518 |
| Text layer 26 down | 0.547 | 0.730 | 10.328 | 14.104 |
| Image input | 0.579 | 1.357 | 9.937 | 19.754 |
| Double block 4 feed-forward output | 0.548 | 0.792 | 9.927 | 15.075 |
| Single block 19 attention output | 0.561 | 0.761 | 10.985 | 15.603 |
| Final projection | 0.849 | 1.128 | 14.479 | 18.538 |

The sampled BF16 payload covered 1,775,616 bytes. Q8 used 943,296 bytes and Q4 used 499,392 including scales. Full-matrix estimates apply the same 68 or 36 bytes per 64 weights, excluding metadata. Download size, peak memory and speed remain unmeasured.

Q8 had lower mean and p95 error throughout. These sparse rows and synthetic vectors cannot establish prompt fidelity, accumulated denoising error or visual quality. Zero images were rendered. For an approved follow-up, freeze held-out prompts covering counts, lettering, faces and fine texture before testing. Pair BF16 and Q8 on identical seeds, dimensions, sampler, steps, device and unchanged decoder. Repeat BF16 to measure variation. Blind-review each pair for prompt adherence and artifacts, reopen the exported PNGs and report failures alongside memory and timing before considering a default change.
