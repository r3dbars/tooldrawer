# Next `tooldrawer` package release (draft)

Draft notes for the npm release after 0.6.0. The version is not set. Some changes break scripts, so a minor bump fits. It covers the package and speech work. Changes merged from other branches may need their own lines before publishing.

## Breaking changes

- **Five commands are gone:** `ocr`, `redact`, `convert-image`, `image-info` and `youtube`. Their MCP tools (`ocr`, `redact`, `convert_image`, `image_info`, `youtube_transcript`) and Node.js exports (`extractText`, `redact`, `convertImage`, `imageInfo`, `youtubeTranscript`) are gone too. The 0.6.0 release keeps them: `npx -y tooldrawer@0.6.0 ocr scan.png`. The new release prints that command when you use an old name.
- **Existing files are safe by default.** 0.6.0 replaced an output file without asking. A command now stops with exit code `2` unless you pass `--overwrite` (MCP: `overwrite: true`). It never writes over its own input.
- **Node.js 20.12 or newer is required.** Earlier Node 20 releases cannot decode the compact voice model and downloaded a second, larger one. An older Node now gets one line naming the version it needs, with exit code `4`.
- **`cutout --bg dark` is now `#222222`,** the same as the website. It was `#111216`. Pass `--bg "#111216"` to keep the old color.
- **Some voice descriptions pick another voice.** `bright` is now Nova (was Sky), `deep` and `low` are Michael (was Adam), `crisp` is Adam (was George) and `clear` is Emma (was Nova). These are the website's labels. Voice IDs and names are unchanged. In Node.js, entries in `VOICES` have `tone` and no longer have `aliases`.
- **A saved transcript follows its file name.** `.srt`, `.vtt` and `.json` pick that format and anything else is plain text, unless you pass a format. Over MCP and in Node.js the default was JSON whatever the name.
- **Output files must have the right type.** `speak -o talk.mp3` used to write a WAV under that name. It now stops with exit code `2` and names `talk.wav`. This applies to `speak`, `clean-audio` (WAV) and `cutout` (PNG), as it did to `upscale`. A path without a file type gets the right one.
- **`segments` are now subtitle cues** of at most 84 characters and 7 seconds. Each was a whole chunk of up to 25 seconds.

## New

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

## Fixed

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

## Before publishing

1. Set the version in `package.json`, `server.json` (twice) and `packages/tooldrawer/package.json`.
2. Run `npm ci --prefix packages/tooldrawer`, then `node scripts/verify-local-package.mjs --release`.
3. After publishing, update the text that describes 0.6.0 as the current package in [the CLI reference](../agent-cli.md#which-tools-are-installed).
