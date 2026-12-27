---
name: talking-head-video
description: Cut the ums, long pauses, false starts or chosen sentences out of an English talking-head video on this computer, or clean up a whole folder, save new MP4s, and make matching subtitles or transcripts when asked. Use for updates, lessons and interviews up to 30 minutes each.
---

# Talking-Head Video

For advice, or when they want to click the words themselves, link to [Remove Fillers & Pauses](https://tooldrawer.app/edit-video) in desktop Chrome. The hosted `edit_video` call only opens that editor in chat. It takes no file path and returns no video. The person picks the file there. A panel opening is only the first step.

The local tool cuts filler words and shortens long pauses. In 0.12.0 or later it also [cuts words you choose](#cut-chosen-words). Older copies cannot cut chosen words. It cannot trim to a set time, add captions to the picture or read other languages.

## Pick the steps from the goal

| They want | Steps |
| --- | --- |
| A tighter video | `edit-video` |
| A false start, repeat or sentence gone | [Two `edit-video` calls](#cut-chosen-words) |
| A tighter video with matching subtitles or a transcript | `edit-video,transcribe` |
| Subtitles or a transcript, video unchanged | `transcribe` |

Add a step only when the goal needs it. For one file, use the single calls below. For several files or a folder, use one [batch](#many-videos).

## Check this computer first

- The local video command is available in npm 0.8.0 and later. Look for a local `edit_video` tool with an `inputPath` argument, or run `tooldrawer schema edit-video`. If both are missing, offer the browser link.
- **Google Chrome** must support H.264 and AAC encoding. Use a Mac or Windows computer. Chrome runs in the background without a window. The output is re-encoded and large or HDR videos may be resized or converted to standard color.
- **The first run** downloads about 580 MB of model files. Say so before you start. Run `tooldrawer cache prepare edit-video` before the first MCP call, because many clients stop waiting before a download that size ends. The video is not uploaded.
- **ffmpeg** is needed only to transcribe the MP4 afterward.

## One video with the local MCP tools

1. Call `edit_video` with `{"inputPath":"/full/path/talk.mp4","outputPath":"/full/path/talk-edited.mp4"}`. Without `outputPath` it saves `talk-edited.mp4` beside the original. Set `removeFillers` or `shortenPauses` to false to skip one of them.
2. Read `path` from the result. That is the saved video. Pass that exact value on. Do not rebuild it from the input name.
3. For subtitles, call `transcribe` with that `path` as `inputPath` and an `outputPath` ending in `.srt`.

A saved file returns a short receipt. If a saved transcript comes back in full, that is an older version. Pass `"full":true` only when you need every field here and the tool's schema lists it.

If the client stops waiting, `edit_video` starts over on the next call. Check whether the output file was saved first, or use the command below.

## One video from a terminal

Use the chosen file and save to a fresh path. Prefer the installed command if it lists `edit-video`. The shell example needs Node.js 20.12 or later, npm and a fresh output directory. In a ToolDrawer source checkout, run `npm run build:video-cli` once and change the `td` line to run `node /path/to/repo/packages/tooldrawer/bin/tooldrawer.mjs "$@"`. Set `SUBTITLES=yes` only when they were asked for.

```sh
set -eu
video=talk.mp4
td() { if command -v tooldrawer >/dev/null; then tooldrawer "$@"; else npx -y tooldrawer@latest "$@"; fi; }
td schema edit-video > /dev/null || { echo "This version has no video command." >&2; exit 4; }
if [ "${SUBTITLES:-no}" = yes ]; then
  command -v ffmpeg > /dev/null || { echo "Subtitles need ffmpeg." >&2; exit 4; }
fi
mkdir result
td edit-video "$video" -o result/edited.mp4 --json > result/edit.json
if [ "${SUBTITLES:-no}" = yes ]; then
  edited=$(node -p 'JSON.parse(require("node:fs").readFileSync("result/edit.json", "utf8")).path')
  td transcribe "$edited" --format srt -o result/edited.srt --json > result/subtitles.json
fi
```

`--keep-fillers` only shortens pauses. `--keep-pauses` only cuts fillers.

## Cut chosen words

Check for a `cuts` argument on the local `edit_video`, or `--cut` in `tooldrawer edit-video --help`. If it is missing, offer the browser link.

1. Call `edit_video` with `{"inputPath":"/full/path/talk.mp4","analyzeOnly":true}`, or run `tooldrawer edit-video talk.mp4 --analyze-only`. It saves no video. The transcript has a number on every word and long pause, such as `20:Um,(filler) 21:sorry, 22:let 23:me 24:start 25:over. 26:(0.5s pause)`.
2. Choose the numbers to remove. For a false start, cut the abandoned words and any “let me start over”, and keep the last full take. If two takes differ in meaning, ask which one to keep.
3. Call `edit_video` again with `"cuts":[{"from":20,"to":26}]` and an `outputPath`, or add `--cut 20-26` for each range. Fillers and long pauses go too unless `removeFillers` and `shortenPauses` are false.
4. Read `chosenCuts` in the result. It repeats the words each range removed. If one is wrong, call again with a new `outputPath`. Every call starts from the original, so send every cut you want and leave out the ones to put back.

Tell the person which words you removed.

## If they also want it vertical

For burned-in captions, check for local `add_captions` in the installed tool list. Apply it after cuts and reframing. Pass the saved MP4 path as `inputPath`. For split scenes use a full Reframe Video JSON result saved as `layoutPath`. Review the words and check that captions leave faces visible. For separate subtitles use `transcribe`.

Cut the words first. Then pass the edit's `path` to the local `reframe_video` tool as `inputPath`, or run `tooldrawer reframe-video result/edited.mp4 -o result/vertical.mp4 --json`. It saves a 9:16 MP4 (up to 1080x1920) that follows whoever is speaking. It needs 0.9.0 or later, the same Chrome and about 23 MB more on first use. `tooldrawer schema reframe-video` fails in older versions. Then link to [Reframe Video](https://tooldrawer.app/reframe-video). The choice of speaker can be wrong, so ask the person to watch the result.

## Many videos

Batch needs 0.9.0 or later. Look for a local `run_batch` tool, or check that `tooldrawer batch --help` exits 0. By default batch cuts fillers and pauses. To preserve pauses, check for `--keep-pauses` in batch help or `keepPauses` in the MCP schema. If missing, use the single-video commands.

- **MCP:** `run_batch` with `{"inputs":["/full/path/recordings"],"steps":["edit-video","transcribe"],"outputDir":"/full/path/finished","format":"srt"}`. Steps use the command names.
- **Terminal, best for long runs:**

```sh
tooldrawer batch recordings/ --steps edit-video,transcribe -o finished --format srt --json
```

Where `tooldrawer` is missing or an old copy lacks a command, use `npx -y tooldrawer@latest` in its place.

Leave out `transcribe` and the format when nobody asked for text. Use an output folder that is not an input folder.

The reply has `total`, `succeeded`, `failed`, `skipped`, `manifestPath` and `outputDir`. If it stops, times out or reports failures, fix the cause and repeat the same command or call with the same folder. It checks finished files, skips them and retries the rest. Look up only the failed files in the manifest. Do not read every transcript.

**No batch?** Run the single-video steps for each file with its own output name. Keep a list of what finished, continue past a failure and retry only that file.

## Check the result

- For a batch, `succeeded` plus `failed` should equal `total`. `skipped` counts successes already done by an earlier run. Subfolders are not searched, so check that `total` matches the files they meant. Name each failed file. Then spot-check a few results as below.
- Compare `originalDurationSec`, `durationSec` and `removedSec`. If `fillerCuts` and `pauseCuts` are both 0, nothing was cut and the new file is a copy. Say that.
- `held` (single runs) counts possible cuts left in because they looked risky. Offer the browser editor if the person wants to decide on those.
- Ask the person to play the new video and listen across the cuts. The counts do not prove a cut sounds right.
- Make subtitles from the edited video, never the original, or they drift after the first cut. Check names, numbers and the last cue. The SRT is a separate file.

The originals do not change. If result already exists, choose a fresh destination. Reuse a batch folder only to resume that batch. Report the saved paths, what was cut and any checks that still need a person.
