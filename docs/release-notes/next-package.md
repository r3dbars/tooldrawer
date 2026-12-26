# ToolDrawer (next)

- **Installed skill prefers MCP.** `tooldrawer install` writes a compact personal skill whose description names all 11 local jobs and the jobs this catalog does not do. When the local server is connected, agents should call the matching MCP tool on the file they already have instead of writing ffmpeg scripts. Codex, Gemini CLI and Cursor also get a copy in each host's own skills folder, plus the shared `~/.agents` guide.

- **iPhone HEIC photos in Background Remover and Image Upscaler.** The website uses the browser's own decoder first (Safari on iPhone and Mac, no extra download). If that fails, it parses the HEIF file and decodes HEVC through WebCodecs using the OS codec. The CLI and local MCP do the same parse and hand the HEVC bitstream to ffmpeg. PNG exports strip location metadata. A browser without HEVC says to open the page in Safari or export JPEG. Convert-HEIC-to-JPG stays out of scope.

# ToolDrawer 0.9.0

## Moving from 0.8.1

- **Make a wide video vertical.** `reframe-video` and the local MCP call `reframe_video` follow the speaker, stack two people or keep the whole frame in a vertical MP4. Use `--analyze-only` to review the sections before exporting. The two video commands need Google Chrome on the computer.
- **Run a folder through several steps.** `batch` and `run_batch` can clean recordings and produce subtitles in one pass. Run the same job again to retry failed files. The manifest lists each result, and the first failure includes its input path so you can tell identical filenames apart. When some files succeed, the command exits `5` (`batch_incomplete`); when none do, it exits `1` (`batch_failed`). Pass `--fail-fast` to stop after the first failure.
- **Update scripts that read saved results.** A command with `--json` and an output file now gives a short receipt. Read the saved file or request the full response with `--full`. Local MCP callers can set `full` to `true`. Look at `composition` in the JSON tool list or schema to see which formats can pass between tools.
- **Update scripts that read the tool list or errors.** `list --json` is now a short index, with `inputSummary` and `outputSummary`. In Node.js, `LOCAL_TOOLS` uses the same two names. `schema` lists each option once under `input` and `output`, and its `tools` is a list. `jsonSchema` is gone from both. A failed local MCP call carries the same `error` as the command: code, message, next step and exit code.
- **Options that did nothing now stop with exit code `2`.** `clean-audio --keep-ms` and `--min-ms` need `--shorten-pauses`. `reframe-video --mode fit` makes no analysis, so it refuses `--analysis-out`.
- **Check the cut and the timing.** The hosted editor is called Remove Fillers & Pauses. The command stays `edit-video` and makes automatic cuts only. Long silences split local subtitle cues even without punctuation. Word timing is estimated, so play the saved subtitles with the recording.
- **Wait for file copies to finish.** The audio reader now rejects incomplete WAV sound data when the header gives a known length. A recording in another format may still play as a shorter file.
- **Install or update.** The installer keeps existing tool limits and respects custom Copilot and Gemini configuration folders. The main ToolDrawer skill now installs alongside the eight focused skills.

See the [command reference](../agent-cli.md) for the full list, limits and examples. Add Captions opens in the browser or in a supported chat panel. Local transcription can save separate SRT and VTT files.

## Earlier changes for people upgrading from 0.6.0

### Breaking changes

- **Five commands are gone:** `ocr`, `redact`, `convert-image`, `image-info` and `youtube`. Their MCP tools (`ocr`, `redact`, `convert_image`, `image_info`, `youtube_transcript`) and Node.js exports (`extractText`, `redact`, `convertImage`, `imageInfo`, `youtubeTranscript`) are gone too. The 0.6.0 release keeps them: `npx -y tooldrawer@0.6.0 ocr scan.png`. The new release prints that command when you use an old name.
- **Existing files are safe by default.** 0.6.0 replaced an output file without asking. A command now stops with exit code `2` unless you pass `--overwrite` (MCP: `overwrite: true`). It never writes over its own input.
- **Node.js 20.12 or newer is required.** Earlier Node 20 releases cannot decode the compact voice model and downloaded a second, larger one. An older Node now gets one line naming the version it needs, with exit code `4`.
- **`cutout --bg dark` is now `#222222`,** the same as the website. It was `#111216`. Pass `--bg "#111216"` to keep the old color.
- **Some voice descriptions pick another voice.** `bright` is now Nova (was Sky), `deep` and `low` are Michael (was Adam), `crisp` is Adam (was George) and `clear` is Emma (was Nova). These are the website's labels. Voice IDs and names are unchanged. In Node.js, entries in `VOICES` have `tone` and no longer have `aliases`.
- **A saved transcript follows its file name.** `.srt`, `.vtt` and `.json` pick that format. `.txt`, `.md` or a name without a file type is plain text. A format you pass wins. Another type, such as `.docx`, always stops with exit code `2`. Over MCP and in Node.js the default was JSON whatever the name.
- **Output files must have the right type.** `speak -o talk.mp3` used to write a WAV under that name. It now stops with exit code `2` and names `talk.wav`. This applies to `speak`, `clean-audio` (WAV) and `cutout` (PNG), as it did to `upscale`. A path without a file type gets the right one.
- **`segments` are now subtitle cues** of at most 84 characters and 7 seconds. Each was a whole chunk of up to 25 seconds.

### New

- **`tooldrawer install`** adds the local MCP server to Claude Code, Codex, Gemini CLI, Cursor, VS Code and Claude Desktop. It shows each change, asks first, keeps your other servers and starts the server once to check it. An older ToolDrawer entry is updated and keeps its environment. Use `--dry-run` to only look.
- **MCP progress.** Clients that ask for progress hear from a running call about once a second, including during the first model download.
- **Interrupted jobs continue over MCP.** Some clients give up on a call after 60 seconds. `speak` and `transcribe` now report how far they are, and the same call again picks up from the finished part for 10 minutes. It lives in memory only.
- **The MCP server gives memory back.** Models run in a child process that ends after 2 idle minutes. A crash there no longer takes the server down.
- **`speak` names words it cannot read.** The voice reads English. Words in another script used to be dropped without a word. Now `warning` lists them.
- **Speech is faster on Apple silicon Macs,** about three times on the M5 Max we measured. The model is the same download. Its slowest step now runs in float, and it uses up to 8 threads. A one-minute voiceover now peaks at about 1.2 GB of memory, up from 1.05 GB. Linux and Windows run as before.
- **`doctor` compares your copy with npm** and says when a global install is holding you on an old release.
- **Recordings up to 12 hours** work in `transcribe` and `clean-audio`, in any format ffmpeg reads. Compressed files used to fail after about 70 and 23 minutes.
- **Interrupted model downloads continue.** Cancel a first run, or let an MCP client time out, and the next call picks up where it stopped. The whole file is still checked against its pinned hash.
- **A second source for models.** If `models.tooldrawer.app` is down, the CLI and the local server get the pinned file from Hugging Face. Image Upscaler already came from there and has no second source.
- **`~/` and `file://` paths** work for input and output files, and `--json` and `--quiet` work before the command.

### Fixed

- **Speech after a few seconds of room noise is no longer missed.** Such a recording could return an empty transcript. The website had the same fault and the same fix.
- **A killed first run no longer blocks the next one for up to 90 seconds.** On the same computer the wait is now about 2 seconds, and a command that waits for another download says so.
- **A full or read-only model cache** no longer stops a tool or downloads larger copies. The model is used from memory with a warning that says what to change.
- **Speech no longer pauses in the middle of a sentence** of up to 220 characters. Each sentence is voiced on its own, as on the website, so a long script runs a little longer.
- **SRT and WebVTT files have readable cues** instead of one block of text per chunk.
- **Compressed stereo recordings are no longer 3 dB too loud,** which could clip. WAV files are filtered before their sample rate is lowered, so hiss does not reach the transcript as false speech.
- **Installs no longer fetch the MCP SDK's dependencies from npm.** The SDK, zod and what they need come inside the package. The download is 3.6 MB, up from about 90 KB, and a new install makes about 90 fewer package lookups.
- A folder you cannot write to is reported before any model download.
- Image Upscaler says when a photo is HEIC, damaged, animated or a type it cannot read, and names the size of an image that is too large.
- Phone and voicemail WAV files (mu-law, A-law, ADPCM) work when ffmpeg is installed.
- Running `speak` twice with the same words and no `-o` returns the file already there. It used to do the work and then fail.
- `cache prepare` shows its downloads.
- `clean_audio` accepts `offline` over MCP. A saved transcript returns `path`, like the other tools, and still returns `outputPath`.
- Calling a hosted or older tool name on the local server names the right call.
