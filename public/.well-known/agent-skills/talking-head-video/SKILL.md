---
name: talking-head-video
description: Cut the ums and long pauses out of one English talking-head video on this computer, save a new MP4, and pass the saved file to the next step, such as matching SRT subtitles. Use for updates, lessons and interviews up to 30 minutes.
---

# Talking-Head Video

For advice, or to choose which words to cut, link to [Edit Video](https://tooldrawer.app/edit-video) in desktop Chrome. The hosted `edit_video` call only opens that editor in chat. It takes no file path and returns no video. The person picks the file there. A panel opening is only the first step.

The local tool makes one cleanup pass. It cuts filler words and shortens long pauses. It cannot cut a chosen sentence, trim to a set time, add captions to the picture or read other languages.

## Check this computer first

- **The tool:** some published versions of ToolDrawer have no video command, and the version number does not tell you. Look for a local `edit_video` tool with an `inputPath` argument, or run `tooldrawer schema edit-video`. If both are missing, offer the browser link.
- **Google Chrome** must support H.264 and AAC encoding. Use a Mac or Windows computer. Chrome runs in the background without a window. The output is re-encoded and large or HDR videos may be resized or converted to standard color.
- **The first run** downloads about 580 MB of model files. Say so before you start. Run `tooldrawer cache prepare edit-video` before the first MCP call, because many clients stop waiting before a download that size ends. The video is not uploaded.
- **ffmpeg** is needed only to transcribe the MP4 afterward.

## Use the local MCP tools

1. Call `edit_video` with `{"inputPath":"/full/path/talk.mp4","outputPath":"/full/path/talk-edited.mp4"}`. Without `outputPath` it saves `talk-edited.mp4` beside the original. Set `removeFillers` or `shortenPauses` to false to skip one of them.
2. Read `path` from the result. That is the saved video. Pass that exact value on. Do not rebuild it from the input name.
3. For subtitles, call `transcribe` with that `path` as `inputPath` and an `outputPath` ending in `.srt`.

If the client stops waiting, `edit_video` starts over on the next call. Check whether the output file was saved first, or use the command below.

## Or run it from a terminal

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

## If they also want it vertical

Cut the words first. Then pass the edit's `path` to the local `reframe_video` tool as `inputPath`, or run `tooldrawer reframe-video result/edited.mp4 -o result/vertical.mp4 --json`. It saves a 9:16 MP4 (up to 1080x1920) that follows whoever is speaking. It needs the same Chrome and about 23 MB more on first use. Some versions have no such command, and `tooldrawer schema reframe-video` fails there. Then link to [Reframe Video](https://tooldrawer.app/reframe-video). The choice of speaker can be wrong, so ask the person to watch the result.

## Check the result

- Compare `originalDurationSec`, `durationSec` and `removedSec`. If `fillerCuts` and `pauseCuts` are both 0, nothing was cut and the new file is a copy. Say that.
- `held` counts possible cuts left in because they looked risky. Offer the browser editor if the person wants to decide on those.
- Ask the person to play the new video and listen across the cuts. The counts do not prove a cut sounds right.
- Make subtitles from the edited video, never the original, or they drift after the first cut. Check names, numbers and the last cue. The SRT is a separate file.

The original does not change. If result already exists, choose a fresh destination. Report the saved paths, what was cut and any checks that still need a person.
