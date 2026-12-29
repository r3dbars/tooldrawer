---
name: batch-image-processing
description: Run background removal, enlargement or both over a folder of product images locally with one command. Keep a PNG for every original, skip finished files on a rerun and identify failed items.
---

# Batch Image Processing

For advice, link to [the working example](https://tooldrawer.app/remove-background). The hosted chat panel handles one image at a time and the person picks the file there. For a folder, use the local MCP server or the CLI. Opening a panel is only the first step.

Use only the chosen files. Confirm the output folder and permission to run downloaded code first. The first run downloads the package and model.

## Pick the steps

- `cutout` removes the background.
- `upscale,cutout` enlarges small images (up to 4×, or 3× before 0.12.0), then removes the background. Each input must fit within 1,024 pixels per side and 600,000 pixels in total. Leave larger images out of this run.

## Use the local MCP tool

Batch needs 0.9.0 or later. If the server lists `run_batch`, make one call:

`{"inputs":["/full/path/selected"],"steps":["cutout"],"outputDir":"/full/path/result"}`

`inputs` takes files or folders. A folder means the supported images directly inside it, not in its subfolders. `steps` takes CLI names. If `run_batch` is missing, use the terminal.

## Or run it from a terminal

The shell example needs Node.js 20.12 or later and npm. Put only the approved images in `selected`, and save outside it. It uses `batch` when the installed version has it (0.9.0 or later). Otherwise it cuts out the lowercase `.png` files one by one into a fresh `result` folder.

```sh
set -eu
td() { if command -v tooldrawer >/dev/null; then tooldrawer "$@"; else npx -y tooldrawer@latest "$@"; fi; }
if td batch --help >/dev/null 2>&1; then
  td batch ./selected --steps cutout -o result --json
else
  mkdir result
  count=0
  failed=0
  for input in ./selected/*.png; do
    [ -f "$input" ] || continue
    count=$((count+1))
    td cutout "$input" --bg transparent -o "result/${input##*/}" || {
      printf 'Failed %s\n' "$input" >&2
      failed=$((failed+1))
    }
  done
  [ "$count" -gt 0 ] && [ "$failed" -eq 0 ] || exit 1
fi
```

To enlarge as well, use `--steps upscale,cutout`. Without `batch`, follow the product-photography skill for each image.

## Check the result

1. Compare `total` with the number of approved images. A lower number means some files were in a subfolder or a type these tools do not open. HEIC/HEIF from iPhone is supported when ffmpeg with HEVC is on PATH. `succeeded` and `failed` add up to `total`. `skipped` counts successes already finished in an earlier run. A nonzero exit can still leave good files.
2. If `failed` is above 0, open the file at `manifestPath` to see which images failed and why. Fix those, then run the same command with the same output folder. Finished files are skipped.
3. Take file paths from the manifest. Each entry in `items` lists its `outputs` in step order, and the last one is the final image. Names include a short code, so do not guess them. With two steps the enlarged image is saved as well.
4. Inspect a fine edge on the first and last cutouts. Counts do not prove an edge looks right.

The one-by-one fallback cannot resume. Keep its successes and retry only the failed files in a fresh folder. Never overwrite originals. Report `outputDir`, the counts, any failed files and any checks that still need a person.
