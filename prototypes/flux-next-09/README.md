# Extend image borders · private CPU experiment

Use a square product picture in a wide banner without cropping it. The command extends plain backgrounds locally and saves a new PNG. Inspect the join at 100% before using the result. Objects that touch the frame can stretch into streaks, and a curved horizon can turn into a straight line.

## Try a synthetic picture

From the repository root with Node 24 or 26, use a fresh folder outside the checkout. These scripts use the local fixture code and Node built-ins. They have no model, account, network or telemetry dependency.

```sh
work=$(mktemp -d)
export TOOLDRAWER_DIAGNOSTICS=audit
TOOLDRAWER_QA_RUN=$(openssl rand -hex 5) node prototypes/flux-product-photo/demo.mjs "$work/product"
TOOLDRAWER_QA_RUN=$(openssl rand -hex 5) node prototypes/flux-next-09/extend.mjs \
  --input "$work/product/product.png" --size 1024x576 --output "$work/banner.png"
node --test prototypes/flux-next-09/*.test.mjs
```

Compare the four bars on the tin and follow the tabletop across both joins in banner.png. For a harder case, run `node prototypes/flux-next-09/demo.mjs "$work/hills"` and repeat the extension with hills/original.png and a new output path. Compare against hills/synthetic-composite.png, which supplies a known landscape to exercise the compositor.

## Limits and review

- Supply a single 8-bit, non-interlaced, non-indexed PNG up to 8 MiB. Use an already oriented image. Pixel values are preserved in decoded RGBA. Metadata and color profiles are discarded.
- Choose 512x512, 1024x1024, 1024x768, 768x1024, 1024x576 or 576x1024. The original must fit and leave room for at least one new pixel. Placement defaults to centered, rounded down. Set `--x` and `--y` in whole pixels from the top left to move it.
- The CPU fill needs opaque edges wherever it extends the picture. It continues edge colors and gradual changes in lighting. For a separately prepared fill, add `--candidate full.png` with the exact output dimensions and opaque margins. The entire original rectangle replaces the candidate there, including transparent pixels and their hidden RGB values.
- The command refuses to overwrite a file and verifies the saved PNG before reporting success. The JSON reply gives the path, placement and seam measurements for sides with new pixels. Each side reports mean and peak adjacent channel differences on black and white backgrounds, on a 0–255 scale. The nearby peak compares pixels up to eight positions inside and outside the edge. Offsets start at zero from the top of a vertical seam or the left of a horizontal seam. Check the largest differences and the whole border. A strong contour can score high even when it continues correctly.
- For a future local fill engine, `extend(source, { width, height, x, y })` returns a transparent RGBA reference and a one-byte mask (255 to fill, 0 to preserve). Call `plan.composite(candidate)` with straight RGBA bytes. Both buffers can be transferred without losing the original. The current image worker takes a reference only. No masked inference is connected.
