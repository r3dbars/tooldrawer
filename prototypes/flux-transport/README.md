# FLUX lossless transfer study

Desktop users describe a picture, inspect it and save a PNG. This private offline experiment targets the initial download only. Keep the current delivery path pending full validation. Decoded storage and inference requirements stay the same.

Run from the repo root with Node 24 and the existing local Hugging Face snapshot matching the beta manifest. No model or network access is needed for the synthetic tests.

```sh
node --test prototypes/flux-transport/codec.test.mjs
for mode in gzip br zstd split; do
  node prototypes/flux-transport/measure.mjs "$mode"
done
```

Each process prints JSON with block indices, decoded SHA-256 pins, encoded lengths, decode plus verification times and RSS in bytes. Save reports outside Git. The sampler reads three 4 MiB blocks per safetensors file, at the midpoint of each third. It checks the source against the manifest, verifies decoded SHA-256 and compares every byte. Projection weights each file's sampled ratio by its full size and counts the tokenizer unchanged. It assumes similar compression for headers and tails. It excludes an external frame index, packed pins, decoder delivery, network overhead and retries.

## Local screen

Node 24.21.0, snapshot `e7b7dc27f91deacad38e78976d1f2b499d76a294`. All four methods restored all 50,331,648 sampled bytes. The manifest totals 15,975,635,268 bytes.

| Method | Sample bytes encoded | Projected bytes | Decode + SHA, 12 blocks (ms) | Peak process RSS (MiB) |
| --- | ---: | ---: | ---: | ---: |
| gzip 9 | 39,523,198 | 12,548,642,219 | 147 | 144.9 |
| Brotli 6 | 39,412,225 | 12,515,298,709 | 183 | 141.5 |
| Zstd 9 | 39,246,975 | 12,458,453,257 | 63 | 151.7 |
| Split + gzip 1 | 35,798,474 | 11,361,342,198 | 88 | 140.8 |

Split projects 4.61 GB saved (28.9%) against raw, about 1.10 GB beyond plain Zstd. One run per method. RSS includes Node (about 50.5 MiB initially), encoding, verification and garbage collection. It cannot predict browser memory or sustained speed. The split decoder handles one frame at a time, with up to 4 MiB plus one byte of input, 2 MiB of inflated exponents and 4 MiB of output, plus runtime and inflater allocations.

## Format and remaining checks

Use the original block length and SHA-256 from a trusted manifest. Mode byte 0 precedes literal bytes. Mode 1 precedes one byte per little-endian word containing the sign and seven fraction bits, then gzip-compressed eight-bit exponents. No floating-point conversion occurs. Odd lengths and unprofitable splits use literal mode.

Before considering delivery, measure every block and verify whole-file pins. Pin packed lengths, offsets and digests separately, bound incoming frames before buffering, and preserve verified raw fallback and resume by block. Test early and late corruption, interrupted downloads, cold and offline reuse, and desktop memory through generation and reopened PNG export. No browser, inference, hosting or Pro changes here.

## Complete cached snapshot

Run `node prototypes/flux-transport/verify-full.mjs` to check all five files without saving a second copy. A per-file parallel run on the snapshot above measured 11,360,279,716 encoded bytes out of 15,975,635,268 (28.9% saved). All 3,812 blocks matched their pins and all five decoded file hashes matched. The tokenizer stayed raw. This measures frame payload only. Browser delivery, transfer overhead and fallback still need testing.
