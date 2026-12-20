# ToolDrawer CLI & Local MCP for Coding Agents

ToolDrawer 0.6.0 runs all six homepage tools from a terminal or a local agent. It is free and needs no account or API key. Use the hosted connector to open the same tools in Claude or ChatGPT.

`upscale` needs 0.6.0 or later. 0.5.2 has every other command here. Check with `npx -y tooldrawer --version`; `npx` can reuse an older cached copy, so pin `npx -y tooldrawer@latest` if the version is old.

Copy-paste check for a coding agent. It makes a WAV and reads it back. With the published 0.6.0 on December 18, 2026 the transcript matched the sentence word for word:

```sh
npx -y tooldrawer speak "The red kite sailed over the dunes." -o voiceover.wav --json
npx -y tooldrawer transcribe voiceover.wav --json
```

| Homepage | CLI | Local MCP | Claude and ChatGPT via `/mcp` |
| --- | --- | --- | --- |
| Text to Speech | `speak` | `speak` | `read_aloud` |
| Speech to Text | `transcribe` | `transcribe` | `transcribe_audio` |
| Background Remover | `cutout` | `cutout` | `cutout` |
| Audio Enhancer | `clean-audio` | `clean_audio` | `clean_audio` |
| Image Upscaler | `upscale` | `upscale` | `upscale` |
| YouTube Transcript | `youtube` | `youtube_transcript` | Not offered; browser link or CLI |

For a persistent agent such as OpenClaw, install the package on the machine that can read the files. Use the local stdio server there. The hosted connector opens a panel or returns a browser link.

## Four ways agents use ToolDrawer

| Path | How it connects | Best for | Where work runs |
| --- | --- | --- | --- |
| **Interactive chat** | Remote connector `https://tooldrawer.app/mcp` in Claude or ChatGPT | Reviewing audio, edges, or redaction boxes in an inline UI panel | Browser sandbox inside chat (files chosen in the panel never upload) |
| **Local CLI** | `tooldrawer <command> --json` from shell / bash tools | Scripts, pipelines, CI, and agents with terminal access | Local Node.js process on your disk |
| **Local stdio MCP** | `tooldrawer mcp` over stdio | Claude Code, Codex CLI, Gemini CLI, Cursor calling tools directly on local files | Local Node.js process on your disk |
| **Headless `/mcp`** | Remote Streamable HTTP `https://tooldrawer.app/mcp` without a UI host | Discovering tools (`find_tool`) and handing back a prefilled web link (`open_tool`) | Lightweight catalog lookup on `tooldrawer.app`; user opens the returned link locally |

Use the **local CLI** or **local stdio MCP** whenever an agent needs to produce, inspect, or transform files on disk without uploading anything.

> Check the public release with `npm view tooldrawer version`. Use the [local checkout command](#running-from-a-local-checkout) to test changes before publication.

`convert-image` (`convert_image` in MCP) and `image-info` (`image_info`) need version 0.5.0 or later. The first creates a new image without embedded metadata by default. The second flags private metadata without printing its values.

## Setup for coding agents (local stdio MCP)

Requires Node.js 20.10 or later.

**Linux x64 installs:** `onnxruntime-node` runs a postinstall script there that downloads CUDA libraries from NuGet. ToolDrawer only uses the CPU, so the download is wasted, and the install can fail when NuGet is unreachable. Set `ONNXRUNTIME_NODE_INSTALL=skip` to skip it, for example `ONNXRUNTIME_NODE_INSTALL=skip npx -y tooldrawer --version`. The CPU binaries ship inside the package. macOS, Windows and Linux arm64 download nothing at install.

### Claude Code

```sh
claude mcp add --scope user tooldrawer-local -- npx -y tooldrawer mcp
```

### Codex CLI

```sh
codex mcp add tooldrawer-local -- npx -y tooldrawer mcp
```

### Gemini CLI

```sh
gemini mcp add -s user tooldrawer-local npx -y tooldrawer mcp
```

**OpenClaw**

```sh
openclaw mcp add tooldrawer-local --command npx --arg -y --arg tooldrawer --arg mcp --connect-timeout 60
openclaw mcp probe
```

### Cursor

Add to `.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (global):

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

### Other clients

Claude Desktop, VS Code, Windsurf, Goose, LM Studio, Cline and Zed each take a config file entry or a one-click link. All of them are in [install links](listings/install-links.md#links-by-client), generated from `CLIENT_SETUP` in `src/client-setup.js`.

### Running from a local checkout

The package has its own dependencies. Root `npm ci` does not install them.

```sh
npm ci --prefix packages/tooldrawer
node packages/tooldrawer/bin/tooldrawer.mjs --help
```

Then replace `npx -y tooldrawer mcp` with:

```sh
node /path/to/repo/packages/tooldrawer/bin/tooldrawer.mjs mcp
```

### Running in Docker

The root `Dockerfile` builds the stdio server from `packages/tooldrawer` on `node:24-slim`. MCP directories such as Glama build it to inspect the server. It installs production dependencies with `--ignore-scripts`, holds no model weights and fetches none while building or starting, so `initialize` and `tools/list` answer offline. Models download on first use into `/home/node/.cache/tooldrawer`. ffmpeg and Poppler are not included.

```sh
docker build -t tooldrawer .
docker run -i --rm -v "$PWD:/work" -w /work -e TD_SPEECH_DIR=/work \
  -v tooldrawer-models:/home/node/.cache/tooldrawer tooldrawer
```

`tests/docker-image.test.mjs` checks the Dockerfile, `.dockerignore` and `glama.json` without Docker. If you change what the package publishes, update the `COPY` lines and `.dockerignore` together.

New CLI tools go in `packages/tooldrawer`.

### Hosted server instead

If you only want remote tool discovery and browser handoff links instead of local execution, connect the hosted Streamable HTTP endpoint `https://tooldrawer.app/mcp`:

```sh
claude mcp add --transport http --scope user tooldrawer https://tooldrawer.app/mcp
codex mcp add tooldrawer --url https://tooldrawer.app/mcp
gemini mcp add -s user --transport http tooldrawer https://tooldrawer.app/mcp
```

The six `mcp add` commands on this page were run on December 18, 2026 with Claude Code 2.1.352, codex-cli 0.178.0 and Gemini CLI 0.74.1, each against a scratch home folder. Each wrote the expected entry, and Claude Code reported the hosted server as connected.

## CLI contract and discovery

Every command accepts `--json` for machine-readable output. In `--json` mode, `stdout` emits one valid JSON object with zero extra text; progress messages go to `stderr`.

```sh
tooldrawer --version
tooldrawer --help
tooldrawer list --json
tooldrawer schema
tooldrawer schema speak
tooldrawer cache status --json
tooldrawer doctor --json
```

`tooldrawer doctor` answers "can this machine run the tools now?" It checks the Node version (20.10 or newer), OS and CPU, that the cache directory is writable, free disk as a band (`under_1gb`, `1_5gb`, `5_20gb`, `over_20gb`), and which tools have every model file verified in the cache. It uses the same SHA-256 checks as the tools, and never downloads or copies anything. Without `--offline` it also sends one `HEAD` to `models.tooldrawer.app` and one `GET` to the site's [`/api/status`](mcp-tools.md#status-endpoint). Choose the site with `--site <url>` or `TOOLDRAWER_SITE`; the default is `https://tooldrawer.app`. If the site pins other model files than the CLI, `checks.site.mismatches` lists them by model id. That is a warning, not a failure. The JSON report has `ok`, `exitCode`, `checks.{node, platform, cache, disk, models, network, site}` (each with a `status` of `ok`, `warn`, `fail` or `skipped`) and `problems` with hints. Missing models are a warning that names the `cache prepare` command. A failing check sets the exit code: `4` for Node that is too old, `1` for a cache that can't be written, and `3` if the model host is unreachable while models are missing. A failing `--json` report also carries the usual `error` object.

Exit codes:

| Code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Runtime error |
| `2` | Invalid arguments or unreadable input (`invalid_input`) |
| `3` | Network / download error or missing cache under `--offline` (`network_error`) |
| `4` | Unsupported format or feature (`unsupported`) |

Errors in `--json` mode return `{ "ok": false, "error": { "code", "message", "hint", "exitCode" } }`.

No command replaces an existing output file unless you pass `--overwrite` (MCP: `overwrite: true`); otherwise it exits `2`, in most cases before doing the work. No command writes over its own input file, even through a symlink or hard link.

Commands that use model files add two fields to their `--json` result, including `cache prepare`:

- `source`: where the largest model file came from. `cache` (already verified on disk), `compact-cache` (a decoded compact file on disk), `compact` (the compact file just downloaded and decoded) or `network` (the full file just downloaded).
- `fallbacks`: each switch from one download path to the next, as `{ "from", "to", "reason" }`. `from` and `to` are `compact`, `mirror_gzip`, `mirror` or `origin`. `reason` is a fixed label from the shared list in `src/shared/fallback.js`, such as `mirror_http_5xx`, `mirror_network`, `mirror_timeout`, `hash_mismatch`, `size_mismatch`, `decompress_failed` or `decode_failed`. An empty list means the first path worked.

```json
{ "ok": true, "path": "subject.png", "source": "network", "fallbacks": [{ "from": "mirror_gzip", "to": "mirror", "reason": "mirror_http_5xx" }] }
```

When every path fails, the error result keeps the earlier reasons in `fallbacks` and in `error.details.fallbacks`. Commands that use no model files (`convert-image`, `image-info`, `youtube`, `clean-audio`) add neither field.

An unknown command fails with exit code `2` and never runs a tool. When the name is a common website or app name (`voice`, `text-to-speech`, `background-remover`, `remove-bg`, `speech-to-text`, `audio-enhancer`, `extract`) or a close typo (`transcibe`), the hint names the command (`Did you mean \`tooldrawer speak\`?`) and `error.details.suggestion` holds it (`"speak"`). `help`, `schema` and `cache prepare` give the same hints. `cache prepare` also takes MCP names such as `clean_audio`.

Every tool command accepts `--offline`. It stops model downloads. `clean-audio`, `convert-image` and `image-info` never download anything. `youtube --offline` refuses URL lookups with `network_error` (exit `3`) and still parses pasted captions.

## Local tools

The published stdio server exposes ten tools including `speak`, `transcribe`, `cutout`, `clean_audio`, `upscale`, `ocr`, `redact`, `youtube_transcript`, `convert_image`, and `image_info`.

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

Image redaction flattens black masks onto the pixels and strips image metadata. A mask covers the whole address even when OCR splits it at a dot (`jordan. lee@example.com`) or a line wraps inside it:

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

### 7. Convert Image and Image Info — `convert-image` / `image-info` (sharp)

Convert, resize and strip private metadata into a new file, or list which private metadata an image carries without printing the values. Neither downloads a model.

```sh
tooldrawer convert-image photo.jpg --format webp --width 1600 -o photo.webp --json
tooldrawer image-info photo.jpg --json
```

### 8. Image Upscaler — `upscale` (0.6.0 or later)

Choose a still image up to 12 MB, 1,024 pixels per side and 600,000 pixels total. Check the resulting PNG against the original. The default is 3× with transparency preserved. Set `--width` to export a smaller version and `--detail` from 0 to 100 to move between a plain resize and the model's result (default 100). The JSON result names the `model` used: `realesr-general-x4v3`, or `super-resolution-10` when the compact model cannot load (its default detail is 50). The website always uses the default detail and full 3× size, and gives the same pixels for the same file.

```sh
npx -y tooldrawer upscale photo.jpg -o enlarged.png --json
npx -y tooldrawer cache prepare upscale
npx -y tooldrawer upscale photo.jpg --detail 75 --offline
```

## Model caching and SHA-256 verification

Use `tooldrawer cache prepare speak --voice af_heart` to prepare one voice before going offline. Add `--no-compact` to require the standard Q8 model. Prepare `transcribe`, `upscale`, `cutout`, `ocr` or `redact` by name. Clean Audio uses a bundled runtime. Fetching YouTube captions requires a connection. The [local runtime test plan](local-runtime-plan.md) includes a speech and transcription walkthrough.

Local processes with the same cache directory take turns downloading each missing model. Each reader verifies the bytes. A cancelled waiter leaves the active download alone. A crashed owner can leave a lock for up to 90 seconds. Cache status and clearing cover files named by the current manifest. Unrelated files, old revisions, in-progress downloads and other cache directories stay in place. Finish current commands before clearing to avoid repopulating the cache.


- **Cache directory**: defaults to `~/.cache/tooldrawer` (or `$XDG_CACHE_HOME/tooldrawer`). Override with `TOOLDRAWER_CACHE_DIR`.
- **Repo QA cache fallback**: inside this repository, cached weights in `dist/qa-models` (or `QA_MODEL_DIR`) are reused automatically without redownloading. `npm run models -- --cache` fills `dist/qa-models` from R2 and checks every hash (large download).
- **Model sources**. Mirrored files come from `models.tooldrawer.app` and use the shared `src/tools/model-files.json` manifest. When the mirror cannot serve a pinned file, the CLI downloads the same bytes from the pinned Hugging Face revision, as the browser does, and reports the switch as `{ "from": "mirror", "to": "origin" }` in `fallbacks`. Image Upscaler uses the same Real-ESRGAN general v3 file as the browser (`realesr-general-x4v3`, 4.9 MB). Its fallback, the 240 KB ESPCN model, has a separate `packages/tooldrawer/src/core/origin-models.json` pin, generated by `npm run add-model` with `--manifest` because that file has no R2 mirror. Check it with `npm run add-model -- --check --manifest packages/tooldrawer/src/core/origin-models.json`. Downloads must pass byte count and SHA-256 verification before caching and use.
- **Offline runs**: pass `--offline` once weights are cached to guarantee zero network requests.
- **Inspect or clear cache**: `tooldrawer cache status --json` (and `tooldrawer cache clear`).

## Privacy

- **Zero uploads**: audio, images, and pasted text stay on your machine during `speak`, `transcribe`, `upscale`, `cutout`, `clean-audio`, `ocr`, `redact`, and pasted `youtube` runs.
- **No accounts, keys, or telemetry**: the CLI and stdio MCP server send no analytics and require no login. `tooldrawer doctor` makes two plain requests, a `HEAD` to the model host and a `GET` of `/api/status`. It sends no data and `--offline` skips both.
- **Safe file handling**: outputs are written atomically with `0600` permissions; `redact` rasterizes masked images and strips EXIF/metadata (`metadataStripped: true`).
- **YouTube URL lookup**: only the 11-character video ID is requested from YouTube when fetching public captions; use `--paste-file` / `paste` for completely offline parsing.

## Maintaining the package

Read this before you change `packages/tooldrawer`. For the whole new-tool flow (web, hosted MCP, models) start with the [new tool playbook](new-tool-playbook.md). Hosted MCP tool rules live in [MCP tools](mcp-tools.md). Model hosting and hashes live in [model delivery](model-delivery.md).

### How the package is built

| File | Job |
| --- | --- |
| `bin/tooldrawer.mjs` | Entry point. Calls `runCli`. |
| `src/catalog.mjs` | `LOCAL_TOOLS`: id, CLI name, MCP name, model, size and JSON Schema per tool. Feeds `list`, `schema` and help. No imports, so it starts fast. |
| `src/cli.mjs` | One `case` per command in `runCli`, plus `COMMAND_HELP` and `COMMAND_ALIASES` (MCP name to CLI name). |
| `src/mcp-server.mjs` | One `server.registerTool` per tool, with a hand-written zod schema. Heavy calls go through `enqueueInference`. Results go through `toolReply`. |
| `src/tools/<tool>.mjs` | The tool itself. Takes `{ inputPath, outputPath, offline, signal, onProgress }`, returns plain JSON with `tool`, `path`, `bytes`, `sha256`. |
| `src/core/` | Shared plumbing: `assets.mjs` (verified downloads and cache), `prepare.mjs` (`cache prepare` targets), `doctor.mjs` (`tooldrawer doctor` checks), `errors.mjs` (exit codes), `io.mjs` (atomic `0600` writes), `model-lock.mjs`. |
| `src/shared/` | Byte-for-byte copies of web app files. Never edit them here. |
| `src/index.mjs` | Programmatic exports. |

The CLI shares code and mirrored models with the web app through `src/shared/`. `scripts/sync-cli-shared.mjs` lists each pair (`SHARED_FILES`) and copies them. That includes `src/tools/model-files.json`, so the CLI downloads the same hashed R2 objects as the browser. Inference code (ONNX Runtime Node, sharp, Tesseract.js) is separate from the browser code.

### Add a tool to the CLI and stdio MCP

1. **Ship the web tool first.** The model must already be in `src/tools/model-files.json` and on R2. See [model delivery](model-delivery.md).
2. **Share pure-JS helpers.** Add each `[webPath, packagePath]` pair to `SHARED_FILES` in `scripts/sync-cli-shared.mjs`. If the file imports browser-only code, add a `TRANSFORMS` entry. Then run `node scripts/sync-cli-shared.mjs`.
3. **Write `src/tools/<tool>.mjs`.** Load weights only with `fetchAsset(modelKey, fileName, { offline, onProgress, signal })`. Write output with `atomicWriteFile`. Throw `inputError`, `networkError` or `unsupportedError` from `src/core/errors.mjs` so exit codes stay right. Never upload user input.
4. **Add the catalog entry** to `LOCAL_TOOLS` in `src/catalog.mjs`. Set `cliName` (kebab-case) and `mcpName` (snake_case). Write `jsonSchema.input` and `jsonSchema.output`.
5. **Add the CLI command.** In `src/cli.mjs` add a `case` to the `switch` in `runCli` (copy `cutout`), a `COMMAND_HELP` entry, and a `COMMAND_ALIASES` entry if the MCP name differs. Import the tool lazily inside the `case`. Support `--json`, `--quiet`, `--offline` and `-o`.
6. **Add the MCP tool.** In `src/mcp-server.mjs` add `server.registerTool` with a `z.strictObject` schema whose keys, required fields, `minimum`, `maximum` and `enum` match the catalog. Wrap model calls in `enqueueInference`. Pick `WRITE_LOCAL_ANNOTATIONS` for any tool with an `outputPath` (it replaces a file there, so it is destructive), `READ_LOCAL_ANNOTATIONS` only when the tool writes nothing, or `WRITE_NETWORK_ANNOTATIONS` when it reaches a public site. Override `idempotentHint: false` if each call makes a new file. Write the description as: purpose; `Use it` for when; `Not for` with the sibling tool to use instead; what downloads or leaves the machine; and what it `Returns`. `test/mcp-quality.test.mjs` enforces this for every listed tool.
7. **Let people prepare it offline.** Add the model files to `targets` in `src/core/prepare.mjs` and the tool name to its error text and the `cache` help.
8. **Export it** from `src/index.mjs`.
9. **Update the counts and lists.** Help uses the catalog count. Update the tool lists in `test/cli.test.mjs`, `EXPECTED_TOOLS` in `test/mcp-stdio.test.mjs`, this doc and `packages/tooldrawer/README.md`.
10. **Wire headless discovery.** Add a `LOCAL_CLI_EXAMPLES` entry keyed by the web tool id in `src/connectors.js`. The hosted `/mcp` returns it as `localCli`. Add the command to `public/.well-known/agent-skills/tooldrawer/SKILL.md` and update the digest in `public/.well-known/agent-skills/index.json`. `tests/agent-discovery.test.mjs` passes every `localCli`, skill and `llms.txt` command through the CLI's own argument parser, so a wrong command or flag fails `npm run check`. Still run the command once yourself to see real output.
11. **Test with real output.** Add an end-to-end case to `test/e2e.test.mjs` that checks the file itself (audio length, pixels, text), not only `ok: true`. Run the commands below.

### Commands to run

```sh
npm ci --prefix packages/tooldrawer                  # package deps (separate from root)
node scripts/sync-cli-shared.mjs --check             # shared files match the web app
node --test packages/tooldrawer/test/cli.test.mjs    # CLI contract, no model downloads
node --test packages/tooldrawer/test/cache.test.mjs  # cache and lock logic, mocked fetch
node --test packages/tooldrawer/test/mcp-quality.test.mjs  # tool definitions and annotations, network blocked
npm test --prefix packages/tooldrawer                # all suites; e2e and mcp-stdio download ~90 MB of models
```

Without models, `node packages/tooldrawer/bin/tooldrawer.mjs redact --text "Mail ana@example.com" --json` and `schema`, `list` and `cache status` still run. Set `TOOLDRAWER_CACHE_DIR` to a scratch folder to keep test caches out of your home cache.

### Rules and what enforces them

| Rule | Enforced by |
| --- | --- |
| `src/shared/` matches the web files | `node scripts/sync-cli-shared.mjs --check`. **Not** in `npm run check` or release. Run it yourself. |
| MCP schema matches the catalog | `test/mcp-stdio.test.mjs` (keys, required, min, max, enum). Not in `npm run check`. |
| Every MCP tool states purpose, when to use it and not, side effects and return value, with explicit, accurate annotations; `tools/list` downloads nothing | `test/mcp-quality.test.mjs`. Not in `npm run check`; `npm run check:fast` runs it for package changes. |
| Every MCP tool scores at least 4.5 of 5 on the directory rubric and near siblings (such as `convert_image` and `image_info`) point to each other with "(use <tool>)" | `test/mcp-quality.test.mjs` with the hosted grader in `scripts/tool-grade`; `npm run tools:grade -- --server local -v` explains each score ([tool grading](tool-grading.md)). |
| The Docker image installs the package, runs `tooldrawer mcp` as a non-root user and fetches no models | `tests/docker-image.test.mjs`, part of `npm run check`. No test builds the image. |
| `--json` prints one JSON object and right exit codes | `test/cli.test.mjs`. Not in `npm run check`. |
| Downloads match size and SHA-256 | `fetchAsset` in `src/core/assets.mjs`, at runtime. `test/cache.test.mjs`. |
| `server.json` version equals root `package.json` version | `tests/server-manifest.test.mjs`, part of `npm run check`. |
| `packages/tooldrawer/package.json` version matches `server.json`, and npm already has that version | `scripts/release.mjs` stops before the site deploys or main moves (`tests/release-package.test.mjs`). |
| `localCli`, `llms.txt`, `llms-full.txt` and agent skill commands exist in the CLI with valid flags; the skill names every tool and call; its digest is current; `/mcp` lists 40 tools, `/mcp/claude` 18 and the package 10 | `tests/agent-discovery.test.mjs`, part of `npm run check`. |
| Every client's install command, config file and one-click link reaches `https://tooldrawer.app/mcp` or `npx -y tooldrawer mcp`, and the READMEs, `llms-install.md`, this doc and `/install` match `CLIENT_SETUP` in `src/client-setup.js` | `tests/install-configs.test.mjs`, part of `npm run check`. `node scripts/verify-client-configs.mjs` adds both servers with each client CLI installed on the machine and lists their tools. |
| `npx -y <tarball>` and `npx -y <tarball> mcp` work from an empty npm cache on Linux, macOS and Windows, and in a clean `node:22-bookworm-slim` container as a non-root user | `scripts/verify-local-package.mjs` and the container job in `.github/workflows/local-package.yml`. Not in `npm run check`. |

None of the package tests run in `npm run check`. Run them yourself before handoff.

### Versions and publishing

- Keep three versions equal: root `package.json`, `server.json` (twice) and `packages/tooldrawer/package.json`. Code never repeats the number: the Worker, panel and site read it from `src/version.js` (root `package.json`), and the CLI and local MCP server read it from `packages/tooldrawer/src/version.mjs` (the package's own `package.json`). `tests/version.test.mjs` fails on a hard-coded copy.
- There is no publish script. `npm run release -- --publish <sha>` deploys the website. Its `--publish` does not touch npm.
- The site tells agents to run `npx -y tooldrawer`, so publish the package first. `npm run release` runs `npm view tooldrawer@<version> version` and stops until npm has the version in `packages/tooldrawer/package.json`.
- Publishing to npm or the MCP Registry is a production release. Do it only when the owner explicitly asks. Never run `npm publish` on your own. `npm pack --dry-run` inside `packages/tooldrawer` is safe and shows the files that would ship.
