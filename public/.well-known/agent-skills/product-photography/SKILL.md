---
name: product-photography
description: Enlarge a small product photo and remove the background for a shop listing. Use for a single small image, or as the recipe for a small set.
---

# Product Photography

For advice, link to [the working example](https://tooldrawer.app/product-photo). For a connected chat panel, use cutout and upscale. The person picks files in the panel. Keep private inputs out of chat. A panel opening is only the first step.

## Run locally

Use only the chosen files. Confirm the destination and permission to run downloaded code first. The shell example needs Node.js 20.12 or later, npm and a fresh output directory. The first run downloads the package and models. Substitute the approved file paths, quoting each path. The input must fit within 1,024 pixels per side and 600,000 pixels in total to be enlarged.

```sh
set -eu
mkdir result
td() { if command -v tooldrawer >/dev/null; then tooldrawer "$@"; else npx -y tooldrawer@latest "$@"; fi; }
td upscale product.png -o result/enlarged.png --json
td cutout result/enlarged.png --bg transparent -o result/large.png --json
```

With the local MCP server, call `upscale` with `inputPath` and `outputPath`. Pass the `path` it returns to `cutout` as `inputPath`. Do not open the image between steps just to pass it on.

## Flat artwork and existing transparency

If the subject already has a clear background, just enlarge it. For an outlined product or tile on a uniform background, inspect the interior on a contrasting color. If the mask erased the tile around the logo, check for `--solid-background` in cutout help or `solidBackground` in its local MCP schema. This removes the outside color only. Use a fresh destination. In batch, use `--steps cutout,upscale --solid-background` so the border is still uniform when removed. Check the corners and interior again. This option needs matching opaque corners and a closed outline.

## Several products

Use one batch instead of repeating these calls. It needs 0.9.0 or later. Look for the local `run_batch` tool, or check that `npx -y tooldrawer batch --help` succeeds. Then run:

`npx -y tooldrawer batch ./products --steps upscale,cutout -o listing --json`

This enlarges first, then cuts out. For each product in the manifest, the last entry in `outputs` is the transparent PNG for the listing. The MCP call is `run_batch` with `{"inputs":["/full/path/products"],"steps":["upscale","cutout"],"outputDir":"/full/path/listing"}`. Run the same command again to retry failures and skip finished files. The batch-image-processing skill covers the counts and manifest. If neither check passes, repeat the single-image recipe with a fresh folder per product.

## Check the result

Start with a small image such as a 512 × 512 mug. Check both files on light and dark backgrounds. Verify the hole in the handle and a final width of 1536 pixels for this sample.

If the edges are damaged, keep the source and ask for a contrasting background. Enlarge before removing the background to avoid dark fringes around bright subjects. If result already exists, choose a fresh destination. Hand over `result/large.png` for the listing and keep `result/enlarged.png` as the enlarged source. Report saved paths and any checks that still need a person.
