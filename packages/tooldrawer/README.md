# tooldrawer

**Zero-upload, zero-API-key local AI CLI and stdio MCP server for coding agents.**

[![Install in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/install-mcp?name=tooldrawer-local&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInRvb2xkcmF3ZXIiLCJtY3AiXX0%3D)
[![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_tooldrawer--local-0098FF?logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522tooldrawer-local%2522%252C%2522type%2522%253A%2522stdio%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522tooldrawer%2522%252C%2522mcp%2522%255D%257D)

Each button adds the local stdio server (`npx -y tooldrawer mcp`) to your editor after you confirm it there. Commands for Claude Code, Codex CLI, Gemini CLI and others are under [Stdio MCP server setup](#stdio-mcp-server-setup) and on the [install page](https://tooldrawer.app/install).

Free, with no account or API key. Image conversion and inspection need version 0.5.0 or later, and `upscale` needs 0.6.0. Check yours with `npx -y tooldrawer --version`. For published setup instructions, see [Install ToolDrawer](https://tooldrawer.app/install).

Run ten everyday media, image and document tools directly on your machine, with no accounts, no cloud keys and no file uploads:

| CLI command | MCP tool | Model | First-run download |
| --- | --- | --- | --- |
| `speak` | `speak` | Kokoro-82M (quantized ONNX) | ~35 MB compact (+0.5 MB/voice) |
| `transcribe` | `transcribe` | Moonshine-Tiny (quantized ONNX) | ~21 MB gzip |
| `cutout` | `cutout` | OR-MBG (quantized ONNX) | ~30 MB gzip |
| `clean-audio` | `clean_audio` | RNNoise (WASM, bundled) | 0 MB |
| `upscale` | `upscale` | Super Resolution 10 (ONNX) | 240 KB |
| `youtube` | `youtube_transcript` | Public YouTube captions + local parser | 0 MB |
| `ocr` | `ocr` | Tesseract 4 English | ~3 MB |
| `redact` | `redact` | Tesseract 4 English + PII matcher | ~3 MB (0 MB for plain text) |
| `convert-image` | `convert_image` | sharp (libvips, bundled) | 0 MB |
| `image-info` | `image_info` | sharp (libvips, bundled) | 0 MB |

Requires Node.js >= 20.10. On Linux x64, `onnxruntime-node`'s postinstall downloads unused CUDA libraries from NuGet; set `ONNXRUNTIME_NODE_INSTALL=skip` to skip that download. Non-WAV audio formats (`mp3`, `m4a`, `ogg`, `webm`, `flac`, `mp4`) use system `ffmpeg` when installed; WAV files work natively with zero extra dependencies.

---

## Quick start (CLI)

Run directly with `npx -y tooldrawer` or install globally with `npm i -g tooldrawer`. Each model downloads once on first use.

> From a repository checkout run `npm ci --prefix packages/tooldrawer`, then use `node packages/tooldrawer/bin/tooldrawer.mjs` wherever this page says `npx -y tooldrawer`.

```bash
# 1. Text to Speech (8 English Kokoro voices, 24 kHz mono WAV)
npx -y tooldrawer speak "Deployment finished with zero errors." -v "warm female" -o done.wav --json

# Pipe from stdin or read a script file
echo "Tests passed." | npx -y tooldrawer speak -v "British male" --speed 1.1 -o status.wav --json
npx -y tooldrawer speak --text-file script.txt -v Heart -o narration.wav --json

# 2. Speech to Text (plain text, JSON segments, SRT, or WebVTT)
npx -y tooldrawer transcribe meeting.wav --format srt -o meeting.srt --json

# 3. Background Remover (transparent, white, dark, or #hex PNG)
npx -y tooldrawer cutout product.jpg --bg transparent --trim --square 1024 -o cutout.png --json

# 4. Audio Enhancer (RNNoise denoising + optional pause shortening -> 48 kHz mono WAV)
npx -y tooldrawer clean-audio noisy.wav --shorten-pauses --keep-ms 450 --min-ms 900 -o clean.wav --json

# 5. OCR & Private Detail Redaction (text, flattened PNG, or flattened PDF)
npx -y tooldrawer ocr scan.png -o scan.txt --json
npx -y tooldrawer redact invoice.png --terms "Acme Corp,Jane Doe" --color "#000000" --pad 4 -o safe.png --json
npx -y tooldrawer redact --text "Email jane@example.com or call 555-019-2834" --json

# 6. YouTube Transcript (public caption lookup or offline pasted caption parser)
npx -y tooldrawer youtube https://youtu.be/dQw4w9WgXcQ --format vtt -o captions.vtt --json
npx -y tooldrawer youtube --paste-file raw-captions.txt --no-timestamps --json

# 7. Convert Image (format, size, and private metadata removed by default)
npx -y tooldrawer convert-image photo.jpg --format webp --width 1600 -o photo.webp --json
npx -y tooldrawer convert-image logo.png -o logo.jpg --bg white --quality 90 --json
npx -y tooldrawer convert-image photo.jpg --width 1080 --height 1080 --fit cover -o square.jpg --json

# 8. Image Info (check size, orientation, and whether GPS/camera details are present)
npx -y tooldrawer image-info photo.webp --json
```

`convert-image` always writes a new file (`<name>-converted.<ext>` by default) and refuses to overwrite its input. It applies EXIF rotation to the pixels and removes EXIF (including GPS location), XMP, IPTC and the color profile unless you pass `--keep-metadata`. It re-reads the encoded file before writing and stops if any metadata remains. Images are not enlarged unless you pass `--enlarge`. Animated GIF and WebP keep their frames when the output is GIF or WebP; other formats keep the first frame and report `framesDropped`. HEIC/HEIF input is not supported (exit code `4`); export it as JPEG first.

`image-info` reports which kinds of private detail an image carries (`gps`, `camera`, `capturedAt`, `author`, `software`, `description`) but never their values, so a check never copies a location into a chat.

---

### Image Upscaler

Use a still image up to 12 MB, 1,024 pixels per side and 600,000 pixels total. The default PNG is three times as wide and tall. Set `--width` for a smaller export and `--detail` from 0 to 100 to adjust the enhancement (default 50). Transparency is preserved.

```sh
tooldrawer upscale photo.jpg -o enlarged.png --json
```

## Agent-first CLI ergonomics

- **Strict `--json` stdout:** Pass `--json` on any command to guarantee `stdout` contains **only** valid JSON:
  - Success: `{ "ok": true, "path": "...", ... }`
  - Failure: `{ "ok": false, "error": { "code": "invalid_input", "message": "...", "hint": "...", "exitCode": 2 } }`
- **Clean stderr progress:** Model download and processing logs write exclusively to `stderr`. Pass `--quiet` (`-q`) to silence progress output.
- **Self-describing contracts:** Inspect tools and exact JSON Schemas without guessing flags:
  ```bash
  npx -y tooldrawer list --json
  npx -y tooldrawer schema
  npx -y tooldrawer schema speak
  ```
- **Predictable exit codes:** `0` ok, `1` runtime error, `2` invalid input, `3` network/offline cache miss, `4` unsupported format/environment.
- **Health check:** `npx -y tooldrawer doctor --json` checks Node, OS and CPU, a writable cache, free disk, verified model files per tool, the model host and whether `https://tooldrawer.app/api/status` pins the same models. It is read-only and never downloads models. `--offline` skips the two network checks, and `--site <url>` (or `TOOLDRAWER_SITE`) picks another site. Exit `0` means ready, even with warnings such as missing models. `4` means Node is too old, `1` that the cache can't be written, and `3` that the model host is unreachable while models are missing.
- **Offline mode:** Every tool command accepts `--offline`. Model-backed commands fail immediately rather than downloading uncached weights, and `youtube` refuses URL lookups (pasted captions still work).
- **Did you mean:** An unknown command such as `voice`, `remove-bg` or `speech-to-text` fails with exit `2` and a hint naming the right command (`error.details.suggestion` in `--json` mode). It never runs a tool.
- **No silent overwrites:** A command refuses to replace a file that already exists at its output path (exit code `2`) unless you pass `--overwrite`. In MCP, pass `overwrite: true` with `outputPath`. No tool ever writes over its own input file, even with `--overwrite`, including through a symlink or hard link.

---

## Private input in a browser

Check the local server’s `tools/list` descriptions for support for empty arguments. In builds that advertise this option, `speak`, `transcribe`, `clean_audio`, `cutout` and `upscale` accept an empty object when the person wants to enter the input privately. For example, send these `tools/call` parameters to the local stdio server.

```json
{"name":"transcribe","arguments":{}}
```

A reply with `structuredContent.status` equal to `awaiting_input` and `completed` equal to `false` gives the person a `webUrl` and instructions in `note`. Show them the link. The call itself opens no page, reads no file, performs no inference and creates no output. Report the job as pending.

To process a local recording instead, pass `inputPath` and optionally `outputPath` and `format`. For narration, pass `text` or a previous `takeId`. The agent can see these arguments and results. Options alone are an error. Check the returned text or saved file before reporting success. CLI commands still require input.

## Stdio MCP server setup

Start the local stdio MCP server with:

```bash
npx -y tooldrawer mcp
```

It exposes 10 tools (`speak`, `transcribe`, `upscale`, `cutout`, `clean_audio`, `ocr`, `redact`, `youtube_transcript`, `convert_image`, `image_info`), serializes heavy ONNX/WASM/OCR calls safely on an internal queue, returns `structuredContent` + JSON text + `file://` `resource_link` entries for written files, and keeps up to 32 recent `speak` takes in session memory for `takeId` revisions without overwriting prior WAVs.

### Claude Code

```bash
claude mcp add --scope user tooldrawer-local -- npx -y tooldrawer mcp
```

### Codex CLI

```bash
codex mcp add tooldrawer-local -- npx -y tooldrawer mcp
```

### Gemini CLI

```bash
gemini mcp add -s user tooldrawer-local npx -y tooldrawer mcp
```

**OpenClaw**

```sh
openclaw mcp add tooldrawer-local --command npx --arg -y --arg tooldrawer --arg mcp --connect-timeout 60
openclaw mcp probe
```

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "tooldrawer-local": {
      "command": "npx",
      "args": ["-y", "tooldrawer", "mcp"]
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
      "args": ["-y", "tooldrawer", "mcp"],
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
      "args": ["-y", "tooldrawer", "mcp"]
    }
  }
}
```

Windsurf, Goose, LM Studio, Cline and Zed are listed on the [install page](https://tooldrawer.app/install) and in the [install links guide](https://github.com/r3dbars/tooldrawer/blob/main/docs/listings/install-links.md#links-by-client).

---

## Model cache & privacy guarantees

- **Local execution, zero uploads:** `speak`, `transcribe`, `upscale`, `cutout`, `clean-audio`, `ocr`, `redact`, `convert-image` and `image-info` run entirely on your machine. Your text, audio, images, and PDFs never leave your device.
- **Only explicit YouTube lookups touch the network:** `youtube` / `youtube_transcript` fetches public caption tracks directly from YouTube only when given a URL or video ID. Using `--paste` or `--paste-file` runs 100% offline. Apart from model downloads, the only other requests come from `tooldrawer doctor`: a `HEAD` to the model host and a `GET` of the site's `/api/status`. They send no data, and `--offline` skips them.
- **Verified content-addressed cache:** Image Upscaler downloads the [pinned Super Resolution 10 model](https://huggingface.co/onnxmodelzoo/super-resolution-10/tree/395472c4b6b92f788357237983d83fd913cfe7e3) (Apache-2.0) from Hugging Face. Other models come from `models.tooldrawer.app`. ToolDrawer verifies every file against SHA-256 digests in the package manifest, and caches them in `~/.cache/tooldrawer`.
  - Override the cache directory with `TOOLDRAWER_CACHE_DIR` (or `XDG_CACHE_HOME`).
  - Override the default MCP speech output directory (`~/Downloads/ToolDrawer`) with `TD_SPEECH_DIR`.
  - Use `tooldrawer cache prepare speak --voice af_heart` or `tooldrawer cache prepare transcribe` to verify and stage weights before working offline. You can also prepare `upscale`, `cutout`, `ocr` and `redact`. Add `--offline` to require cached assets or `--no-compact` for standard Q8 speech weights.
  - Local server processes sharing a cache coordinate downloads. Close active runs before clearing. These commands list or remove only model files in the current manifest from the configured directory:
    ```bash
    npx -y tooldrawer cache status --json
    npx -y tooldrawer cache clear --json
    ```

---

## Programmatic API (Node.js ESM)

```js
import {
  speak,
  transcribe,
  cutout,
  upscale,
  cleanAudio,
  extractText,
  redact,
  youtubeTranscript,
  convertImage,
  imageInfo,
  createMcpServer,
  listCache,
  clearCache,
} from "tooldrawer";

const audio = await speak({ text: "Hello from Node.", voice: "warm female", outputPath: "hello.wav" });
const transcript = await transcribe({ inputPath: audio.path, format: "text" });
const web = await convertImage({ inputPath: "photo.jpg", format: "webp", width: 1600 });
```

## Contributing

To add a tool, change shared files, bump the version or publish, follow [Maintaining the package](https://github.com/r3dbars/tooldrawer/blob/main/docs/agent-cli.md#maintaining-the-package). It holds the package layout and the steps to add a tool. In short:

- Never edit `src/shared/`. Its files are generated copies of the web app's sources, listed in `scripts/sync-cli-shared.mjs`; hand edits are overwritten and fail the drift check. Edit the source file, then run `node scripts/sync-cli-shared.mjs` from the repo root.
- Run `node scripts/sync-cli-shared.mjs --check` and `npm test --prefix packages/tooldrawer`. The root `npm run check` does not run them.
- Publishing to npm is a release. Only the owner may ask for it.

## License

MIT — [tooldrawer.app](https://tooldrawer.app)

### Optional usage reports

Reporting is off by default. Set `TOOLDRAWER_DIAGNOSTICS=1` for the CLI or
the local MCP server to send one anonymous summary per tool attempt to
https://tooldrawer.app/api/local-events. Remove the setting to stop.
`--offline`, MCP offline requests and `DO_NOT_TRACK=1` suppress reporting.
Reports include the command, CLI or MCP, recognized MCP client family, OS,
package version, success, a fixed error code when a run fails (such as
`http_503` or `invalid_input`), a fixed reason when a model download fell
back to another path (such as `mirror_http_5xx`), which pinned model file,
weight variant and library version ran (fixed labels such as
`kokoro-82m-v1-0-onnx-1939ad2`, `q8` and `ort-node-1-24-3`), elapsed time, asset cache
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
