# ToolDrawer for Node.js

Make a WAV from a sentence, turn a recording into subtitles, reduce background noise, edit a photo or clean up a talking-head video. Run a command in your terminal or let a local MCP client call it. You need Node.js 20.12 or newer. ToolDrawer needs no account or API key.

## Make a recording and check it

Start in an empty folder. The first command downloads the package and a voice model.

```sh
npx -y --ignore-scripts tooldrawer@latest speak "The red kite sailed over the dunes." -o kite.wav --json
```

Only continue if the command returns `ok: true` and saves the new WAV. Run this in the same folder. The first transcription downloads a second model.

```sh
npx -y --ignore-scripts tooldrawer@latest transcribe kite.wav --format srt -o kite.srt --json
```

Play `kite.wav` and open `kite.srt` as text. Check all seven words, the punctuation and the cue times.

While connected, run both lines to save the package and the two models.

```sh
npx -y --ignore-scripts tooldrawer@latest cache prepare speak --voice af_heart
npx -y --ignore-scripts tooldrawer@latest cache prepare transcribe
```

To stay offline, add `--offline` just after `npx` for npm and again at the end of each command for ToolDrawer. If npm reports `ENOTCACHED`, reconnect and run both preparation lines. If only the transcription model is missing, keep the WAV, prepare `transcribe` and repeat just the subtitle command.

When you launch the installer through `npx --offline`, the server check uses the same npm cache offline. The client needs access to that cache when it starts the server. Its own startup settings still apply. If the check reports `ENOTCACHED` after saving setup, run `npx -y --ignore-scripts tooldrawer@latest --version` when connected and repeat setup.

## Make a PNG offline

In a new project folder, install once while connected. For photos, prepare the model before disconnecting.

```sh
npm install --ignore-scripts tooldrawer
./node_modules/.bin/tooldrawer cache prepare cutout
```

A local package tarball still needs npm dependencies. If you already have them cached, you can install with `npm install --offline --ignore-scripts ./tooldrawer.tgz` using the actual tarball name. If npm reports `ENOTCACHED`, finish the install while connected. ToolDrawer’s model cache is separate.

For a logo with a closed outline on a solid background and matching corners, skip model preparation. Run the installed command directly to avoid an npm lookup.

```sh
./node_modules/.bin/tooldrawer cutout logo.png --solid-background --offline -o sticker.png
```

Open `sticker.png` over a dark background. The outside should be transparent and the enclosed colors should stay intact. For a photo, omit `--solid-background` and use the prepared model.

## Pick a command

This package includes eleven local tools. Running the example through `npx` leaves your shell's PATH unchanged. If your shell cannot find `tooldrawer`, replace it in the examples below with `npx -y --ignore-scripts tooldrawer@latest`.

Run `tooldrawer list` to see which commands your installation has. For inputs, outputs and examples, run `tooldrawer schema` followed by a command name, such as `tooldrawer schema add-captions`. To work through a folder, use [`batch`](#run-the-same-steps-on-many-files).

If you have an older installation, `edit-video` needs 0.8.0 or later, `reframe-video` needs 0.9.0 or later and `add-captions` needs 0.10.0 or later. Version 0.11.0 adds `find-moments`, `identify-speakers` and `remove-music`. For commands removed after 0.6.0 (`ocr`, `redact`, `convert-image`, `image-info` and `youtube`), run the old command with ToolDrawer, such as `tooldrawer ocr`, to see how to use that release.

| CLI command | MCP tool | Model | First-run download |
| --- | --- | --- | --- |
| `speak` | `speak` | Kokoro-82M (quantized ONNX) | ~35 MB compact or ~92 MB with `--no-compact`, plus ~0.5 MB/voice |
| `transcribe` | `transcribe` | Moonshine Tiny or Cohere Transcribe 2 Nano for word timing | ~21 MB by default or ~547 MB with `--word-timestamps` |
| `cutout` | `cutout` | OR-MBG (quantized ONNX) | ~30 MB or none with `--solid-background` |
| `clean-audio` | `clean_audio` | RNNoise (WASM, bundled) | 0 MB |
| `upscale` | `upscale` | Real-ESRGAN General x4v3 (ONNX) | 4.9 MB |
| `edit-video` | `edit_video` | Cohere Transcribe 2 Nano (Q4 ONNX) and Clarity Filler Detector | ~580 MB |
| `add-captions` | `add_captions` | Cohere Transcribe 2 Nano locally | ~547 MB shared with edit-video, or none with supplied timings |
| `reframe-video` | `reframe_video` | LR-ASD, LeanScene, YuNet, D-FINE Nano and Silero VAD (ONNX) | ~23 MB for speaker tracking |
| `find-moments` | `find_moments` | TinyCLIP-ViT-40M-32 (quantized ONNX) | ~89 MB |
| `identify-speakers` | `identify_speakers` | Nemotron-3-Diarization (Q4 ONNX) | ~83 MB |
| `remove-music` | `remove_music` | SCNet (ONNX) | ~43 MB |

Use mono or stereo PCM WAV for audio without a separate decoder. Install FFmpeg for other formats, including compressed WAV, and for `find-moments`. Install ffprobe alongside FFmpeg for video work. Standard transcription and audio cleanup accept recordings up to 12 hours. Word timing accepts up to 30 minutes.

On Linux x64, install with `--ignore-scripts` to skip a 205 MB CUDA download. The tools run on CPU.

```sh
npx -y tooldrawer speak --text-file script.txt -v Heart -o narration.wav
npx -y tooldrawer clean-audio noisy.wav -o clean.wav
npx -y tooldrawer cutout product.jpg --bg transparent -o subject.png
npx -y tooldrawer upscale small.png -o enlarged.png
tooldrawer find-moments demo.mp4 -q "whiteboard diagram" --top 5 --json
tooldrawer identify-speakers interview.wav --speakers "Host,Guest" -o speakers.json --json
tooldrawer remove-music vlog.mp4 -o vlog-voice.mp4 --json
```

For `find-moments`, omit the query and image to get automatic highlights. Use `--export-clips clips/` for MP4 clips or `--thumbnails frames/` for JPEGs. A saved JSON file includes chapters. Add `--full` for separate lists per query.

`identify-speakers` saves JSON by default. Use `--format srt`, `--format vtt` or `--format txt` to change it. `remove-music` keeps the video stream by default. Use a `.wav` output path or `--audio-only` for audio alone. With `--stem both`, the receipt also identifies the separate music WAV as `musicPath`.

Use a new output name for each take. Add `--json` for scripts. Read the result on stdout and progress on stderr. `--quiet` hides progress.

### JSON replies for saved files

With `--json`, a saved file returns a short receipt: its `path`, size, SHA-256 and useful counts. The transcript stays in the file. Add `--full` to get every field, or `full: true` in an MCP call. If you don't save a transcript, the reply still includes all of it.

```sh
tooldrawer transcribe meeting.wav -o meeting.srt --json
tooldrawer transcribe meeting.wav -o meeting-full.srt --json --full
```

**Upgrading a script:** releases before 0.9.0 always return every field. If your script saves a transcript and reads `text`, `segments`, `srt` or `vtt` from the reply, upgrade and add `--full`. MCP callers add `full: true`. Older releases reject `--full`, so look for it in `npx -y tooldrawer transcribe --help` first. The [Node.js functions](#call-it-from-nodejs) return tool-specific results. Pass `full: true` to `addCaptions` for timed words and SRT or to `findMoments` for chapters and per-query lists.

### Find tools that fit together

`tooldrawer list --json` describes every tool. `tooldrawer schema edit-video --json` describes one. In 0.9.0 or later, each has a `composition` object:

- `accepts` and `produces` list file extensions.
- `purpose` says what the tool does.
- `next` suggests a tool that can open the result, and why you'd use it.

Check the limits in `purpose` too. A matching extension doesn't mean the file is short or small enough.

For a full example of each output, error codes, cache settings and Docker, see the [CLI reference](https://github.com/r3dbars/tooldrawer/blob/main/docs/agent-cli.md).

## Caption a video without Chrome

By default, `add-captions` tries Chrome first. FFmpeg can take over if Chrome cannot start or encode MP4. Previews and dry runs require FFmpeg and ffprobe.

To skip Chrome, install FFmpeg with libx264 and AAC plus ffprobe. Check `checks.video.native.captions` in `tooldrawer doctor --offline --json`. Run `TOOLDRAWER_VIDEO_ENGINE=ffmpeg tooldrawer add-captions in.mp4 -o out.mp4 --json` in a POSIX shell.

For a review pass, use a video at least 15 seconds long. Edit the words in `words.json` after the first command. The second command makes a five-second preview starting ten seconds in. Check it before running the last command.

```sh
tooldrawer transcribe in.mp4 --word-timestamps -o words.json --json
tooldrawer add-captions in.mp4 --transcript words.json --preview-start 10 --preview-duration 5 -o sample.mp4
TOOLDRAWER_VIDEO_ENGINE=ffmpeg tooldrawer add-captions in.mp4 --transcript words.json --style highlight --color gold -o out.mp4 --json
```

The local MCP tools use `wordTimestamps: true` on `transcribe` and `wordsPath` on `add_captions`. Both run on your device. English word timing downloads about 547 MB once and accepts up to 30 minutes. Recognized words are cached locally by default. Pass `--no-cache` or MCP `cache: false` to skip reading and saving them. A supplied transcript needs no model. For split-screen footage, pass the full reframe JSON with `--layout-file`. See `tooldrawer capabilities --json` for options.

## Clean up a video

`edit-video` cuts filler words and shortens long pauses in an English video of someone talking, up to 30 minutes long. It saves a new MP4 and leaves the original alone. By default it tries Google Chrome with H.264 and AAC encoding in the background. If Chrome cannot start or encode MP4, FFmpeg with libx264 and AAC plus ffprobe can handle clips up to 5 minutes and 4,096 pixels per side. Longer videos need Chrome. Large or HDR files may be resized or converted to standard color when re-encoded.

Run `npx -y tooldrawer list` first. If `edit-video` is missing, your release doesn't include it. Try `npx -y tooldrawer@latest` in place of `tooldrawer` in the examples below. You can [run it from a source checkout](https://github.com/r3dbars/tooldrawer/blob/main/docs/agent-cli.md#edit-video-from-a-source-checkout) or use the [browser editor](https://tooldrawer.app/edit-video). These lines work once `tooldrawer` on your computer lists it:

```sh
tooldrawer edit-video update.mp4 -o update-edited.mp4 --json
tooldrawer transcribe update-edited.mp4 -o update-edited.srt --json
```

Play `update-edited.mp4` to check the cuts. The second line makes a separate subtitle file timed to the edit. It needs ffmpeg to read the MP4. No captions are added to the picture. In an MCP client, pass the `path` that `edit_video` returns to `transcribe` as `inputPath`.

To cut a false start or any other words, list them first, then pass their numbers. This needs 0.12.0 or later:

```sh
tooldrawer edit-video update.mp4 --analyze-only
tooldrawer edit-video update.mp4 --cut 12-16 --cut 40 -o update-edited.mp4 --json
```

`--analyze-only` prints a transcript with a number on every word and long pause. In an MCP client use `analyzeOnly: true`, then `cuts: [{ "from": 12, "to": 16 }]`. Every run edits the original, so pass all the cuts you want each time. Leave one out to put those words back. The word list is saved on your computer, and `tooldrawer cache clear` removes it. You can also click the words in the [browser editor](https://tooldrawer.app/edit-video).

Fillers and long pauses go too unless you say otherwise. Add `--keep-fillers` to only shorten pauses, or `--keep-pauses` to only cut fillers. Without `-o`, the file is `<name>-edited.mp4` beside the original. It won't replace an existing file unless you add `--overwrite`.

## Make a wide video vertical

`reframe-video` crops a wide video up to 30 minutes long to a vertical 9:16 MP4 (up to 1080x1920). It follows whoever is speaking and leaves the original alone. It uses desktop Google Chrome by default to match the website, and falls back to FFmpeg (libx264 and AAC) and ffprobe for browser-free speaker tracking, split screens and scene overrides (or set `TOOLDRAWER_VIDEO_ENGINE=ffmpeg`). The first analysis downloads about 23 MB of verified models. Use `--analyze-only --json` to review the plan or `--mode fit` to skip tracking. `npx -y tooldrawer list` shows whether your release has it. If not, use the [browser tool](https://tooldrawer.app/reframe-video).

```sh
tooldrawer reframe-video interview.mp4 -o interview-vertical.mp4 --json
```

Add `--mode split` to stack two people, or `--mode fit` to keep the whole picture over a blurred copy. A 720p video saves at 720x1280. To cut words as well, run `edit-video` first and reframe its result. The choice of speaker can be wrong, so watch the MP4 before you share it.

## Run the same steps on many files

`batch` takes files, folders or both. Each step opens the file the last one saved. It needs 0.9.0 or later. Run `npx -y tooldrawer batch --help` first. If the command is unknown, your release doesn't include it. Try `npx -y tooldrawer@latest` in place of `tooldrawer` below.

```sh
tooldrawer batch recordings/ extra.mp4 --steps edit-video,transcribe -o finished --format srt --json
```

This edits each video and makes subtitles that match the edit. It has the same [Chrome and ffmpeg needs](#clean-up-a-video) as the single commands. `--format` sets the final transcript to `text`, `srt`, `vtt` or `json`. Folders are read one level deep, and the output folder can't be one of the input folders.

**To check a batch first**, add `--dry-run` or pass `dryRun: true` to local MCP. The preview works offline, writes nothing and identifies files by number without exposing paths. Check `blocked` for file problems and `readiness.tools` for missing models or runtime fixes. It checks only the steps still needed, including your chosen voice. Shared downloads count once. A preview can succeed even when files are blocked or tools need attention. Remove the preview flag to run. Add `--offline` or `offline: true` to prevent downloads during the run.

**To resume or retry, run the same command again.** Finished files are skipped. Failed and unfinished files run again. Name existing input paths. An unreadable recording fails on its own. Check `omitted` for counts of unsupported files and subfolders left out of a folder scan. Hidden entries are ignored. If a final result still verifies, a discarded intermediate file stays deleted.

Set one option for the whole folder with `--voice Emma`, `--width 720`, `--keep-pauses` or `--solid-background` when the matching step is in the job. The MCP fields are `voice`, `width`, `keepPauses` and `solidBackground`. The solid background option removes the outer color around a closed outline with matching corners. Use ordinary cutout for photos.

New subtitles share the preceding media filename. For short scripts, `speak,transcribe` uses the verified script for subtitle text and the narration for timing. Check longer recordings and any voice warnings against the script. If a batch fails, check `firstFailure` and the manifest before retrying.

The reply stays small for any number of files:

```json
{
  "ok": true,
  "total": 100,
  "succeeded": 100,
  "failed": 0,
  "skipped": 40,
  "manifestPath": "/work/finished/tooldrawer-batch.json",
  "outputDir": "/work/finished"
}
```

`skipped` is part of `succeeded`. Here, 40 files were already done and 60 ran this time. The manifest at `manifestPath` lists each file's outputs or error. If any file fails, `ok` is `false`. The command exits `5` when some files succeeded and `1` when none did.

In an MCP client, call `run_batch`. `steps` takes CLI or MCP names, such as `clean-audio` or `clean_audio`. `format` and `offline` are optional. If the call times out, retry once with the same arguments. If no new files finish, raise the client timeout or run the equivalent CLI batch with the same destination.

```json
{
  "inputs": ["/work/recordings", "/work/extra.mp4"],
  "steps": ["edit-video", "transcribe"],
  "outputDir": "/work/finished",
  "format": "srt",
  "offline": false
}
```

Both interfaces can start with `speak` on UTF-8 `.txt` files.

## Stdio MCP server setup

Run this on the machine with the files:

```sh
npx -y --ignore-scripts tooldrawer@latest install
```

It finds Claude Code, Codex, Gemini CLI, Cursor, VS Code and Claude Desktop, shows each change and asks before making it. Then it starts the server once to check it. It saves a backup of any file it edits and keeps your other servers. Name one client to set up only that one, such as `npx -y --ignore-scripts tooldrawer@latest install cursor`. Add `--dry-run` to see the changes first. Scripts and agents need `--yes`.

To set up one separate profile from a local installation, run `tooldrawer install cursor --config ./mcp.json` or `tooldrawer install codex --config ./config.toml`. Review the preview and confirm, or use `--dry-run` to see it without writing. Scripts can use `--yes --json`. The installer checks this copy over stdio, skips app discovery and skills, and backs up the file before an edit. Keep this installation and Node in place because the client will use their full paths. See [supported profiles](https://github.com/r3dbars/tooldrawer/blob/dev/docs/agent-cli.md).

Since version 0.10.0, `tooldrawer install` also adds a short personal skill. Restart the agent and start a new conversation so it can discover the guide. The agent decides when to use it. Run the installer again to add it to an existing server setup or refresh an unmodified copy. Personal edits are kept. Use `--no-skill` for server setup alone. Installing the npm package by itself leaves agent settings untouched.

To update existing guides alone, preview with `tooldrawer install --refresh-skill --dry-run --json`. Remove `--dry-run --json` to confirm in a terminal. This backs up and refreshes only unedited installer copies, including guides shared by several agents. It leaves missing guides and client settings alone and starts no server.

Some agents use an image generator for edits unless you explicitly choose another tool. Attach a photo the agent can read locally, then ask “Use ToolDrawer locally to remove the background from this photo. Keep the original subject and save a transparent PNG.” Check the edges and any faces against the original. Installing the skill leaves the agent’s image editing defaults alone.

Check `skills[]` in the `install --dry-run --json` reply for the exact files your version will write. With default settings, versions 0.11.0 and 0.11.1 put the skill for Codex, Gemini CLI, Cursor and VS Code in `~/.agents/skills/tooldrawer/SKILL.md`. Versions 0.12.0 and later also write native copies under `~/.codex/skills`, `~/.gemini/skills` and `~/.cursor/skills` for the corresponding client. Cursor can sync its copy to Cloud Agents. Claude Code uses `~/.claude/skills/tooldrawer/SKILL.md`. Claude Desktop gets the MCP server only.

The installed guide and local MCP instructions tell agents to call local MCP tools on files they already have, and not to use ToolDrawer for PDFs, Office, translation, writing, GIFs, trim-to-time, compress, pitch-shift or generating images or music. To remove a guide, delete its installed file after checking for personal edits. Removing a shared guide affects all agents reading it.

You can also set up a client by hand. The client starts `npx -y --ignore-scripts --fetch-retries=0 tooldrawer@latest mcp`. Verify that the client lists the names in the MCP column. `run_batch` appears there too in 0.9.0 or later. If you want a panel where a person chooses the file, [use the hosted connector](https://tooldrawer.app/install).

[![Install in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/install-mcp?name=tooldrawer-local&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIi0taWdub3JlLXNjcmlwdHMiLCItLWZldGNoLXJldHJpZXM9MCIsInRvb2xkcmF3ZXJAbGF0ZXN0IiwibWNwIl19)
[![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_tooldrawer--local-0098FF?logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522tooldrawer-local%2522%252C%2522type%2522%253A%2522stdio%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522--ignore-scripts%2522%252C%2522--fetch-retries%253D0%2522%252C%2522tooldrawer%2540latest%2522%252C%2522mcp%2522%255D%257D)

Before adding a client by hand, run this once and wait for it to finish. It downloads about 160 MB, longer than many clients wait on a first start.

```sh
npx -y --ignore-scripts tooldrawer@latest --version
```

### Claude Code

```bash
claude mcp add --scope user tooldrawer-local -- npx -y --ignore-scripts --fetch-retries=0 tooldrawer@latest mcp
```

### Codex CLI

```bash
codex mcp add tooldrawer-local -- npx -y --ignore-scripts --fetch-retries=0 tooldrawer@latest mcp
```

### Gemini CLI

```bash
gemini mcp add -s user tooldrawer-local npx -y --ignore-scripts --fetch-retries=0 tooldrawer@latest mcp
```

**OpenClaw**

```sh
openclaw mcp add tooldrawer-local --command npx --arg -y --arg --ignore-scripts --arg --fetch-retries=0 --arg tooldrawer@latest --arg mcp --connect-timeout 60 --timeout 1800
openclaw mcp probe
```

This gives the server one minute to start and each job up to 30 minutes to finish. If OpenClaw is already configured, use `openclaw mcp configure tooldrawer-local --connect-timeout 60 --timeout 1800` to update both limits. Long recordings can still take longer on a busy machine.

Use absolute paths with any local MCP client. Relative paths start in the folder where the server launched. Switching projects in your editor may leave the server in the previous project.

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "tooldrawer-local": {
      "command": "npx",
      "args": ["-y", "--ignore-scripts", "--fetch-retries=0", "tooldrawer@latest", "mcp"]
    }
  }
}
```

### VS Code (`~/.copilot/mcp-config.json` or `.mcp.json`)

```json
{
  "mcpServers": {
    "tooldrawer-local": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "--ignore-scripts", "--fetch-retries=0", "tooldrawer@latest", "mcp"],
      "tools": ["*"]
    }
  }
}
```

### Claude Desktop (`claude_desktop_config.json`)

Open Settings → Developer → Edit Config, add this and restart Claude Desktop:

```json
{
  "mcpServers": {
    "tooldrawer-local": {
      "command": "npx",
      "args": ["-y", "--ignore-scripts", "--fetch-retries=0", "tooldrawer@latest", "mcp"]
    }
  }
}
```

Windsurf, Goose, LM Studio, Cline and Zed are listed on the [install page](https://tooldrawer.app/install) and in the [install links guide](https://github.com/r3dbars/tooldrawer/blob/main/docs/listings/install-links.md#links-by-client).

---

## Cache and privacy

ToolDrawer processes the input on your machine. An agent that calls a tool receives the result, which may include private text or a file path. Check your client’s sharing settings.

ToolDrawer verifies downloaded models against pinned hashes and stores them under `~/.cache/tooldrawer` by default. Set `TOOLDRAWER_CACHE_DIR` to use another folder. The speech server uses `~/Downloads/ToolDrawer` by default. Set `TD_SPEECH_DIR` to change it.

```sh
npx -y --ignore-scripts tooldrawer@latest cache prepare speak --voice af_heart
npx -y --ignore-scripts tooldrawer@latest cache prepare transcribe
npx --offline -y --ignore-scripts tooldrawer@latest cache status --json
npx --offline -y --ignore-scripts tooldrawer@latest doctor --offline
npx --offline -y --ignore-scripts tooldrawer@latest doctor --offline --json
```

`doctor --json` lists each of the 11 tools as `ready`, `needs-model-download`, `degraded` or `unavailable`, with a `fix`. `labels` is counts and fixed enums for diagnostics: it never includes a cache path or file name.

An MCP client may stop waiting while the first call downloads a model. Call again and the download continues where it stopped, or run `cache prepare` for each tool before the first call. The server sends progress about once a second to clients that ask for it.

For a private check, run `tooldrawer doctor --read-only --json` with the installed CLI or read `tooldrawer://doctor` from the local MCP server. Both use local files only, hide paths and skip writes, downloads and program launches. Check the selected tool’s `status` and `fix` before starting a batch. A successful check can still list unavailable tools.

Run the two preparation commands while connected. After that, `npx --offline` uses npm’s cached package. Add `--offline` to a command to stop it from fetching missing files. The separate `doctor --offline` flag skips checks of the model host, site and latest version on npm.

### Optional usage reports

For synthetic tests on this build, set `TOOLDRAWER_DIAGNOSTICS=audit`.
Reports carry the audit mark and a random run label. Set `TOOLDRAWER_QA_RUN`
to a valid QA label to join multiple commands. Audit and lab runs use a
separate `report-day-audit` file so they cannot affect normal return counts.
Offline mode and Do Not Track still suppress reports.

Reporting is off by default. Set `TOOLDRAWER_DIAGNOSTICS=1` for the CLI or
the local MCP server to send one anonymous summary per tool attempt to
`https://tooldrawer.app/api/local-events`. Remove the setting to stop.
`--offline`, MCP offline requests and `DO_NOT_TRACK=1` or `DO_NOT_TRACK=true` suppress reporting.
A job you stop with Ctrl-C reports `cancelled`, and an MCP call refused for its
arguments reports `invalid_input`. Neither includes what you typed.
Reports include the command, CLI or MCP, recognized MCP client family, OS,
package version, success, a fixed error code when a run fails (such as
`http_503` or `invalid_input`), a fixed reason when a model download fell
back to another path (such as `mirror_http_5xx`), which pinned model file,
weight variant and library version ran (fixed labels such as
`kokoro-82m-v1-0-onnx-1939ad2`, `q8` and `ort-node-1-31-1`), elapsed time, asset cache
hits, network attempts, downloaded bytes and download time, the CPU
architecture (`x64`, `arm64` or `other`), the Node.js and operating system
major versions, the step a failed run stopped in (such as `model_fetch` or
`model_session`), a random ID made fresh for each process so the reports
of one run or one MCP server session can be grouped, and a coarse
return band (`first`, `same_day`, `week`, `month`, `later`). For the band, reporting keeps only the
UTC day number of the last reported run in a `report-day` file in the cache
directory; delete it at any time. The process ID is never stored and is
different every time the package starts. They exclude arguments, file names,
contents, output, raw client names and persistent identifiers. The endpoint
receives the network address as part of the connection. Counts measure runs.
Test runners that also set `TOOLDRAWER_QA_RUN` to a ToolDrawer QA run id (ten lowercase
letters or digits, optionally `-` and a host label) send their reports marked
as audit traffic for that run, so they never count as usage.

ONNX Runtime, the library that runs most models, has its own usage reports to
Microsoft. ToolDrawer turns them off for the whole Node.js process before the
library loads. You don't need to set anything.

## Call it from Node.js

Install with `npm install tooldrawer`. Save this as `example.mjs` and run `node example.mjs`.

```js
import { speak, transcribe } from "tooldrawer";

const take = await speak({ text: "The red kite sailed over the dunes.", outputPath: "take.wav" });
const transcript = await transcribe({ inputPath: take.path });
console.log(transcript.text);
```

The other tools are available as `cutout`, `cleanAudio`, `upscale`, `editVideo`, `addCaptions`, `reframeVideo`, `findMoments`, `identifySpeakers` and `removeMusic`. For subtitles timed to a shorter video, pass the `path` from `editVideo` to `transcribe` as `inputPath`.

To import ToolDrawer inside a `worker_threads` worker, start the parent process with `ORT_DISABLE_TELEMETRY=1`, or set `process.env.ORT_DISABLE_TELEMETRY = "1"` in its main thread first. Otherwise the import stops with an error, because a worker can't turn those reports off by itself.

## Contributing

[Run the repository locally](https://github.com/r3dbars/tooldrawer/blob/main/CONTRIBUTING.md). To test your checkout, use `node packages/tooldrawer/bin/tooldrawer.mjs` in place of `npx -y tooldrawer`. Edit shared code in the web source and [sync it into the package](https://github.com/r3dbars/tooldrawer/blob/main/docs/agent-cli.md#maintaining-the-package).

[MIT license](https://github.com/r3dbars/tooldrawer/blob/main/LICENSE)
