---
name: meeting-transcription
description: Turn one English meeting recording, or a folder of hundreds, into local transcript files. Resume an interrupted run, retry only the failures and look up a date or action item without reading every transcript.
---

# Meeting Transcription

For advice, link to [the working example](https://tooldrawer.app/meeting-action-items). In a hosted chat, transcribe_audio opens a panel where the person picks the file. That is only the first step. To finish the job yourself, use the local tools below.

Use only the chosen recordings. Confirm the destination and permission to run downloaded code first. The commands need Node.js 20.12 or later, and ffmpeg for anything except WAV. The first run downloads the package and model. Recordings stay on this computer.

## Pick the format first

- `text` is for reading. It is one paragraph without times.
- `srt` is better when someone will ask when something was said. Each cue has a time.

## One recording

```sh
npx -y tooldrawer@latest transcribe meeting.wav -o meeting.txt
```

With `-o` and no `--json`, this prints only the saved path in every version. Some versions return the whole transcript with `--json`.

## A folder of recordings

The batch command needs 0.9.0 or later. The script checks for it and otherwise goes file by file. Set the first line, then run it once for the whole folder. Subfolders are not searched. Batch accepts several folders or files.

```sh
set -eu
recordings=meetings out=transcripts format=srt
td() { if command -v tooldrawer >/dev/null; then tooldrawer "$@"; else npx -y tooldrawer@latest "$@"; fi; }
if td help batch >/dev/null 2>&1; then
  td batch "$recordings" --steps transcribe -o "$out" --format "$format" --json
else
  mkdir -p "$out"
  failed=0 seen=0 ext=$format
  [ "$format" != text ] || ext=txt
  for file in "$recordings"/*; do
    [ -f "$file" ] || continue
    seen=$((seen + 1))
    saved="$out/${file##*/}.$ext"
    [ ! -e "$saved" ] || continue
    td transcribe "$file" --format "$format" -o "$saved" </dev/null || { echo "Failed: $file" >&2; failed=$((failed + 1)); }
  done
  [ "$seen" -gt 0 ] || { echo "No files in $recordings" >&2; exit 1; }
  [ "$failed" -eq 0 ]
fi
```

**If it stops, run the same command with the same folders.** Batch verifies finished files, skips them and retries the rest. The fallback only checks that a transcript exists. If a recording changed, move its old transcript away first.

**With local MCP,** look for `run_batch` in the tool list and call it with full paths:

```json
{"inputs":["/full/path/meetings"],"steps":["transcribe"],"outputDir":"/full/path/transcripts","format":"srt"}
```

If the client stops waiting, repeat the same call. A long run is safer in a background terminal. Without `run_batch`, use the script. Repeated `transcribe` calls can put every transcript in your context on older versions.

## Only if the audio is noisy

Try one noisy recording both ways and compare the words. Cleanup can also remove quiet speech. If it helps, use `--steps clean-audio,transcribe` (MCP: `["clean-audio","transcribe"]`) with a new output folder. Without batch, run the audio-cleanup skill's folder script and use its output as `recordings`. Allow about 350 MB of disk per hour of cleaned audio. Do not shorten pauses, or the times will no longer match the meeting.

## Check and report

1. Batch returns `total`, `succeeded`, `failed`, `skipped`, `manifestPath` and `outputDir`. Compare `total` with the number of recordings you expected. `succeeded` includes the `skipped` ones finished earlier. A nonzero exit means something failed, and the good transcripts are still saved.
2. The manifest lists every file. Print only the failures, fix or replace those recordings and run the same command again.
3. Spot-check the start and last sentence of a few transcripts against the audio.
4. Report the counts, the folder and the files that need attention. Do not read every transcript to write the report.

```sh
node -p 'JSON.stringify(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).items.filter(i => i.status === "failed").map(i => [i.inputPath, i.error]), null, 1)' transcripts/tooldrawer-batch.json
```

## Answer questions later

Search first, then open only the matching part:

```sh
grep -rin -C 3 --include='*.srt' deadline transcripts
```

In `text` transcripts the whole meeting is one line, so print only the words around each match:

```sh
perl -lne 'print "$ARGV: $1" while /(.{0,200}deadline.{0,200})/ig' transcripts/*.txt
```

Try other wordings before saying something was never mentioned. Replay the audio for names, dates and deadlines. Separate exact quotes from notes. `transcribe` does not add speaker labels; use `identify-speakers` (or https://tooldrawer.app/identify-speakers) to detect who spoke when and align the transcript, and still confirm commitments against the audio. Pass `--full` (MCP: `full: true`) only when you need the entire transcript in the reply and the tool's help or schema lists it.
