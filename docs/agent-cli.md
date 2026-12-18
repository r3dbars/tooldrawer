# ToolDrawer CLI & Local MCP for Coding Agents

`tooldrawer` gives coding agents six local media and document apps in one package: Text to Speech, Speech to Text, Background Remover, Clean Audio, OCR & Redact, and YouTube Transcripts. Models download once from ToolDrawer's zero-egress R2 mirror, verify against SHA-256 hashes, and run on your machine with no account and no API key.

## Four ways agents use ToolDrawer

| Path | How it connects | Best for | Where work runs |
| --- | --- | --- | --- |
| **Interactive chat** | Remote connector `https://tooldrawer.app/mcp` in Claude or ChatGPT | Reviewing audio, edges, or redaction boxes in an inline UI panel | Browser sandbox inside chat (files chosen in the panel never upload) |
| **Local CLI** | `tooldrawer <command> --json` from shell / bash tools | Scripts, pipelines, CI, and agents with terminal access | Local Node.js process on your disk |
| **Local stdio MCP** | `tooldrawer mcp` over stdio | Claude Code, Codex CLI, Gemini CLI, Cursor calling tools directly on local files | Local Node.js process on your disk |
| **Headless `/mcp`** | Remote Streamable HTTP `https://tooldrawer.app/mcp` without a UI host | Discovering tools (`find_tool`) and handing back a prefilled web link (`open_tool`) | Lightweight catalog lookup on `tooldrawer.app`; user opens the returned link locally |

Use the **local CLI** or **local stdio MCP** whenever an agent needs to produce, inspect, or transform files on disk without uploading anything.

## Setup for coding agents (local stdio MCP)

Requires Node.js 20+.

### Claude Code

```sh
claude mcp add tooldrawer -- npx -y tooldrawer mcp
```

### Codex CLI

```sh
codex mcp add tooldrawer -- npx -y tooldrawer mcp
```

### Gemini CLI

```sh
gemini mcp add tooldrawer npx -y tooldrawer mcp
```

### Cursor

Add to `.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (global):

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

### Running from a local checkout

Replace `npx -y tooldrawer mcp` with:

```sh
node /path/to/repo/packages/tooldrawer/bin/tooldrawer.mjs mcp
```

> If you only want remote tool discovery and browser handoff links instead of local execution, connect the hosted Streamable HTTP endpoint `https://tooldrawer.app/mcp` (for example `claude mcp add --transport http --scope user tooldrawer https://tooldrawer.app/mcp`).

## CLI contract and discovery

Every command accepts `--json` for machine-readable output. In `--json` mode, `stdout` emits one valid JSON object with zero extra text; progress messages go to `stderr`.

```sh
tooldrawer --version
tooldrawer --help
tooldrawer list --json
tooldrawer schema
tooldrawer schema speak
tooldrawer cache status --json
```

Exit codes:

| Code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Runtime error |
| `2` | Invalid arguments or unreadable input (`invalid_input`) |
| `3` | Network / download error or missing cache under `--offline` (`network_error`) |
| `4` | Unsupported format or feature (`unsupported`) |

Errors in `--json` mode return `{ "ok": false, "error": { "code", "message", "hint", "exitCode" } }`.

## The 6 local apps (7 MCP tools)

The stdio MCP server exposes seven tools: `speak`, `transcribe`, `cutout`, `clean_audio`, `ocr`, `redact`, and `youtube_transcript`.

### 1. Text to Speech — `speak` (Kokoro 82M ONNX)

Generates 24 kHz 16-bit mono WAV narration. Voices: `af_heart`, `af_bella`, `af_nova`, `af_sky`, `am_adam`, `am_michael`, `bf_emma`, `bm_george`.

```sh
tooldrawer speak "The red kite sailed over the dunes." --voice af_heart -o kite.wav --json
```

```json
{
  "ok": true,
  "tool": "speak",
  "path": "/abs/path/kite.wav",
  "voice": "af_heart",
  "durationSec": 2.84,
  "sampleRate": 24000,
  "bytes": 136364,
  "sha256": "..."
}
```

In MCP, pass `takeId` from an earlier call to revise a take (for example with a different `speed` or `voice`).

### 2. Speech to Text — `transcribe` (Moonshine Tiny ONNX)

Transcribes English audio into plain text, timestamped segments, SRT, and WebVTT.

```sh
tooldrawer transcribe kite.wav --format srt -o kite.srt --json
```

```json
{
  "ok": true,
  "tool": "transcribe",
  "text": "The red kite sailed over the dunes.",
  "segments": [
    { "start": 0, "end": 2.84, "text": "The red kite sailed over the dunes." }
  ],
  "srt": "1\n00:00:00,000 --> 00:00:02,840\nThe red kite sailed over the dunes.\n",
  "vtt": "WEBVTT\n\n1\n00:00:00.000 --> 00:00:02.840\nThe red kite sailed over the dunes.\n",
  "durationSec": 2.84
}
```

### 3. Background Remover — `cutout` (OR-MBG ONNX)

Removes the background into a transparent PNG, or composites onto a solid background and square canvas.

```sh
tooldrawer cutout photo.png -o subject.png --json
tooldrawer cutout photo.png --bg white --square 256 -o avatar.png --json
```

```json
{
  "ok": true,
  "tool": "cutout",
  "path": "/abs/path/subject.png",
  "width": 512,
  "height": 512,
  "transparentRatio": 0.62,
  "bytes": 41280,
  "sha256": "..."
}
```

### 4. Clean Audio — `clean-audio` / MCP `clean_audio` (RNNoise WASM)

Reduces steady background noise at 48 kHz while compensating for RNNoise's 20 ms frame delay so output length and timing stay aligned. Add `--shorten-pauses` to trim long silent gaps with crossfaded room tone.

```sh
tooldrawer clean-audio noisy.wav -o clean.wav --json
tooldrawer clean-audio noisy.wav -o tight.wav --shorten-pauses --json
```

```json
{
  "ok": true,
  "tool": "clean-audio",
  "path": "/abs/path/tight.wav",
  "sampleRate": 48000,
  "durationSec": 3.12,
  "originalDurationSec": 4.2,
  "pauseCuts": 1,
  "removedSec": 1.08,
  "bytes": 299564,
  "sha256": "..."
}
```

### 5. OCR & Redact — `ocr` and `redact` (Tesseract.js + sharp)

Extract text and line bounding boxes from images, or permanently cover emails, phone numbers, SSNs, labeled PII fields, and custom `--terms` in text or rasterized images.

```sh
tooldrawer ocr scan.png --json
```

```json
{
  "ok": true,
  "tool": "ocr",
  "text": "Invoice for Alex\nEmail: alex@example.com\n...",
  "lineCount": 4,
  "wordCount": 10,
  "lines": [
    { "text": "Invoice for Alex", "bbox": { "x0": 40, "y0": 32, "x1": 310, "y1": 68 } }
  ]
}
```

Image redaction flattens black masks onto the pixels and strips image metadata:

```sh
tooldrawer redact scan.png -o redacted.png --terms "SecretProject" --json
```

```json
{
  "ok": true,
  "tool": "redact",
  "mode": "image",
  "path": "/abs/path/redacted.png",
  "maskCount": 3,
  "boxes": [
    { "x": 40, "y": 82, "width": 360, "height": 34 }
  ],
  "metadataStripped": true,
  "bytes": 18240,
  "sha256": "..."
}
```

Text redaction runs without OCR:

```sh
tooldrawer redact --text "Email alex@example.com or call 555-019-2834" --json
```

```json
{
  "ok": true,
  "tool": "redact",
  "mode": "text",
  "redactedText": "Email [redacted] or call [redacted]",
  "maskCount": 2
}
```

### 6. YouTube Transcript — `youtube` / MCP `youtube_transcript`

Fetches public YouTube captions by URL (no video download, no API key) or parses a copied transcript locally with `--paste-file` (or `paste` in MCP).

```sh
tooldrawer youtube --paste-file captions.txt --format srt --json
tooldrawer youtube "https://youtu.be/<video-id>" --format srt -o captions.srt --json
```

```json
{
  "ok": true,
  "tool": "youtube",
  "cueCount": 3,
  "text": "Welcome to ToolDrawer...",
  "cues": [
    { "ms": 0, "text": "Welcome to ToolDrawer..." }
  ],
  "srt": "1\n00:00:00,000 --> 00:00:04,000\nWelcome to ToolDrawer...\n",
  "vtt": "WEBVTT\n\n1\n00:00:00.000 --> 00:00:04.000\nWelcome to ToolDrawer...\n"
}
```

## Model caching and SHA-256 verification

Use `tooldrawer cache prepare speak --voice af_heart` to prepare one voice before going offline. Add `--no-compact` to require the standard Q8 model. Prepare `transcribe`, `cutout`, `ocr` or `redact` by name. Clean Audio uses a bundled runtime. Fetching YouTube captions requires a connection. The [local runtime test plan](local-runtime-plan.md) includes a speech and transcription walkthrough.

Local processes with the same cache directory take turns downloading each missing model. Each reader verifies the bytes. A cancelled waiter leaves the active download alone. A crashed owner can leave a lock for up to 90 seconds. Cache status and clearing cover files named by the current manifest. Unrelated files, old revisions, in-progress downloads and other cache directories stay in place. Finish current commands before clearing to avoid repopulating the cache.


- **Cache directory**: defaults to `~/.cache/tooldrawer` (or `$XDG_CACHE_HOME/tooldrawer`). Override with `TOOLDRAWER_CACHE_DIR`.
- **Repo QA cache fallback**: inside this repository, cached weights in `dist/qa-models` (or `QA_MODEL_DIR`) are reused automatically without redownloading.
- **Zero-egress R2 mirror**: missing weights download from `https://models.tooldrawer.app/v1/<sha256>.bin(.gz)` against the pinned manifest in `packages/tooldrawer/src/shared/model-files.json`. Every file's byte size and SHA-256 digest are verified before being atomically written to cache and loaded into ONNX Runtime or Tesseract.
- **Offline runs**: pass `--offline` once weights are cached to guarantee zero network requests.
- **Inspect or clear cache**: `tooldrawer cache status --json` (and `tooldrawer cache clear`).

## Privacy

- **Zero uploads**: audio, images, and pasted text stay on your machine during `speak`, `transcribe`, `cutout`, `clean-audio`, `ocr`, `redact`, and pasted `youtube` runs.
- **No accounts, keys, or telemetry**: the CLI and stdio MCP server send no analytics and require no login.
- **Safe file handling**: outputs are written atomically with `0600` permissions; `redact` rasterizes masked images and strips EXIF/metadata (`metadataStripped: true`).
- **YouTube URL lookup**: only the 11-character video ID is requested from YouTube when fetching public captions; use `--paste-file` / `paste` for completely offline parsing.

## Development, shared files, and tests

Pure-JS modules shared between the browser/Worker bundle and `packages/tooldrawer/src/shared/` (plus `LICENSE`) are synced from the repo root:

```sh
node scripts/sync-cli-shared.mjs --check   # verify no drift (exits nonzero if out of sync)
node scripts/sync-cli-shared.mjs           # copy updated shared files into packages/tooldrawer
```

Run the full package test suite (CLI contract, real end-to-end inference across all 6 apps, and stdio MCP integration):

```sh
npm test --prefix packages/tooldrawer
```

Or run an individual suite:

```sh
node --test packages/tooldrawer/test/cli.test.mjs
node --test packages/tooldrawer/test/e2e.test.mjs
node --test packages/tooldrawer/test/mcp-stdio.test.mjs
```
