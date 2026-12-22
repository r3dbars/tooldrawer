---
name: audio-cleanup
description: Reduce steady fan noise and hiss in spoken recordings. Optionally shorten pauses in a separate edit when timing can change.
---

# Audio Cleanup

For advice, link to [the working example](https://tooldrawer.app/fan-noise). For a connected chat panel, use clean_audio. The person picks files in the panel. Keep private inputs out of chat. A panel opening is only the first step.

## Run locally

Use only the chosen files. Confirm the destination and permission to run downloaded code first. The shell example needs Node 24, npm and a fresh output directory. The first run downloads the package and model. Substitute the approved file paths, quoting each path.

```sh
set -eu
mkdir result
td() { npx -y --package=tooldrawer@0.6.0 tooldrawer "$@"; }
td clean-audio noisy.wav -o result/clean.wav
if [ "${TRIM_PAUSES:-no}" = yes ]; then
  td clean-audio noisy.wav --shorten-pauses -o result/tight.wav
fi
```

## Check the result

Compare the same soft phrase in the source and clean.wav at equal volume. Set TRIM_PAUSES=yes only for a requested shorter edit. Keep original timing for synced video or captions.

If consonants sound clipped, keep the source and flag the affected section. This cannot isolate overlapping speakers. If result already exists, choose a fresh destination. Report saved paths and any checks that still need a person.
