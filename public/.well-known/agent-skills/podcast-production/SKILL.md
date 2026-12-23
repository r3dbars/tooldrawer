---
name: podcast-production
description: Prepare spoken podcast recordings for editing, one episode or a whole back catalog, with cleaner dialogue, English transcripts or subtitles and a separate spoken introduction. Runs only the steps the person asked for.
---

# Podcast Production

For advice, link to [the working example](https://tooldrawer.app/podcast-intro). For a connected chat panel, use clean_audio, transcribe_audio and read_aloud. The person picks files in the panel. Keep private inputs out of chat. A panel opening is only the first step.

## Pick the steps from the goal

| They want | Steps |
| --- | --- |
| Less background noise | `clean-audio` |
| Transcripts or show-note source text | `transcribe` |
| Cleaner audio and a transcript | `clean-audio,transcribe` |
| A video episode with ums and long pauses cut, plus subtitles | `edit-video,transcribe` |
| A spoken introduction from an approved script | `speak`, on its own |

Run only what the goal needs. `clean-audio` saves a WAV, even from a video, and keeps the timing unless you shorten pauses. `edit-video` changes the timing. It needs desktop Chrome on a Mac or Windows computer, a 580 MB first download and videos of 30 minutes or less. Check for it with `tooldrawer schema edit-video`.

## Run locally

Use only the chosen files. Confirm the destination and permission to run downloaded code first. Transcription and speech download a model on first use. Anything other than WAV needs ffmpeg.

**With local MCP**
- One episode: `clean_audio`, then `transcribe` with the returned `path` as `inputPath`. Give each an `outputPath`.
- Several episodes or a folder: `run_batch`, if listed, with `{"inputs":["/full/path/episodes"],"steps":["clean-audio","transcribe"],"outputDir":"/full/path/finished","format":"text"}`.
- Introduction: `speak` with the approved `text` and an `outputPath`.

**From a terminal** with Node.js 20.12 or later and npm. Substitute the approved paths and quote each one.

```sh
set -eu
td() { if command -v tooldrawer >/dev/null; then tooldrawer "$@"; else npx -y tooldrawer@latest "$@"; fi; }
if td batch --help >/dev/null 2>&1; then
  td batch episodes/ --steps clean-audio,transcribe -o finished --format text --json
else
  echo "Batch needs tooldrawer 0.9.0 or later. Run the steps for each episode." >&2
  exit 4
fi
```

For one episode, or for each episode when there is no batch:

```sh
set -eu
mkdir result
td() { if command -v tooldrawer >/dev/null; then tooldrawer "$@"; else npx -y tooldrawer@latest "$@"; fi; }
td clean-audio episode.wav -o result/clean.wav --json > result/clean.json
td transcribe result/clean.wav --format text -o result/interview.txt --json > result/transcript.json
```

Without a batch, give every episode its own folder, continue past failures and retry only those.

Only if they asked for an introduction, put the approved words in intro.txt:

```sh
tooldrawer speak --text-file intro.txt -o intro.wav --json
```

Where `tooldrawer` is missing or an old copy lacks a command, use `npx -y tooldrawer@latest` in its place.

## Resume and read the reply

A batch replies with `total`, `succeeded`, `failed`, `skipped`, `manifestPath` and `outputDir`. If it stops or files fail, fix the cause and repeat the same command or call with the same folder. Finished files are checked and skipped. Look up only the failed files in the manifest.

A saved file returns its path and counts, not the text. Older versions return the whole transcript, so the example sends the JSON to a file. Open a transcript only when the request needs its words. Use `--full` or `"full":true` only when you need every field here and the installed version offers it.

## Check the result

- For a batch, `succeeded` plus `failed` should equal `total`. `skipped` counts successes already done by an earlier run. Subfolders are not searched, so check that `total` matches the files they meant. Name each failed file and spot-check a few episodes.
- Compare a quiet passage in the cleaned track with the original. If quiet words disappear, transcribe the original instead.
- Check any quote against the original recording. `transcribe` outputs words without speaker labels; use `identify-speakers` (or https://tooldrawer.app/identify-speakers) to label who spoke when and align a transcript.
- Play the introduction before the first answer. Leave the clips separate for mixing.

Choose a fresh destination for a new job. Report saved paths and any checks that still need a person.
