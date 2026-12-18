# tooldrawer

**Zero-upload, zero-API-key local AI CLI and stdio MCP server for coding agents.**

Run seven everyday media and document tools directly on your machine—no accounts, no cloud keys, and no file uploads:

| CLI command | MCP tool | Model | First-run download |
| --- | --- | --- | --- |
| `speak` | `speak` | Kokoro-82M (quantized ONNX) | ~35 MB compact (+0.5 MB/voice) |
| `transcribe` | `transcribe` | Moonshine-Tiny (quantized ONNX) | ~21 MB gzip |
| `cutout` | `cutout` | OR-MBG (quantized ONNX) | ~30 MB gzip |
| `clean-audio` | `clean_audio` | RNNoise (WASM, bundled) | 0 MB |
| `ocr` | `ocr` | Tesseract 4 English | ~3 MB |
| `redact` | `redact` | Tesseract 4 English + PII matcher | ~3 MB (0 MB for plain text) |
| `youtube` | `youtube_transcript` | Public YouTube captions + local parser | 0 MB |

Requires Node.js >= 20.9. Non-WAV audio formats (`mp3`, `m4a`, `ogg`, `webm`, `flac`, `mp4`) use system `ffmpeg` when installed; WAV files work natively with zero extra dependencies.

---

## Quick start (CLI)

Run directly with `npx -y tooldrawer` or install globally with `npm i -g tooldrawer`.

> The package is not on npm yet. From a repository checkout run `npm ci --prefix packages/tooldrawer`, then use `node packages/tooldrawer/bin/tooldrawer.mjs` wherever this page says `npx -y tooldrawer`.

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

# 4. Clean Audio (RNNoise denoising + optional pause shortening -> 48 kHz mono WAV)
npx -y tooldrawer clean-audio noisy.wav --shorten-pauses --keep-ms 450 --min-ms 900 -o clean.wav --json

# 5. OCR & Private Detail Redaction (text, flattened PNG, or flattened PDF)
npx -y tooldrawer ocr scan.png -o scan.txt --json
npx -y tooldrawer redact invoice.png --terms "Acme Corp,Jane Doe" --color "#000000" --pad 4 -o safe.png --json
npx -y tooldrawer redact --text "Email jane@example.com or call 555-019-2834" --json

# 6. YouTube Transcript (public caption lookup or offline pasted caption parser)
npx -y tooldrawer youtube https://youtu.be/dQw4w9WgXcQ --format vtt -o captions.vtt --json
npx -y tooldrawer youtube --paste-file raw-captions.txt --no-timestamps --json
```

---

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
- **Offline mode:** Pass `--offline` on model-backed commands to fail immediately rather than downloading uncached weights.

---

## Stdio MCP server setup

Start the local stdio MCP server with:

```bash
npx -y tooldrawer mcp
```

It exposes 7 tools (`speak`, `transcribe`, `cutout`, `clean_audio`, `ocr`, `redact`, `youtube_transcript`), serializes heavy ONNX/WASM/OCR calls safely on an internal queue, returns `structuredContent` + JSON text + `file://` `resource_link` entries for written files, and keeps up to 32 recent `speak` takes in session memory for `takeId` revisions without overwriting prior WAVs.

### Claude Code

```bash
claude mcp add --transport stdio tooldrawer -- npx -y tooldrawer mcp
```

### Codex CLI

```bash
codex mcp add tooldrawer -- npx -y tooldrawer mcp
```

### Gemini CLI

```bash
gemini mcp add tooldrawer npx -y tooldrawer mcp
```

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "tooldrawer": {
      "command": "npx",
      "args": ["-y", "tooldrawer", "mcp"]
    }
  }
}
```

### VS Code (`.vscode/mcp.json`)

```json
{
  "servers": {
    "tooldrawer": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "tooldrawer", "mcp"]
    }
  }
}
```

---

## Model cache & privacy guarantees

- **Local execution, zero uploads:** `speak`, `transcribe`, `cutout`, `clean-audio`, `ocr`, and `redact` run entirely on your machine. Your text, audio, images, and PDFs never leave your device.
- **Only explicit YouTube lookups touch the network:** `youtube` / `youtube_transcript` fetches public caption tracks directly from YouTube only when given a URL or video ID. Using `--paste` or `--paste-file` runs 100% offline.
- **Verified content-addressed cache:** On first run, each model downloads only its pinned weights from `models.tooldrawer.app` (no other mirror), verifies every file against SHA-256 digests in the package manifest, and caches them in `~/.cache/tooldrawer`.
  - Override the cache directory with `TOOLDRAWER_CACHE_DIR` (or `XDG_CACHE_HOME`).
  - Override the default MCP speech output directory (`~/Downloads/ToolDrawer`) with `TD_SPEECH_DIR`.
  - Use `tooldrawer cache prepare speak --voice af_heart` or `tooldrawer cache prepare transcribe` to verify and stage weights before working offline. You can also prepare `cutout`, `ocr` and `redact`. Add `--offline` to require cached assets or `--no-compact` for standard Q8 speech weights.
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
  cleanAudio,
  extractText,
  redact,
  youtubeTranscript,
  createMcpServer,
  listCache,
  clearCache,
} from "tooldrawer";

const audio = await speak({ text: "Hello from Node.", voice: "warm female", outputPath: "hello.wav" });
const transcript = await transcribe({ inputPath: audio.path, format: "text" });
```

## Contributing

To add a tool, change shared files, bump the version or publish, follow [Maintaining the package](https://github.com/r3dbars/tooldrawer/blob/dev/docs/agent-cli.md#maintaining-the-package). In short:

- Add the tool in `src/tools/`, `src/catalog.mjs`, `src/cli.mjs`, `src/mcp-server.mjs`, `src/core/prepare.mjs` and `src/index.mjs`.
- Never edit `src/shared/`. Run `node scripts/sync-cli-shared.mjs` from the repo root.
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
package version, success, elapsed time, asset cache hits, network attempts,
downloaded bytes and download time. They exclude arguments, file names,
contents, output, raw client names and persistent identifiers. The endpoint
receives the network address as part of the connection. Counts measure runs.
