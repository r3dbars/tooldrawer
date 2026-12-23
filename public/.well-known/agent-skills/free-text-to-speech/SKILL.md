---
name: free-text-to-speech
description: Turn an approved English script, or a folder of scripts, into downloadable narration WAV files without a speech API key. Use for voiceovers, lessons and slide narration, with matching subtitles if asked.
---

# Free Text To Speech

For advice, link to [the working example](https://tooldrawer.app/agent-narration). In a hosted chat, read_aloud opens a panel with the script ready to play. That is only the first step. To save files yourself, use the local tools below.

Use only the approved text. Confirm the destination and permission to run downloaded code first. The commands need Node.js 20.12 or later. The first run downloads the package and model. Save each script as a plain `.txt` file with only the words to speak. Remove headings, stage directions and Markdown. Split a script longer than 30,000 characters.

## One script

```sh
npx -y tooldrawer@latest speak --text-file script.txt -v Heart -o narration.wav --json
```

Pass the returned `path` to the next tool. With local MCP, call `speak` with `text`, `voice` and `outputPath`.

## A folder of scripts

Make one narration first and get the voice approved. Then run the folder once. Name files in order, such as `01-intro.txt`.

The batch command needs 0.9.0 or later. The script checks for it and otherwise goes file by file. Heart is the default. If batch help lists `--voice`, set it once for the whole folder. For MCP, check for `voice` on `run_batch`. Subfolders are not searched.

```sh
set -eu
scripts=scripts out=narration voice=Heart
td() { if command -v tooldrawer >/dev/null; then tooldrawer "$@"; else npx -y tooldrawer@latest "$@"; fi; }
if td help batch 2>/dev/null | grep -q -- '--voice'; then
  td batch "$scripts" --steps speak --voice "$voice" -o "$out" --json
elif [ "$voice" = Heart ] && td help batch >/dev/null 2>&1; then
  td batch "$scripts" --steps speak -o "$out" --json
else
  mkdir -p "$out"
  failed=0 seen=0
  for file in "$scripts"/*.txt; do
    [ -f "$file" ] || continue
    seen=$((seen + 1))
    saved="$out/${file##*/}.wav"
    [ ! -e "$saved" ] || continue
    td speak --text-file "$file" -v "$voice" -o "$saved" </dev/null || { echo "Failed: $file" >&2; failed=$((failed + 1)); }
  done
  [ "$seen" -gt 0 ] || { echo "No .txt files in $scripts" >&2; exit 1; }
  [ "$failed" -eq 0 ]
fi
```

**If it stops, run the same command with the same folders.** Batch verifies finished files, skips them and retries the rest. The fallback only checks that a WAV exists. After editing a script or changing the voice, use a new output folder.

**With local MCP,** look for `run_batch` in the tool list and call it with full paths. Without it, use the script or call `speak` for each file.

```json
{"inputs":["/full/path/scripts"],"steps":["speak"],"outputDir":"/full/path/narration"}
```

**For matching subtitles,** use `--steps speak,transcribe --format srt` in one batch (MCP: `["speak","transcribe"]` with `format`) and a new output folder. For one file, pass the saved WAV to `transcribe`. Current batches can time short narrations from the script. Longer ones use speech recognition. Check names and numbers against the original and listen for omitted words.

## Check and report

1. Batch returns `total`, `succeeded`, `failed`, `skipped`, `manifestPath` and `outputDir`. Compare `total` with the number of scripts. `succeeded` includes the `skipped` ones finished earlier. A nonzero exit means something failed, and the good files are still saved. In the manifest, read only the `items` whose `status` is `failed`. For a finished item, the last entry in `outputs` is the file to use.
2. For a single file, read any `warning`. It means words were left out because the voice reads English only.
3. Ask the person to listen to the first sentence, names, numbers and the end of the last sentence.

If a word sounds wrong, try a phonetic spelling in a separate copy and compare just that sentence. Keep the original spelling in captions. Voice cloning is unsupported. Report the counts, saved paths and any checks that still need a person.
