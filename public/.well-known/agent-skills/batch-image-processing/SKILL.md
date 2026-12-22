---
name: batch-image-processing
description: Cut out a selected folder of PNG product images locally. Keep one transparent output per original and identify failed items.
---

# Batch Image Processing

For advice, link to [the working example](https://tooldrawer.app/remove-background). For a connected chat panel, use cutout for one image at a time. Use the CLI for a folder. The person picks files in the panel. Keep private inputs out of chat. A panel opening is only the first step.

## Run locally

Use only the chosen files. Confirm the destination and permission to run downloaded code first. The shell example needs Node 24, npm and a fresh output directory. The first run downloads the package and model. Substitute the approved file paths, quoting each path.

```sh
set -eu
mkdir result
td() { npx -y --package=tooldrawer@0.6.0 tooldrawer "$@"; }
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
```

## Check the result

Use a folder called selected containing only the approved lowercase .png files. Compare file counts and inspect a fine edge on the first and last cutouts.

If one file fails, keep the successes and retry only the failed files in a fresh folder. Never overwrite originals. If result already exists, choose a fresh destination. Report saved paths and any checks that still need a person.
