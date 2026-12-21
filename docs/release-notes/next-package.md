# Next `tooldrawer` package release (draft)

Draft notes for the npm release after 0.6.0. The version is not set. Some changes break scripts, so a minor bump fits. Work merged from other branches may need its own lines before publishing.

## Breaking changes

- **Five commands are gone:** `ocr`, `redact`, `convert-image`, `image-info` and `youtube`. Their MCP tools (`ocr`, `redact`, `convert_image`, `image_info`, `youtube_transcript`) and Node.js exports (`extractText`, `redact`, `convertImage`, `imageInfo`, `youtubeTranscript`) are gone too. The 0.6.0 release keeps them: `npx -y tooldrawer@0.6.0 ocr scan.png`. The new release prints that command when you use an old name.
- **Existing files are safe by default.** 0.6.0 replaced an output file without asking. A command now stops with exit code `2` unless you pass `--overwrite` (MCP: `overwrite: true`). It never writes over its own input.
- **Node.js 20.12 or newer is required.** Earlier Node 20 releases cannot decode the compact voice model and downloaded a second, larger one. An older Node now gets one line naming the version it needs, with exit code `4`.
- **`cutout --bg dark` is now `#222222`,** the same as the website. It was `#111216`. Pass `--bg "#111216"` to keep the old color.

## New

- **`tooldrawer install`** adds the local MCP server to Claude Code, Codex, Gemini CLI, Cursor, VS Code and Claude Desktop. It shows each change, asks first, keeps your other servers and starts the server once to check it. Use `--dry-run` to only look.
- **MCP progress.** Clients that ask for progress hear from a running call about once a second, including during the first model download.
- **`doctor` compares your copy with npm** and says when a global install is holding you on an old release.

## Fixed

- **Installs no longer fetch the MCP SDK's dependencies from npm.** The SDK, zod and what they need come inside the package. The download is 3.6 MB, up from about 90 KB, and a new install makes about 90 fewer package lookups.
- A folder you cannot write to is reported before any model download.
- Image Upscaler says when a photo is HEIC and names the size of an image that is too large.
- `clean_audio` accepts `offline` over MCP. A saved transcript returns `path`, like the other tools, and still returns `outputPath`.
- Calling a hosted or older tool name on the local server names the right call.

## Before publishing

1. Set the version in `package.json`, `server.json` (twice) and `packages/tooldrawer/package.json`.
2. Run `npm ci --prefix packages/tooldrawer`, then `node scripts/verify-local-package.mjs --release`.
3. After publishing, update the text that describes 0.6.0 as the current package in [the CLI reference](../agent-cli.md#which-tools-are-installed).
