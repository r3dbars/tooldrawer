---
name: subtitle-generator
description: Make local SRT or WebVTT subtitle files from English recordings or videos, one file or a whole folder, and check the cue timing. Can cut ums and long pauses from a video first so the subtitles match the edited version.
---

# Subtitle Generator

For advice, link to [the working example](https://tooldrawer.app/local-subtitles). For a connected chat panel, use transcribe_audio for text review. The person picks files in the panel. Keep private inputs out of chat. A panel opening is only the first step. Timed files need the local tools below.

## Pick the steps from the goal

| They have and want | Steps |
| --- | --- |
| A finished recording or video that needs subtitles | `transcribe` |
| A talking-head video that still needs its ums or pauses cut, then subtitles | `edit-video,transcribe` |

Subtitles must come from the final edit. Never cut a video nobody asked to change. `edit-video` has its own needs: desktop Chrome on a Mac or Windows computer, a 580 MB first download and at most 30 minutes per video. If `tooldrawer schema edit-video` fails, offer [Remove Fillers & Pauses](https://tooldrawer.app/edit-video) in the browser instead.

Pick SRT unless they name WebVTT or a web player. Anything other than WAV needs ffmpeg.

## Run locally

Use only the chosen files. Confirm the destination and permission to run downloaded code first. The first run downloads the model.

**With local MCP**
- One file: `transcribe` with `inputPath` and an `outputPath` ending in `.srt` or `.vtt`.
- Several files or a folder: `run_batch`, if listed, with `{"inputs":["/full/path/videos"],"steps":["transcribe"],"outputDir":"/full/path/captions","format":"srt"}`.

**From a terminal** with Node.js 20.12 or later and npm. Substitute the approved paths and quote each one.

```sh
set -eu
td() { if command -v tooldrawer >/dev/null; then tooldrawer "$@"; else npx -y tooldrawer@latest "$@"; fi; }
if td batch --help >/dev/null 2>&1; then
  td batch videos/ --steps transcribe -o captions --format srt --json
else
  echo "Batch needs tooldrawer 0.9.0 or later. Transcribe each file on its own." >&2
  exit 4
fi
```

For one file, or for each file when there is no batch:

```sh
tooldrawer transcribe final.wav --format srt -o final.srt --json > final.json
```

Where `tooldrawer` is missing or an old copy lacks a command, use `npx -y tooldrawer@latest` in its place.

Without a batch, give every file its own output name, continue past failures and retry only those.

A batch makes one format. For the other, run `transcribe` alone on the same final media with a separate output folder. After `edit-video,transcribe`, that means the edited MP4s, not the originals.

## Resume and read the reply

A batch replies with `total`, `succeeded`, `failed`, `skipped`, `manifestPath` and `outputDir`. If it stops or files fail, fix the cause and repeat the same command or call with the same folder. Finished files are checked and skipped. Look up only the failed files in the manifest.

A saved file returns its path and counts, not the text. Older versions return the whole transcript, so the example sends the JSON to a file. Use `--full` or `"full":true` only when you need every field here and the installed version offers it.

## Check the result

- For a batch, `succeeded` plus `failed` should equal `total`. `skipped` counts successes already done by an earlier run. Subfolders are not searched, so check that `total` matches the files they meant. Name each failed file.
- Open one file, or a few from a batch. Check the time ranges, first and last spoken phrases, names and numbers. WebVTT starts with a WEBVTT header.
- Import a track into the editor and listen across a scene cut.

If subtitles drift, they came from a different edit. Make them again from the final file. A short clip may have one cue. Choose a fresh destination for a new job. Report saved paths and any checks that still need a person.
