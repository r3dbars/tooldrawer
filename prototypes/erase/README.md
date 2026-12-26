# Erase a selected object · private CPU prototype

I have a small PNG with a distraction on a plain surface. I want to mark it, compare the edge with the original and keep a new PNG.

From the repo root with Node 24, use small, trusted synthetic fixtures.

```sh
node --test prototypes/erase/erase.test.mjs
node prototypes/erase/run.mjs photo.png mask.png cleaned.png
```

Paint white over the object and its shadow on a black mask the same size as the photo. Leave some background in the row or column of every mark. Gray or translucent white blends the change. Compare cleaned.png with photo.png at full size. Look for a leftover rim or a broken line. Change the mask and use a fresh output name to retry.

The CPU fill interpolates nearby colors across the mark. It can smear textures and miss diagonal lines. It cannot recover hidden detail. To test an independently prepared fill instead, append a same-size replacement PNG as the fourth argument. That mode only composites. Both modes report `inference: false`. A zero changed count means the result is unchanged.

- Inputs are non-interlaced, 8-bit grayscale or RGB PNGs with optional alpha, up to 2048 pixels per side. Use a grayscale mask. Coverage is gray times opacity, rounded to one byte. No scaling or orientation correction.
- Output is a new RGBA PNG. All source alpha and every unselected pixel stay exact, including hidden RGB. Fully transparent pixels stay untouched even inside the mask. Replacement opacity scales the RGB blend. Metadata and color profiles are discarded. The guarantee applies to decoded samples.
- For a folder, call `run(input, selection, output, replacement?)` from `run.mjs` once per matched pair. Keep receipts and retry only failures. Existing outputs are refused. This private script uses the repo fixture decoder and has no website, package command, MCP registration or network dependency.
