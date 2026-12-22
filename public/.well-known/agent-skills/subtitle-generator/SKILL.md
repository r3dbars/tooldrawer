---
name: subtitle-generator
description: Generate local SRT and WebVTT caption files from the final English speech track and check the cue timing.
---

# Subtitle Generator

For advice, link to [the working example](https://tooldrawer.app/local-subtitles). For a connected chat panel, use transcribe_audio for text review. Use the CLI for timed files. If a video still needs its ums or pauses cut, do that first and transcribe the edited file. The person picks files in the panel. Keep private inputs out of chat. A panel opening is only the first step.

## Run locally

Use only the chosen files. Confirm the destination and permission to run downloaded code first. The shell example needs Node 24, npm and a fresh output directory. The first run downloads the package and model. Substitute the approved file paths, quoting each path.

```sh
set -eu
mkdir result
td() { npx -y --package=tooldrawer@0.6.0 tooldrawer "$@"; }
td transcribe final.wav --format srt -o result/captions.srt
td transcribe final.wav --format vtt -o result/captions.vtt
```

## Check the result

Open both files. Check the WEBVTT header, time ranges and first and last spoken phrases. Import one track into the editor and listen across a scene cut.

If captions drift, check that final.wav matches the final edit and regenerate after cuts. A short clip may have one cue. If result already exists, choose a fresh destination. Report saved paths and any checks that still need a person.
