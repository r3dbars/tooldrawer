---
name: audio-cleanup
description: Reduce steady fan noise and hiss in one spoken recording or a whole folder, saved as local WAV files. Optionally shorten pauses when timing can change, or pass the clean audio on for a transcript.
---

# Audio Cleanup

For advice, link to [the working example](https://tooldrawer.app/fan-noise). In a hosted chat, clean_audio opens a panel where the person picks the file. That is only the first step. To finish the job yourself, use the local tools below.

Use only the chosen recordings. Confirm the destination and permission to run downloaded code first. The commands need Node.js 20.12 or later, and ffmpeg for anything except WAV. The first run downloads the package. Allow about 350 MB of disk per hour of audio. Originals do not change.

## One recording

```sh
npx -y tooldrawer@latest clean-audio noisy.wav -o clean.wav --json
```

Pass the returned `path` to the next tool. Add `--shorten-pauses` (MCP: `shortenPauses: true`) only when a shorter edit was requested, and save it under a different name. Keep the original timing for synced video or existing captions.

## A folder of recordings

The batch command needs 0.9.0 or later. The script checks for it and otherwise goes file by file. Batch has no pause option. Set `TRIM_PAUSES=yes` to use the file-by-file path for that. Subfolders are not searched.

```sh
set -eu
recordings=recordings out=cleaned
[ "${TRIM_PAUSES:-no}" != yes ] || out=cleaned-tight
td() { if command -v tooldrawer >/dev/null; then tooldrawer "$@"; else npx -y tooldrawer@latest "$@"; fi; }
if [ "${TRIM_PAUSES:-no}" != yes ] && td help batch >/dev/null 2>&1; then
  td batch "$recordings" --steps clean-audio -o "$out" --json
else
  mkdir -p "$out"
  failed=0 seen=0
  set --
  [ "${TRIM_PAUSES:-no}" != yes ] || set -- --shorten-pauses
  for file in "$recordings"/*; do
    [ -f "$file" ] || continue
    seen=$((seen + 1))
    saved="$out/${file##*/}.wav"
    [ ! -e "$saved" ] || continue
    td clean-audio "$file" -o "$saved" "$@" </dev/null || { echo "Failed: $file" >&2; failed=$((failed + 1)); }
  done
  [ "$seen" -gt 0 ] || { echo "No files in $recordings" >&2; exit 1; }
  [ "$failed" -eq 0 ]
fi
```

**If it stops, run the same command with the same folders.** Batch verifies finished files, skips them and retries the rest. The fallback only checks that a file exists. If a recording or setting changed, use a new output folder.

**With local MCP,** look for `run_batch` in the tool list and call it with full paths. Without it, use the script or call `clean_audio` for each file.

```json
{"inputs":["/full/path/recordings"],"steps":["clean-audio"],"outputDir":"/full/path/cleaned"}
```

**For transcripts too,** use `--steps clean-audio,transcribe --format srt` in one batch (MCP: `["clean-audio","transcribe"]` with `format`) and a new output folder. Compare one file with a transcript of the original first, because cleanup does not always improve the words. If you shortened pauses, transcribe the shortened file or the captions will drift.

## Check and report

1. Batch returns `total`, `succeeded`, `failed`, `skipped`, `manifestPath` and `outputDir`. Compare `total` with the number of recordings you expected. `succeeded` includes the `skipped` ones finished earlier. A nonzero exit means something failed, and the good files are still saved. In the manifest, read only the `items` whose `status` is `failed`. For a finished item, the last entry in `outputs` is the file to use.
2. For a single file, compare `durationSec` with `originalDurationSec`. They should match unless you shortened pauses.
3. Ask the person to compare one soft phrase in the original and the cleaned file at equal volume. For a folder, pick the noisiest and quietest recordings.

If consonants sound clipped, keep the source and flag the section. This cannot separate overlapping speakers. Report the counts, saved folder and any checks that still need a person.
