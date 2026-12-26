# ToolDrawer 0.11.2

## Moving from 0.11.1

npm 0.11.1 is the last published package. Private `dev` kept the 0.11.0 version string after that bump. This candidate takes the work merged on `dev` after 0.11.1 (including pull requests #174–#186) and numbers it 0.11.2. There are no new tools. The website, local CLI and local MCP server still expose the same eleven media tools plus `batch` / `run_batch`.

See the [command reference](../agent-cli.md) for flags, limits and examples.

### For agents and scripts

- **Start from a short tool list.** `tooldrawer list --json --index` returns each command name and a one-sentence summary. Add `--query "remove background noise"` and optionally `--limit 3` to narrow it. Then call `tooldrawer schema <cliName>` for options. The full `list --json` reply is unchanged. An older copy that lacks `--index` in `list --help` can still use `list --json`.
- **Empty search limits are kept.** `list --query "" --limit 1` and the matching local `find_tool` call return one row, not the whole catalog.
- **A misspelled command still fails.** The hint names a live command when the typed name is a close, unambiguous edit of one. It no longer suggests a tool because the words “file”, “video” or “audio” appeared in the request.
- **Batch steps accept either spelling.** `run_batch` and `tooldrawer batch --steps` take CLI names (`clean-audio`) or MCP names (`clean_audio`). Output folders you pass are used as written.
- **`--output` matches `--out`.** `identify-speakers` and `remove-music` accept either flag. `--words` is an alias for `--transcript`. `--format text` means `txt`.
- **Search says when the job cannot finish.** Website search and hosted `find_tool` still transcribe an MP3 and still make a transparent PNG from a JPEG. Asking for a PDF transcript, a WebP cutout, or to add noise, pauses or filler words now returns an explanation and related tools instead of opening a neighbour. Local two-stage `run_tool` stays inside the tools `find_tool` selected.

### Video, captions and speakers

- **Imported subtitles keep their names and turns.** Named SRT cues, comparisons and speaker changes inside a phrase survive when word timings are incomplete. Contradictory transcripts are rejected. Speaker sidecar files stay separate from ordinary subtitles in a batch.
- **Caption timing holds at the edges.** Consecutive cues that touch no longer flash a blank frame. Punctuation that reaches the timed-word limit is kept. Previews that sit entirely after the audio still show the words. Early captions draw over black until the first picture.
- **Saved clips start on a real frame.** Find Video Moments exports and thumbnails use the first picture and keep speech across edit-list seeks. Native Reframe Video keeps first-picture timing, validates a saved plan before copy, and can show both people for a brief closing reply when speech resumes and the second face takes the lead.
- **M4V files keep their clocks.** Transcription of M4V video follows the media timeline, including delayed audio tracks. Compact CLI summaries list video inputs and M4V.

### Files, cancellation and small screens

- **A failed or cancelled save does not replace an existing file.** Grouped Remove Background Music stems, video exports and retries leave the previous output in place when the new write does not finish.
- **A batch you run again skips finished files.** Completed steps stay in the manifest. Literal input paths over local MCP are not rewritten.
- **Cancel stops the work.** Local MCP progress ends on cancellation and a late success is rejected. Short-phone Voice download Cancel stays hittable. Text to Speech Retry stays under the finger when voices finish loading. Choosing the same file again refreshes the picker.
- **Image Upscaler controls stay put** on a 320-pixel-wide phone while the model downloads. Related guide links work when JavaScript is off.
- **A damaged model download can be repaired.** Clearing the offline cache no longer comes back from a late save. Idle workers and discarded previews are released.
- **Reports do not carry filenames or free-text errors.** Local troubleshooting is unchanged.

### Coming from 0.11.0

0.11.1 on npm is the 0.11.0 three-tool media release plus offline video and codec fixes: FFmpeg codec checks before a native video job, software H.264 when it is the repeatable encoder, and Chrome still used when it can save MP4. Upgrade through 0.11.1 with `npx -y tooldrawer@latest` if a global install is pinning an older copy. `tooldrawer doctor` compares your copy with npm.

### Still true from earlier releases

- **Five commands ended in 0.6.0:** `ocr`, `redact`, `convert-image`, `image-info` and `youtube`. The matching MCP tools and Node.js exports went with them. `npx -y tooldrawer@0.6.0 ocr scan.png` still runs that release. A current copy prints that command when you use an old name.
- **Existing files are safe by default.** A command stops with exit code `2` unless you pass `--overwrite` (MCP: `overwrite: true`). It never writes over its own input.
- **Node.js 20.12 or newer is required.** An older Node gets one line naming the version it needs, with exit code `4`.
- **Reframe Video and `batch` need 0.9.0 or later. Add Captions needs 0.10.0 or later.** `tooldrawer schema reframe-video` and `tooldrawer batch --help` fail on an older copy.
- **`--json` with an output file is a short receipt** unless you pass `--full` (MCP: `full: true`).
- **Options that do nothing stop with exit code `2`.** `clean-audio --keep-ms` and `--min-ms` need `--shorten-pauses`. `reframe-video --mode fit` refuses `--analysis-out`.
