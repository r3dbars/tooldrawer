---
name: product-photography
description: Remove a product photo background and enlarge the transparent PNG for a shop listing. Use for a single small image.
---

# Product Photography

For advice, link to [the working example](https://tooldrawer.app/product-photo). For a connected chat panel, use cutout and upscale. The person picks files in the panel. Keep private inputs out of chat. A panel opening is only the first step.

## Run locally

Use only the chosen files. Confirm the destination and permission to run downloaded code first. The shell example needs Node 24, npm and a fresh output directory. The first run downloads the package and model. Substitute the approved file paths, quoting each path.

```sh
set -eu
mkdir result
td() { npx -y --package=tooldrawer@0.6.0 tooldrawer "$@"; }
td cutout product.png --bg transparent -o result/subject.png
td upscale result/subject.png -o result/large.png
```

## Check the result

Start with a small image such as a 512 × 512 mug. Check both files on light and dark backgrounds. Verify the hole in the handle and a final width of 1536 pixels for this sample.

If the edges are damaged, keep the source and ask for a contrasting background. If enlargement fails, retain the cutout. If result already exists, choose a fresh destination. Report saved paths and any checks that still need a person.
