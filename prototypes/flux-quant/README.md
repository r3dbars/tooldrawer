# FLUX packed weights experiment

A private CPU screen for the local preview. The goal is to let someone describe an image, inspect the result and save the PNG with less model storage. Nothing here changes the preview. Keep the BF16 baseline for paired, fixed-seed generation and export checks.

## Reproduce offline

From the repo root, use the existing lab Python with NumPy and CPU PyTorch, Node 24 and the local Hugging Face snapshot matching the preview manifest. No network or browser is needed.

```sh
export PYTHON="$HOME/tooldrawer-lab/flux/.venv/bin/python"
export TMPDIR="$HOME/tooldrawer-lab/flux/runs/quant"
mkdir -p "$TMPDIR"
export VECLIB_MAXIMUM_THREADS=1 OMP_NUM_THREADS=1
P=prototypes/flux-quant
"$PYTHON" -B "$P/test_packed.py"
node --test "$P/packed.test.mjs"
"$PYTHON" -B "$P/study.py" > "$TMPDIR/study.json"
"$PYTHON" -B "$P/packed.py" proj_out.weight 8
```

The converter prints metadata and discards packed bytes by default. Use `--start N --rows M --pipe` only with a small binary consumer. The index goes to stderr. The pipe accepts at most 4,194,304 weights. The Node test uses this path in memory.

## Conversion and worker contract

- `packed.convert(source, name, bits, write)` visits whole rows from verified 4 MiB source blocks and calls `write(bytes)` once per part. The caller controls the sink. Discard partial output on failure. The returned index pins the packed parts, the entire packed tensor and little-endian FP32 reconstruction. The source SHA identifies the manifest file. Only touched source parts are verified.
- For a generation trial select loaded BF16 matrices, including the embedding, through text layer 26 and all transformer matrices. Keep vectors and the VAE at BF16. The budget also shows hypothetical decoder quantization. It counts the tokenizer and active tensor payloads, excluding headers, indices, alignment, code, retries and cache duplication.
- `flux-g32-v1` stores consecutive row-major groups of 32. Each pair begins with two little-endian FP16 scales followed by 64 biased codes, low bits first. Scale is the group absolute maximum divided by 127 or 7, rounded to FP16. Divide by that stored scale in FP32, round ties to even, clamp symmetrically, then add 128 or 8. All-zero groups use zero scale and the bias code. Each pair occupies 68 or 36 bytes.
- Import `loadPacked(device, info, expected, read)` from `packed.mjs`. Supply a trusted converter index and independently expected `{name, revision, source, start, rows, width, bits}`. The async reader returns a Uint8Array for a tensor-relative byte offset and byte length. Use a complete tensor with start zero for inference. The loader verifies each part before writing to a storage buffer. The caller owns destruction, device error handling and fallback to the verified BF16 path.
- Bind that buffer as `b:array<u32>` at binding 1. Prepend `packedWGSL(bits)` to the dispatch body for that tensor. In the matrix tile use `readPacked(ix)` for an in-range column, zero otherwise. In the embedding lookup use `readPacked(j)`. Keep the original reads for unconverted weights. No expanded GPU weight buffer is needed. The CPU tests simulate writes and verify independent JS decoding. They do not compile or run WGSL.

## What the report measures

`projections` uses complete matrices and 16 seeded Gaussian inputs per width. Relative L2 is the error norm divided by the BF16 reference norm. Convolutions use flattened patches. The separate conditioning probes follow 16 fixed embedding IDs through the first query projection and the four 512 px timesteps through single-stream modulation. These are partial paths.

`decoder` compares rounded, clipped 8-bit channels from a CPU replica of the preview decoder on three fixed synthetic 4 × 4 × 128 inputs. Each trial changes one stage or all decoder matrices. Mean, p95 and maximum absolute differences cover all channels of three 64 × 64 outputs. Repeat measures baseline variation. No prompts, denoising loop, browser timing or PNG exports are tested. Review full generations before judging image quality.
