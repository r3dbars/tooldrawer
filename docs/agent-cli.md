# Use ToolDrawer from a terminal or an agent

ToolDrawer in this checkout runs the website tools from a terminal or a local agent. It is free and needs no account or API key. Use `https://tooldrawer.app/mcp` to open the full hosted catalog in Claude or ChatGPT. The Claude directory endpoint (`/mcp/claude`) lists Speech to Text only.

## Make a voiceover with subtitles

Use Node.js 20.12 or later in an empty folder. The first command downloads the package and a voice model. This English example needs no video software.

```sh
npx -y --ignore-scripts tooldrawer@latest speak "The red kite sailed over the dunes." -o kite.wav --json
```

Only continue if the command returns `ok: true` and saves the new WAV. Run this in the same folder. The first transcription downloads a second model.

```sh
npx -y --ignore-scripts tooldrawer@latest transcribe kite.wav --format srt -o kite.srt --json
```

With [local MCP](#setup-for-coding-agents-local-stdio-mcp), check that `tools/list` includes `speak` and `transcribe`. Call `speak` with the sentence as `text` and a new `outputPath`. Check that `isError` is not true and `structuredContent.path` points to the new WAV. Use that path as the next call’s `inputPath`, with `format: "srt"` and a new `outputPath` ending in `.srt`. Use absolute paths on the machine running the server.

Play the WAV and open the SRT as text. Check all seven words, the punctuation and the start and end times against the recording. The JSON receipts point to the files. For a whole folder, see the [narration](../public/.well-known/agent-skills/free-text-to-speech/SKILL.md) and [subtitle](../public/.well-known/agent-skills/subtitle-generator/SKILL.md) skills.

### Work offline or retry a download

While connected, run both lines to save the package and the two models.

```sh
npx -y --ignore-scripts tooldrawer@latest cache prepare speak --voice af_heart
npx -y --ignore-scripts tooldrawer@latest cache prepare transcribe
```

To check the saved models without downloading anything, repeat both lines with `--offline` just after `npx` for npm and again at the end for ToolDrawer. Use both flags for `speak` and `transcribe` too. The inventory command `npx --offline -y --ignore-scripts tooldrawer@latest cache status --json` takes no trailing `--offline` and only lists files.

If npm reports `ENOTCACHED`, reconnect and run both preparation lines. If only the transcription model is missing, keep the WAV, prepare `transcribe` and repeat just the subtitle command.

For example, if you already have `kite.wav` and the models, this retries the second step offline.

```sh
npx --offline -y --ignore-scripts tooldrawer@latest transcribe kite.wav --format srt -o kite.srt --json --offline
```

For local MCP, start an installed server and pass `offline: true` on each call. A server launched through `npx` can still contact npm at startup.

If setup saved the server but its check failed with `ENOTCACHED`, use the same npm cache as your client. While connected, run `npx -y --ignore-scripts tooldrawer@latest --version`, then repeat the install command. Existing entries and personal edits are kept. In this checkout, starting the installer with `npx --offline` also keeps its server check offline. This does not change how the client starts the server later.

## Video in restricted terminals

When Chrome cannot launch, ToolDrawer can use FFmpeg and ffprobe on PATH for editing clips up to five minutes or tracking speakers in videos up to 30 minutes (maximum 4096 pixels per side). Set `TOOLDRAWER_VIDEO_ENGINE=ffmpeg` to select this path directly for supported jobs. It needs libx264 and AAC. For speech analysis it reuses the verified video model cache. Prepare the models first for offline use. Run `tooldrawer doctor --offline --json` to check `checks.video.native` separately from Chrome.

- `edit-video` uses the same speech and cut detection worker. Encoding and frame boundaries may differ.
- `find-moments` needs FFmpeg on PATH. In this checkout, if Chrome starts but cannot open its first page, the command continues with FFmpeg and the local model. Check the returned timestamps against the video before using a highlight.
- `add-captions` uses desktop Google Chrome by default so saved video timing, audio and captions match the website and chat panels. When Chrome cannot launch, when `TOOLDRAWER_VIDEO_ENGINE=ffmpeg` is set, or for `--dry-run` and `--preview-duration`, it uses FFmpeg for MP4, MOV and WebM up to 30 minutes and 4096 pixels per side. The FFmpeg renderer updates at word boundaries without the browser's pop animations.
- `reframe-video` and local MCP `reframe_video` use desktop Google Chrome by default so framing and encoded frames match the website and chat panels. When Chrome cannot launch or `TOOLDRAWER_VIDEO_ENGINE=ffmpeg` is set, they use FFmpeg and Node ONNX Runtime on the CPU for automatic tracking, split screens, scene overrides and saved analysis. The native exporter samples at a constant frame rate, so variable-rate footage and camera cuts may differ from Chrome. Use `--mode fit` to keep the whole picture without models.

## Compare versions and commands

Version 0.10.0 adds `add-captions` and local MCP `add_captions` after npm 0.9.0. Check `tooldrawer schema add-captions` before using it. An older copy lacks some commands:

| | npm 0.8.1 (checked December 22, 2026) | 0.9.0 or later |
| --- | --- | --- |
| `speak`, `transcribe`, `cutout`, `clean-audio`, `upscale` | Yes | Yes |
| [`edit-video`](#remove-fillers-and-pauses-locally) / `edit_video` | Yes, since 0.8.0 | Yes |
| [`reframe-video`](#reframe-video-local) / `reframe_video` | No | Yes |
| [`batch`](#many-files-in-one-command) / `run_batch` | No | Yes |
| [Short replies and `--full`](#short-replies-for-saved-files) | No | Yes |
| [`composition` in `list` and `schema`](#find-the-next-step) | No | Yes |

Check the copy you will run. `tooldrawer schema edit-video`, `tooldrawer schema reframe-video` and `tooldrawer batch --help` fail when it doesn't have them. `tooldrawer list` names every tool it has. For MCP, look for `run_batch` in `tools/list`.

`upscale` needs 0.6.0 or later, `edit-video` needs 0.8.0 or later, and `reframe-video` and `batch` need 0.9.0 or later. Check with `npx -y tooldrawer --version`. If the version is old, a global install is the usual reason: `npx` runs it and never looks for a newer release. Remove it with `npm uninstall -g tooldrawer`, or run `npx -y tooldrawer@latest`. `tooldrawer doctor` compares your copy with npm and says which case you have.

| Homepage | CLI | Local MCP | Claude and ChatGPT via `/mcp` |
| --- | --- | --- | --- |
| Text to Speech | `speak` | `speak` | `read_aloud` |
| Speech to Text | `transcribe` | `transcribe` | `transcribe_audio` |
| Background Remover | `cutout` | `cutout` | `cutout` |
| Clean Up Audio | `clean-audio` | `clean_audio` | `clean_audio` |
| Image Upscaler | `upscale` | `upscale` | `upscale` |
| Remove Fillers & Pauses | `edit-video` | `edit_video` | `edit_video` (opens the editor) |
| Add Captions | `add-captions` (0.10.0 or later) | `add_captions` | `add_captions` |
| Reframe Video | `reframe-video` (0.9.0 or later) | `reframe_video` (0.9.0 or later) | `reframe_video` |
| Find Video Moments | `find-moments` (0.11.0 or later) | `find_moments` | `find_moments` |
| Identify Speakers | `identify-speakers` (0.11.0 or later) | `identify_speakers` | `identify_speakers` |
| Remove Background Music | `remove-music` (0.11.0 or later) | `remove_music` | `remove_music` |

## Which tools are installed?

Version 0.11.0 added Find Video Moments, Identify Speakers and Remove Background Music. It includes eleven tools plus `batch` (MCP: `run_batch`) for working through a folder. Version 0.10.0 has eight tools plus `batch`. Version 0.9.0 has seven tools plus `batch`. npm 0.8.1 has the first six and no `batch`.

To compare npm with your checkout, run `npx -y tooldrawer@latest list` and `node packages/tooldrawer/bin/tooldrawer.mjs list` in a [local checkout](#running-from-a-local-checkout). For an agent, inspect the connected server’s `tools/list` response. Version 0.10.0 lists nine calls: `speak`, `transcribe`, `cutout`, `clean_audio`, `upscale`, `edit_video`, `reframe_video`, `add_captions` and `run_batch`. Version 0.11.0 adds `find_moments`, `identify_speakers` and `remove_music`.

Release 0.6.0 also had `ocr`, `redact`, `convert-image`, `image-info` and `youtube`. In 0.8.1 or later those names exit `2` with the command for the release that still has them.

For a persistent agent such as OpenClaw, install the package on the machine that can read the files. Use the local stdio server there. The hosted connector opens a panel or returns a browser link.

## Four ways agents use ToolDrawer

| Path | How it connects | Best for | Where work runs |
| --- | --- | --- | --- |
| **Interactive chat** | Remote connector `https://tooldrawer.app/mcp` in Claude or ChatGPT | Reviewing audio, text or image edges in an inline UI panel | Browser sandbox inside chat (files chosen in the panel never upload) |
| **Local CLI** | `tooldrawer <command> --json` from shell / bash tools | Scripts, pipelines, CI, and agents with terminal access | Local Node.js process on your disk |
| **Local stdio MCP** | `tooldrawer mcp` over stdio | Claude Code, Codex CLI, Gemini CLI, Cursor calling tools directly on local files | Local Node.js process on your disk |
| **Headless `/mcp`** | Remote Streamable HTTP `https://tooldrawer.app/mcp` without a UI host | Discovering tools (`find_tool`) and handing back a prefilled web link (`open_tool`) | Lightweight catalog lookup on `tooldrawer.app`; user opens the returned link locally |

Use the **local CLI** or **local stdio MCP** whenever an agent needs to produce, inspect, or transform files on disk without uploading anything.

> Check the public release with `npm view tooldrawer version`. Use the [local checkout command](#running-from-a-local-checkout) to test changes before publication.

## Setup for coding agents (local stdio MCP)

Requires Node.js 20.12 or later. An older Node prints the version it needs and exits `4`.

To load a shorter tool list, start the local server with `tooldrawer mcp --two-stage`. The server switches to this mode automatically when the catalog grows past 13 entries. Call `find_tool` with a short task or command name as `query` to get an input schema. Pass the returned `tool_id` and `arguments` to `run_tool`. Known direct names still work, and `run_batch` takes a sequence of steps. With no query, `find_tool` returns short summaries. Set `includeSchema` explicitly to change either default.

When a host supplies a restricted catalog to `enableTwoStageDiscovery`, only the enabled jobs can run by name, through `run_tool` or as batch steps. The server leaves out bundled workflow guides that assume a full installation. A host that enables no jobs offers only `find_tool`.

`tooldrawer install` sets up Claude Code, Codex, Gemini CLI, Cursor, VS Code and Claude Desktop. It is in npm 0.8.1 and later. Running it through `npx` leaves your shell's PATH unchanged. For the examples below, replace a standalone `tooldrawer` with `npx -y --ignore-scripts tooldrawer@latest` if needed.

For example, preview the files the installer would change for Cursor.

```sh
npx -y --ignore-scripts tooldrawer@latest install cursor --dry-run --json
```

After reviewing the plan, apply it with a separate command.

```sh
npx -y --ignore-scripts tooldrawer@latest install cursor --yes --json
```

Without a name, the installer checks all six apps and offers to set up the ones it finds. You can also name one app. It accepts `claude-code`, `codex`, `gemini`, `cursor`, `vscode` and `claude-desktop`, including names such as `VS Code`, `Gemini CLI` and `Codex CLI`. It shows each change and asks first. Outside a terminal, and with `--json`, use `--yes` to apply changes.

**Set up one separate profile.** In this checkout, `--config` uses the Node executable and ToolDrawer copy you run. Keep both in place. For a disposable Cursor profile, start in an existing scratch folder with a local installation.

```sh
tooldrawer install cursor --config ./mcp.json --dry-run --json
tooldrawer install cursor --config ./mcp.json --yes --json
```

The first command previews the change. The second is enough on its own once you know the target. Without either flag, a terminal asks for confirmation. The installer creates or updates only that file and backs up an existing file before editing it. It skips app detection, app commands and skill installation. The check starts this copy over stdio and verifies its version and tool names before writing. If that takes longer than ten seconds, it stops and leaves the file alone. It never runs an existing command from the file. Open the profile in the client to verify its permissions. Run setup again if you move the package or Node.

For Codex, use `tooldrawer install codex --config ./config.toml`. This path accepts simple TOML with bare keys and one assignment per line. It preserves existing comments, other servers, environment settings and tool limits. For settings with quoted table names, inline tables or multiline values, review the entry by hand.

Use a plain `.json` file for `claude-code`, `claude-desktop`, `cursor`, `gemini`, `vscode`, `windsurf`, `lmstudio`, `cline` or `zed`. Zed uses `context_servers`. The others use `mcpServers`, including the current VS Code and Copilot format. The installer refuses linked files, another client's server layout, duplicate keys and numbers that would change on save. Review `launch` and `clients[].willBackUp` in the preview. A repeat run with the same settings makes no second backup.

With `--dry-run --json`, each app in `clients` has a `status`: `planned`, `current` (nothing to do) or `failed` (with a `message`). A real run says `added` instead of `planned`. A planned app has an `action`: `create` a settings file, `add` an entry or `update` an older one. `command` is what the installer would run, or `entry` is what it would save. `old` shows a recognized ToolDrawer launcher. The installer hides custom commands, arguments and environment values because they can contain credentials. Review custom commands in the file before agreeing to replace them.

Since version 0.10.0, `tooldrawer install` also adds a short personal skill. Restart the agent and start a new conversation so it can discover the guide. The agent decides when to use it. Run the installer again to add it to an existing server setup or refresh an unmodified copy. Personal edits are kept. Use `--no-skill` for server setup alone. Installing the npm package by itself leaves agent settings untouched.

To [refresh existing guides](agent-skills.md#refresh-an-existing-guide) without changing client settings or starting a server, preview with `tooldrawer install --refresh-skill --dry-run --json`. Confirm with `tooldrawer install --refresh-skill --yes`. Check `skills[]` for each path, status and backup.

Some agents use an image generator for edits unless you explicitly choose another tool. Attach a photo the agent can read locally, then ask “Use ToolDrawer locally to remove the background from this photo. Keep the original subject and save a transparent PNG.” Check the edges and any faces against the original. Installing the skill leaves the agent’s image editing defaults alone.

Check `skills[]` in the `install --dry-run --json` reply for the exact files your version will write. With default settings, versions 0.11.0 and 0.11.1 put the skill for Codex, Gemini CLI, Cursor and VS Code in `~/.agents/skills/tooldrawer/SKILL.md`. Versions 0.12.0 and later also write native copies under `~/.codex/skills`, `~/.gemini/skills` and `~/.cursor/skills` for the corresponding client. Cursor can sync its copy to Cloud Agents. Claude Code uses `~/.claude/skills/tooldrawer/SKILL.md`. Claude Desktop gets the MCP server only.

The installed guide and local MCP instructions tell agents to call local MCP tools on files they already have, and not to use ToolDrawer for PDFs, Office, translation, writing, GIFs, trim-to-time, compress, pitch-shift or generating images or music. To remove a guide, delete its installed file after checking for personal edits. Removing a shared guide affects all agents reading it.

- For a new entry it runs the client's own `mcp add` command in Claude Code and Codex. It also uses that command for Gemini CLI when creating the file or adding an entry to a file with comments. It checks that Gemini actually saved the entry.
- For existing plain JSON in Gemini and for the three desktop apps, it writes the entry directly. It also updates older commands in place. Other servers, `env`, and client options such as a narrower VS Code `tools` list stay in place. A current entry needs no changes.
- Before changing an existing settings file, including through a client's own command, the installer saves a private backup beside it. The result gives its path in `clients[].backup`. To undo the change, close the client and restore that copy. Check for newer edits first. The installer leaves disabled servers and conflicting transports for you to review.
- If you set `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GEMINI_CLI_HOME` or `COPILOT_HOME`, set it both where you run the command and where the app starts.
- The installer stops before changing a read-only file or a link with a missing target. For linked Gemini settings with comments, add the entry it prints by hand so the link and comments survive. If a file changes or becomes read-only while you review a plan, the installer asks you to start again.

The installer checks the local server by starting it and listing its tools. Cursor may still ask you to approve the server. Gemini CLI uses it only in a trusted folder. Review either request in the app before accepting. Look for these instructions in `clients[].note` in JSON output. Exit code `1` means a client or the server failed, and `error` says which. See `CLIENT_SETUP` in `src/client-setup.js` for the settings copied into the package by `scripts/sync-cli-shared.mjs`.

Run this once before adding the server, and wait for it to finish. It downloads about 160 MB. Many clients stop waiting for a new server after 30 seconds, and `gemini mcp list` after 5.

```sh
npx -y --ignore-scripts tooldrawer@latest --version
```

If a client says disconnected or timed out, the download may still be running. Wait a minute and check again.

Each flag in the server command has one job:

- `tooldrawer@latest`: with the bare name, `npx` runs an old global install if there is one. With `@latest` it asks npm for the current version.
- `--fetch-retries=0`: when npm can’t be reached, the cached copy starts in about 0.3 seconds. npm’s own retries take 70 seconds. On a network that drops packets silently the wait is still about 75 seconds.
- `--ignore-scripts`: on Linux x64, `onnxruntime-node` runs an install script that downloads 205 MB of CUDA files from NuGet, and the install fails if NuGet is unreachable. ToolDrawer uses only the CPU binaries, which ship inside the package. The other platforms download nothing there. `ONNXRUNTIME_NODE_INSTALL=skip` does the same for installs without the flag.

`tooldrawer install [client]` can replace the two lines for each client below and on `/install`. The [release order](distribution.md#order-for-a-combined-release) has the steps.

### Claude Code

```sh
claude mcp add --scope user tooldrawer-local -- npx -y --ignore-scripts --fetch-retries=0 tooldrawer@latest mcp
```

If Claude Code says “Not checked” because the folder is untrusted, run `claude mcp list` in a project you already trust.

### Codex CLI

```sh
codex mcp add tooldrawer-local -- npx -y --ignore-scripts --fetch-retries=0 tooldrawer@latest mcp
```

### Gemini CLI

```sh
gemini mcp add -s user tooldrawer-local npx -y --ignore-scripts --fetch-retries=0 tooldrawer@latest mcp
```

**OpenClaw**

```sh
openclaw mcp add tooldrawer-local --command npx --arg -y --arg --ignore-scripts --arg --fetch-retries=0 --arg tooldrawer@latest --arg mcp --connect-timeout 60 --timeout 1800
openclaw mcp probe
```

This gives the server one minute to start and each job up to 30 minutes to finish. If OpenClaw is already configured, use `openclaw mcp configure tooldrawer-local --connect-timeout 60 --timeout 1800` to update both limits. Long recordings can still take longer on a busy machine.

Use absolute paths with any local MCP client. Relative paths start in the folder where the server launched. Switching projects in your editor may leave the server in the previous project. Spaces in filenames and folder names count. Both the CLI and local MCP refuse output filenames that end in whitespace so a save cannot replace a different file.

### Cursor

Add to `.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (global):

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

### Other clients

Claude Desktop, VS Code, Windsurf, Goose, LM Studio, Cline and Zed each take a config file entry or a one-click link. All of them are in [install links](listings/install-links.md#links-by-client), generated from `CLIENT_SETUP` in `src/client-setup.js`.

### Disconnecting an app

To disconnect a client, remove only `tooldrawer-local` from its MCP settings and restart that client. Keep other servers and the separate hosted connector if you use it. For a command-line client, run the matching command in the same profile you used for setup.

| Client | Remove its local server |
| --- | --- |
| Claude Code | `claude mcp remove tooldrawer-local -s user` |
| Codex | `codex mcp remove tooldrawer-local` |
| Gemini CLI | `gemini mcp remove -s user tooldrawer-local` |
| Copilot CLI | `copilot mcp remove tooldrawer-local` |

If you installed the command globally with npm, `npm uninstall -g tooldrawer` removes that copy. An app configured to start ToolDrawer through `npx` can still start it until you remove the server entry.

### Running from a local checkout

The package has its own dependencies. Root `npm ci` does not install them.

```sh
npm ci --prefix packages/tooldrawer
node packages/tooldrawer/bin/tooldrawer.mjs --help
```

For video tools and `remove-music`, build the runtime files from the repository root. Run `npm ci` there if you haven’t installed the root dependencies yet, then run `npm run build:video-cli`. Skip this step if you already ran `npm run build:ui` or `npm run dev`.

For Remove Fillers & Pauses, [prepare the speech models](#remove-fillers-and-pauses-locally).

Then replace `npx -y --ignore-scripts --fetch-retries=0 tooldrawer@latest mcp` with:

```sh
node /path/to/repo/packages/tooldrawer/bin/tooldrawer.mjs mcp
```

### Install on an offline computer

Copy a trusted kit for that computer to a folder called `kit`. With Node.js 20.12 or later and its npm installed, run one command from the parent folder. Choose a new destination.

```sh
node kit/install-offline.mjs --out toolbox
```

The installer checks the platform, scripts and archives, then runs npm offline in a temporary project with an empty cache and install scripts disabled. It checks every installed version and runs the installed CLI. Open `toolbox/mug.png` and `toolbox/sticker.png` to compare them. The blue mug should have a transparent background and the white inside the handle should remain. The JSON result includes the saved file's path, checksum and timings.

Use the same command on your own flat artwork or start a local MCP server. The installed folder works without the kit. Keep `--offline` for jobs that must avoid downloads. Models for photographs, speech and other jobs need [separate preparation](#model-caching-and-sha-256-verification).

```sh
node toolbox/bin/tooldrawer.mjs cutout logo.png --solid-background --offline -o logo-cutout.png
node toolbox/bin/tooldrawer.mjs mcp
```

**Preparing a kit from a checkout** requires the [package build prerequisites](#maintaining-the-package), the locked npm archives already in the local cache, and a fresh pack. A ToolDrawer tarball alone lacks some runtime dependencies. Use the filename printed by `npm pack` in the second command.

```sh
npm pack --offline --pack-destination .. ./packages/tooldrawer
node scripts/agent-setup/offline-kit.mjs --tarball ../tooldrawer-VERSION.tgz --out ../kit
```

The default target matches the current Node process. To inspect the required packages for a different target, run `node scripts/agent-setup/offline-kit.mjs --plan --target linux-x64-glibc`. Build with the same `--target` and use `--cache PATH` if the corresponding npm cache is elsewhere. The available plans are `darwin-arm64`, `linux-x64-glibc`, `linux-arm64-glibc`, `win32-x64` and `win32-arm64`. A missing archive stops the build and names the missing package.

Transfer the entire kit. Only use one from a source you trust. Compare the builder's `sha256` with `manifest.sha256` after copying. On the destination, `node kit/install-offline.mjs --check` verifies the transfer without installing. The checksums can detect damage. They cannot establish who made the kit.

### Running in Docker

The root `Dockerfile` builds the stdio server from `packages/tooldrawer` on `node:24-slim`. MCP directories such as Glama build it to inspect the server. It installs production dependencies with `--ignore-scripts`, holds no model weights and fetches none while building or starting, so `initialize` and `tools/list` answer offline. Models download on first use into `/home/node/.cache/tooldrawer`. ffmpeg is not included. Chrome is not either, so `edit_video` and `reframe_video` appear in the tool list but cannot run in the image.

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

Every command except `mcp` accepts `--json` for machine-readable output. In `--json` mode, `stdout` emits one valid JSON object with zero extra text; progress messages go to `stderr`.

```sh
tooldrawer --version
tooldrawer --help
tooldrawer list --json
tooldrawer schema
tooldrawer schema speak
tooldrawer cache status --json
tooldrawer doctor --json
```

Start with `tooldrawer list --json`. Check each tool’s `cliName` and `summary`. Pass the chosen name to `tooldrawer schema transcribe`, replacing `transcribe` with the command you want.

If `tooldrawer list --help` includes `--index`, try `tooldrawer list --json --index --query "remove background noise" --limit 3` for a short list of matches. Versions 0.11.0 and 0.11.1 reject those extra flags. Use plain `list --json` there.

`list --json` has one short entry for each tool. `schema <tool>` prints that entry with two JSON Schemas: `input` for the options and `output` for the reply. `schema` alone prints this for every tool. The options go by their MCP names, and a description names the flag where the CLI calls it something else. `tooldrawer <command> --help` also lists the flags that only the CLI has. With `--json` it is `{ "ok", "command", "help" }`.

A script written for 0.8.1 or older needs three changes. `jsonSchema` is gone from both commands, so read `input` and `output` from `tooldrawer schema <tool>`. In `list --json`, and in `LOCAL_TOOLS` in Node.js, the sentences about them are now `inputSummary` and `outputSummary`. In `tooldrawer schema`, `tools` is a list, as it is in `list --json`.

For a read-only check of every tool and the default voice, use the installed `tooldrawer doctor --read-only --json` or read the local MCP resource `tooldrawer://doctor`. Omit `--json` for a text report. This mode implies offline operation, ignores the site setting, omits local paths and skips all writes, telemetry, network requests and external programs. It checks cache access permissions or the closest existing parent if the folder is missing. It checks runtime files and executable presence without loading native libraries. Video encoders remain unchecked. Use `doctor --offline` separately if you want to launch the probes and test cache writes. For the selected voice and unfinished steps in one job, [preview that batch](#many-files-in-one-command).

Read `tools[].status`, `blockers`, `warnings` and `fix` for the command you want. A zero exit code alone does not mean every tool can run. `missingBytes` estimates the pinned model files still needed for each command, including damaged files. It excludes temporary space, outputs and other voices. Shared files can appear in several rows. When space is insufficient, make room or switch caches before preparing the tool. Preparation can download models and is always a separate decision.

`tooldrawer doctor` answers "can this machine run the tools now?" It checks the Node version (20.12 or newer), OS and CPU, that the cache directory is writable, free disk as a band (`under_1gb`, `1_5gb`, `5_20gb`, `over_20gb`), FFmpeg on PATH (libx264, AAC, ffprobe, the captions renderer and speaker tracking), and which tools have every model file verified in the cache. It uses the same SHA-256 checks as the tools, and never downloads or copies anything. A file at the pinned digest with the wrong size or hash is `corrupt`, not merely missing. For `edit-video`, `add-captions` and `reframe-video` it asks Chrome to check H.264 and AAC encoding in a temporary profile without network access. If Chrome does not start or answer, `checks.video.chrome` is `failed` and `checks.video.reason` is `start_timeout`, `start_failed`, `page_timeout` or `page_failed`. For Edit Video and Add Captions, the default check reports how many model files it found by size. Use `doctor --offline` or `doctor --read-only` to verify their hashes and catch damaged files of the right size. The tools also verify the files before use. Without `--offline` it also sends one `HEAD` to `models.tooldrawer.app` and one `GET` to the site's [`/api/status`](mcp-tools.md#status-endpoint). Choose the site with `--site <url>` or `TOOLDRAWER_SITE`; the default is `https://tooldrawer.app`. One more `GET` asks the npm registry for the latest version, and an older copy is a warning in `checks.release`. If the site pins other model files than the CLI, `checks.site.mismatches` lists them by model id. That is a warning, not a failure. The JSON report has `ok`, `exitCode`, `summary` (counts of `ready`, `needs_model_download`, `degraded`, `unavailable`), `tools` (one row per command with `status`, `blockers`, `warnings` and a plain-English `fix`), `checks.{node, platform, cache, disk, ffmpeg, models, video, tools, network, site, release}` (each machine check has a `status` of `ok`, `warn`, `fail` or `skipped`) and `problems` with hints. `labels` is the same facts as counts and fixed enums for diagnostics: it never includes a cache path, file name or hint. Missing models are a warning that names the `cache prepare` command. A tool is `needs-model-download` when the machine can run it after `cache prepare`, `degraded` when it works with a limit (WAV-only without FFmpeg, or FFmpeg without Chrome), and `unavailable` when it cannot run (old Node, unwritable empty cache, missing FFmpeg for `find-moments`, Chrome that cannot save MP4 with no FFmpeg fallback, or corrupt models). A failing check sets the exit code: `4` for Node that is too old, `1` for a cache that can't be written, and `3` if the model host is unreachable while models are missing. Unavailable tools alone still exit `0`; read `tools[].status`. A failing `--json` report also carries the usual `error` object.

A command that works exits with `0`. With `--json`, a failed one prints `{ "ok": false, "error": { "code", "message", "hint", "exitCode" } }` and exits with that `exitCode`. A failed local MCP call has `isError: true` and the same object in `structuredContent`. `hint` is the next step. An error with exit code `2` always has one.

| `error.code` | Exit code | What to do |
| --- | --- | --- |
| `invalid_input` | `2` | An option or the input file is wrong. Change what the message names. The same call fails again. |
| `network_error` | `3` | A download failed, or `--offline` is on and the model is not on this computer. Check the connection and try again, or run `tooldrawer cache prepare <tool>` while online. |
| `unsupported` | `4` | This computer or this file format can't do it. The hint names what is missing, such as Chrome or ffmpeg. |
| `batch_incomplete` | `5` | Some files of a batch succeeded and others failed. Read the manifest, fix the failed files and run the same batch again. It skips finished files. |
| `batch_failed` | `1` | Every file of a batch failed. Read the manifest, fix the inputs or output conflicts, then run the same batch again. |
| `aborted` | `1` | Something stopped the command. Run it again. |
| `cache_error` | `1` | The model folder can't be used. Free up disk space, or set `TOOLDRAWER_CACHE_DIR` to a folder you can write to. |
| `runtime_missing` | `1` | A file of the package itself is missing. Reinstall `tooldrawer`, or run `npm run build:video-cli` in a checkout. |
| `server_error` | `1` | A video tool could not open a port on `127.0.0.1`. Allow it and run the command again. |
| `model_error` | `1` | A model file has the wrong size. Run the command again. |
| `inference_failed` | `1` | The model could not produce usable output for the input. Try another voice or input, or run the command again. |
| `output_changed` | `1` | The saved file changed before MCP could return it. Check the output folder and retry with a new filename. |
| `error` | `1` | Anything else. Follow the hint. If there is none, run `tooldrawer doctor`. |

A failed system call keeps its own code, such as `EACCES` (no permission) or `ENOSPC` (disk full), and exits `1`.

**Release 0.6.0 replaces an existing output file without asking, and even the input file if you give the same path. Always use a new output name with it, or update.**

No command replaces an existing output file unless you pass `--overwrite` (MCP: `overwrite: true`); otherwise it exits `2`, in most cases before doing the work. A folder it cannot write to also exits `2` before any download. No command writes over its own input file, even through a symlink or hard link.

When Reframe Video saves a video and its scene file, or Find Video Moments saves clips, thumbnails and a report, it prepares the files together. If saving stops partway through, it tries to restore the previous export. If the error names a backup, check that copy and the output before retrying. On drives without hard links, a backup may need as much free space as the original. A newly created file can be visible while it copies. Wait for the command to finish before reading it.

Use separate output paths for concurrent jobs. ToolDrawer checks for changes before replacing or restoring a file. Another writer can still change a file between the check and the filesystem operation. An edit that preserves size and modification time may go undetected. A forced exit or power loss can leave a mix of old and new files.

Commands that use model files add two fields to their `--json` result, including `cache prepare` but not `batch`:

- `source`: where the largest model file came from. `cache` (already verified on disk), `compact-cache` (a decoded compact file on disk), `compact` (the compact file just downloaded and decoded) or `network` (the full file just downloaded).
- `fallbacks`: each switch from one download path to the next, as `{ "from", "to", "reason" }`. `from` and `to` are `compact`, `mirror_gzip`, `mirror` or `origin`. `reason` is a fixed label from the shared list in `src/shared/fallback.js`, such as `mirror_http_5xx`, `mirror_network`, `mirror_timeout`, `hash_mismatch`, `size_mismatch`, `decompress_failed` or `decode_failed`. An empty list means the first path worked. In `speak`, `{ "from": "other", "to": "cpu", "reason": "session_failed" }` is no download: the faster form of the model did not start, so the voice was slower.

```json
{ "ok": true, "path": "subject.png", "source": "network", "fallbacks": [{ "from": "mirror_gzip", "to": "mirror", "reason": "mirror_http_5xx" }] }
```

`origin` is the pinned file on Hugging Face, tried last when the mirror fails. When every path fails, the error result keeps the earlier reasons in `fallbacks` and in `error.details.fallbacks`. Clean Up Audio uses no separate model file.

An unknown command fails with exit code `2` and never runs a tool. When the name is a common website or app name (`voice`, `text-to-speech`, `background-remover`, `remove-bg`, `speech-to-text`, `audio-enhancer`) or a close typo (`transcibe`), the hint names the command (`Did you mean \`tooldrawer speak\`?`) and `error.details.suggestion` holds it (`"speak"`). `help`, `schema` and `cache prepare` give the same hints. `cache prepare` also takes MCP names such as `clean_audio`. The names come from `src/tools/tool-names.js`, which the hosted server uses too. Add Captions runs only in the browser, so its names answer with a link to its page.

Use `--offline` to prevent a model download. Clean Up Audio uses a bundled runtime. Install the package and prepare the cache before disconnecting. The `npx` launcher itself may need the network.

## Combine tools and process many files

This section needs 0.9.0 or later. Use `npx -y tooldrawer` in place of `tooldrawer` if you have not installed the package globally. `tooldrawer batch --help` fails in an older copy.

### Find the next step

`tooldrawer list --json` and `tooldrawer schema <tool>` include a `composition` object for each tool:

```json
{
  "accepts": [".mp4", ".mov", ".webm"],
  "produces": [".mp4"],
  "purpose": "Cut filler words and long pauses from an English talking-head video of up to 30 minutes and save an edited MP4.",
  "next": [{ "tool": "transcribe", "goal": "Make subtitles that match the edited video." }]
}
```

Two tools can be joined when the first one `produces` a type the second one `accepts`. `next` is one useful pairing, not the full list. A matching type doesn't check length or image size, so read `purpose` for the limits. The [table in the design guide](app-design.md#the-local-tools-against-these-rules) has them side by side.

### Get timed English subtitles from a recording with music and hiss

Check that `tooldrawer list` includes `remove-music`. With the models cached, run this on a local WAV.

```sh
tooldrawer batch interview.wav --steps remove-music,clean-audio,transcribe --format srt -o checked --offline --json
```

For local MCP, use `run_batch` with the same three steps, `format: "srt"` and `offline: true`. The voice WAV and the cleaned WAV keep the pauses. Check that all three durations agree in the manifest and that cleanup reports zero pause cuts. Compare a quiet phrase in both WAVs and replay the first and last subtitle against the source. Cue times are estimates. If cleaning obscures speech, transcribe the voice WAV directly. This workflow does not translate.

### Short replies for saved files

When a tool saves a file, `--json` and local MCP return a short receipt with `path`, size, SHA-256 and a few facts such as duration or word count. The receipt leaves out the transcript, so a longer recording doesn't make it longer.

For one file, check `ok` in CLI JSON. With MCP, check for `isError` on the reply, then pass `structuredContent.path` to the next tool if present. A successful MCP receipt can omit `ok`. Empty arguments return browser guidance without a file. For a batch, check the counts and output index before continuing with the completed files.

- **To read a saved transcript**, open the file at `path` and read the part you need. You don't have to run the job again.
- **To get everything in the reply**, ask before the job runs with `--json --full` or MCP `full: true`.
- **Without an output path**, `transcribe` saves nothing, so it returns the transcript.

### Use exported highlights as video inputs

In version 0.11.0 or later, `find-moments --export-clips` adds a start time to each MP4 filename. Read `exportedClips[].path` from the reply. If you also save a report with `-o`, the top-level `path` points to that JSON file.

This example uses `jq` to list the clips from this run. If the list is missing or empty, stop before processing any video.

```sh
tooldrawer find-moments ./long.mp4 --highlights --top 5 --pad 12 --export-clips ./clips/ --json |
  jq -er '.exportedClips[]?.path'
```

For each clip, pass its path to `reframe-video` unless you ran `remove-music` first. In that case use the returned MP4 path. Keep any `identify-speakers` JSON separate. The [vertical clips example](../public/.well-known/agent-skills/tooldrawer/SKILL.md#long-video-to-vertical-clips) shows both optional steps and captions.

### Many files in one command

Preview a folder before committing to a long run. In this checkout, add `--dry-run` to the batch command or pass `dryRun: true` to local MCP `run_batch`.

```sh
tooldrawer batch photos/ --steps upscale,cutout -o products --dry-run --json
```

The preview checks inputs, saved results and the local model cache. It writes nothing, downloads nothing and returns no paths. `ok: true` means the inspection finished. Check both `blocked` and `readiness` before running.

- `total` counts unique planned files. It equals `wouldRun + skipped + blocked + pending`. A verified result counts as skipped. With `--fail-fast`, files after the first known blocker stay pending. `wouldRun` counts files needing work even when their tools need attention.
- Each item has a `reason` and an `index` starting at 1, after expanding folders in filename order and removing duplicates. `nextStep` and `conflictStep` also start at 1. `collisions` counts occupied outputs or changed sources. `unsupported` counts rejected explicit inputs. Folder exclusions appear in `omitted`.
- `readiness.tools` checks each remaining tool once in recipe order. Each row reports the state of its models, blockers, warnings and a suggested fix when needed. For example, if the WAV from `speak,transcribe` still verifies, only transcription needs checking. A new script in the same folder adds the selected voice back to the check.
- `readiness.status` is `ready`, `needs-model-download`, `degraded` (check warnings) or `unavailable` (resolve blockers first). `no-work` means no steps to check. All files could be finished or blocked. Check `readiness.fix` for a combined storage shortfall.
- `estimatedDownloadBytes` estimates the transfer. `readiness.missingBytes` estimates space for missing or damaged models. Both count shared files once. Compact downloads can be smaller than the installed files. Optional models, compression and retries can change the actual transfer.
- When `transcribe` follows `speak` directly for SRT or VTT, short narrations can reuse the script. The preview budgets the recognition model in case the recording is too long. If you see `script_captions_possible`, try the batch offline first.

The preview verifies pinned model hashes and checks runtime files and permissions without starting programs, testing codecs, decoding inputs or reserving outputs. A live batch in the destination must finish first. Remove `--dry-run` to run, adding `--offline` to prevent downloads during execution. In local MCP, remove `dryRun` and set `offline: true` for the same behavior.

Use `tooldrawer schema batch` for the batch contract. The local MCP server also supplies each tool’s accepted formats and handoffs under `_meta["tooldrawer.app/composition"]`. If the client times out twice without finishing a file, raise the timeout or run the CLI batch with the same output directory. A stopped video encode starts that file over.

`batch` runs the same steps over files, folders or both. Each step opens the file the step before it saved.

```sh
tooldrawer batch recordings/ --steps edit-video,transcribe -o finished --format srt --json
```

The same job through local MCP is one `run_batch` call. A step can be the CLI name or the MCP name of a tool, `edit-video` or `edit_video`:

```json
{ "name": "run_batch", "arguments": { "inputs": ["/abs/path/recordings"], "steps": ["edit-video", "transcribe"], "outputDir": "/abs/path/finished", "format": "srt" } }
```

Both return counts and paths, never the contents. This is the CLI reply. MCP adds `"tool": "run_batch"`.

```json
{ "ok": true, "total": 100, "succeeded": 100, "failed": 0, "skipped": 0, "manifestPath": "/abs/path/finished/tooldrawer-batch.json", "outputDir": "/abs/path/finished" }
```

| CLI | Local MCP | What it does |
| --- | --- | --- |
| `<file-or-folder>...` | `inputs` | A folder adds the files directly inside it that the first step can open. It doesn't look in subfolders. |
| `--voice` | `voice` | Use one preset for every script, e.g. Emma for a British voice. |
| `--width` | `width` | Set a common output width for upscale, up to 4× each original. |
| `--keep-pauses` | `keepPauses` | Remove Fillers & Pauses removes only fillers. |
| `--solid-background` | `solidBackground` | Cutout removes a flat color from the outer edges of an outlined graphic. Requires matching opaque corners. |
| `--steps` | `steps` | Tools in order. A pair that can't connect is refused before any work. Use `speak` with `.txt` files or a plain text transcript. |
| `-o`, `--out` | `outputDir` | Where results and the manifest go. It can't be one of the input folders. |
| `--format` | `format` | `text` (default), `srt`, `vtt` or `json`. `transcribe` must be the last step. |
| `--fail-fast` | `failFast: true` | Stop after the first file that fails. Remaining files stay pending. Run the same command again to continue. |
| `--offline` | `offline: true` | Fail instead of downloading missing models. |

- **To resume or retry**, run the same command or call again. It checks each saved file's SHA-256, skips finished work and retries what failed. There is no resume flag. `skipped` counts files that were already done, and `succeeded` includes them.
- **When retrying an unfinished step**, ToolDrawer keeps any intermediate file it replaces as a hidden `.tooldrawer-….bak` beside the result. An editor that still has the old file open can save changes there. The manifest lists these copies under `previousOutputs`. Close the editor and check the copies before removing them to reclaim space. Move any edited copy to a new name before retrying.
- **If the drive fills up**, free some space and repeat the same call. Keep the manifest beside the results. A failed checkpoint save stops the batch before it puts the next result in place.
- **Wait for a recording to finish saving.** If ToolDrawer detects missing audio in a WAV, RF64, W64, AIFF, MP3, FLAC, Ogg, MP4 or M4A file, it stops before saving the result. Let the copy finish and run the same command again. Some partial recordings look complete, including MP3 and FLAC files cut between frames, files without length information and some streaming formats.
- **If an input or a result changed** since the last run, the batch keeps the saved file and reports that item as failed. Move the old result or choose another output folder.
- **If `failed` is above 0**, read the manifest at `manifestPath`. Each item has a status (`succeeded`, `failed` or `pending`), a fixed `reason`, output paths and timings. One bad file doesn't stop the others unless you passed `--fail-fast`. The CLI exits `5` when at least one file succeeded and `1` when none did. `--json` also lists short per-file receipts under `items`.
- **To find a result**, use the paths in the manifest. Output names include a short hash so files with the same name don't collide. A local MCP client can call `resources/read` on the manifest link for a snapshot of the saved outputs, with each tool, path, byte count and SHA-256. The server keeps up to four lists of up to 1 MiB each in the current session. It never opens a file for this request. Use a local file reader for the full manifest, larger lists and earlier sessions.
- **Check the optional `omitted` counts.** Unsupported files and subfolders in a folder scan are outside `total`. Hidden entries are ignored. Each folder is counted once, even if listed through a second path.
- **Check the result.** `firstFailure` names the first failed file, its full path, the step, the error code and a fixed `reason`. The manifest includes available measurements such as durations, cut counts and image sizes. A successful tool call can still have `ok: false`.
- **Check captions.** New SRT and VTT files share the preceding media filename. Previously saved captions keep their paths on resume. When `speak` immediately precedes subtitle generation, a verified script supplies the words for narration under 25 seconds. Skipped words, angle brackets or longer recordings trigger ordinary recognition. Check timing and wording before delivery.

## Burn captions into a vertical video

Run `tooldrawer reframe-video input.mp4 -o vertical.mp4`, then `tooldrawer add-captions vertical.mp4 --style highlight --color gold -o finished.mp4 --json`. Play the result to check the words and framing. Both commands can run in Node with FFmpeg and ffprobe. A full native export copies compatible AAC audio and encodes other audio as AAC.

For stacked speakers, save the reframe command’s `--json --full` output to `framing.json`. Pass `--layout-file framing.json` to Add Captions to center captions on the split. Local MCP accepts the same file as `layoutPath`. For manually chosen layouts, an ordered JSON array of non-overlapping `start`, `end` (seconds) and `layout` ranges also works.

For a folder use `tooldrawer batch clips/ --steps reframe-video,add-captions -o results --json`. For one file, add `--full --json > review.json` to the caption command to keep timed words and SRT text. Correct the text and supply `--words review.json` with the same input timeline to skip recognition. Treat that file as private. Local MCP takes `inputPath`, optional `style`, `color`, `wordsPath`, `outputPath` and `full`.

### Check words once and render several versions

For an English recording of up to 30 minutes, save a version 1 transcript. Edit the text in the `words` array. Each entry has `text`, `start` and `end` in seconds on the source timeline. Keep start times in increasing order. Use the same source for the preview and the final export.

```sh
tooldrawer transcribe tall.mp4 --word-timestamps -o words.json --json
tooldrawer add-captions tall.mp4 --transcript words.json --preview-start 12 --preview-duration 5 -o sample.mp4 --json
tooldrawer add-captions tall.mp4 --transcript words.json --style karaoke --max-words 4 --highlight-color '#FFD700' -o final.mp4 --progress-json --json
```

Run `add-captions` with `--dry-run` to check paths, codecs and timing files without running recognition or publishing a video. Save common style options in a JSON file and pass `--config style.json`. Explicit command flags override the file. For example, `{"style":"highlight","maxWords":4,"highlightColor":"#FFD700","safeMargin":0.1}` leaves a 10% horizontal inset. The file accepts style options only.

The preview range is in seconds. Preview exports re-encode sound and need FFmpeg. Recognition still covers the whole input on a cache miss. A supplied transcript bypasses recognition. SRT and VTT work with `--transcript` and estimate individual word times by dividing each cue evenly.

Save transcripts as UTF-8. Add Captions and Identify Speakers also read UTF-16 with a byte order mark in either byte order. Both reject damaged encodings before replacing a saved result. WebVTT uses escapes such as `&amp;` and `&lt;` for literal characters. The tools decode those once when reading the cues.

Use `--position top`, `center` or `bottom` for a fixed placement, or leave it on `auto` and provide a layout file for split scenes. Without a layout file, the FFmpeg path checks portrait footage for the dark divider drawn by Reframe Video and centers the captions there. This heuristic can miss other layouts. It does not detect faces.

From 0.12.0, on a picture wider than it is tall, `auto` and `bottom` put the words near the bottom edge, below the mouth of someone close to the camera. Upright and square pictures keep them higher, clear of the buttons that phone apps draw there. Every placement moves in just enough to keep the whole caption in the picture.

The local MCP equivalent uses `transcribe` with `wordTimestamps: true` and `outputPath` ending in .json, followed by `add_captions` with `wordsPath`. Get the complete argument schemas with `tooldrawer capabilities --json`. A normal receipt omits the spoken text. `--progress-json` on add-captions writes progress events to stderr with a fraction between 0 and 1.

Word timing uses the same pinned speech model as Add Captions. By default the native runtime saves compressed recognized words under `caption-analysis` in the local model cache. This contains private speech. Use `--no-cache` or MCP `cache: false` to bypass reading and writing those entries. Supplied corrections stay out of the cache. `tooldrawer cache clear` removes both analyses and models. Use `TOOLDRAWER_CACHE_DIR` for a dedicated cache and `TMPDIR` for temporary frames on Unix.

## Local tools

Use `npx -y tooldrawer` in place of `tooldrawer` below if you have not installed the package globally. JSON examples show selected fields.

Input and output paths can be relative, start with `~/` or be `file://` links. `speak` and `clean-audio` save WAV, `cutout` and `upscale` save PNG, and `edit-video` and `reframe-video` save MP4. An output path without a file type gets the right one. Another type, such as `voice.mp3`, fails with exit code `2` before any work, and the hint names the correct extension without repeating the file path. `--json` and `--quiet` also work before the command.

Quote paths with spaces in the shell. For a filename such as `Draft #2.png`, pass the path directly or encode the `#` as `%23` in a `file://` link. Encode `?` as `%3F` and `%` as `%25` in links too. Use the direct path instead of walking up from a symbolic link with `..`.

If adding a tool suffix would exceed the folder's filename limit, ToolDrawer shortens the generated name and adds a short hash. Use the returned `path` for the next step. If a filename you chose is too long, choose a shorter one and retry. An existing output stays in place unless you request an overwrite. That permission never covers an input, including a script, reference image or scene file.

### 1. Text to Speech — `speak` (Kokoro 82M ONNX)

Generates 24 kHz 16-bit mono WAV narration. Voices: `af_heart`, `af_bella`, `af_nova`, `af_sky`, `am_michael`, `am_adam`, `bf_emma`, `bm_george`. A voice also takes a name (`George`) or a description (`"warm US female"`). The website's own labels pick the voice they name.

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

The first MCP call to a tool can take longer than the client waits, because it downloads the model. Run `tooldrawer cache prepare speak` first to avoid that. If it does time out, call again: the download continues where it stopped. When a call carries a `progressToken`, the server sends `notifications/progress` about once a second, and a result that needed a download says so in `note`.

A client that shows progress can wait as long as the job takes, because the message says how far it is (`Preparing audio: 12 of 45`). Some clients give up after 60 seconds. The server keeps each finished sentence or stretch of recording in memory for 10 minutes, so the same call again continues where the last one stopped. This covers `speak` and `transcribe`. Nothing kept this way is written to disk. A repeated `transcribe` reads the recording again from the start, about 5 seconds for each hour of WAV on an M5 Max, so pass a recording of many hours in parts to a client that ignores progress.

`--speed` (MCP `speed`) runs from 0.5 to 2. For clearer speech, stay between 0.75 and 1.5. Above 1, ToolDrawer reads the sentence at normal speed and then shortens the audio at the same pitch. This helps preserve short sounds and works without ffmpeg.

From 0.12.0, each of the eight voices has a fixed gain to reduce volume jumps when switching voices. The website and the chat card use the same levels.

The voice reads English. Words in another script are left out and `warning` says so. With `--full` it also names the first three, as the note on the website does. A script with nothing it can read is refused (`invalid_input`). Accents, currency signs and emoji are fine.

In MCP, pass `takeId` from an earlier call to revise a take (for example with a different `speed` or `voice`).

If Stop reaches the worker during synthesis, it skips the save. A file can still appear if its final write has already started. If you wanted that WAV but missed its name, repeat the same request in the same local MCP session. The server checks the saved file against its original hash before reusing it. If the file changed, it leaves the changed copy alone unless you explicitly request an overwrite.

### 2. Speech to Text — `transcribe` (Moonshine Tiny ONNX)

Transcribes English audio into plain text, timestamped segments, SRT, and WebVTT. `--format text` is one paragraph without times. The website's TXT of a long recording starts each paragraph with its time, such as `[00:21]`. Use `srt`, `vtt` or `json` here when you need times.

```sh
tooldrawer transcribe kite.wav -o kite.srt --json
```

The output file's name picks the format: `.srt`, `.vtt` or `.json`, and plain text for `.txt`, `.md` or a name without a file type. `--format` overrides the name. Another file type, such as `.docx`, fails with exit code `2`. Each segment is one subtitle cue of at most 84 characters and 7 seconds. The files put a longer cue on two lines. Moonshine returns words without times, so cues are timed from the pauses in the audio ([how closely](parity.md#subtitle-timing)).

In 0.9.0 or later the reply is a [short receipt](#short-replies-for-saved-files):

```json
{
  "ok": true,
  "tool": "transcribe",
  "path": "/abs/path/kite.srt",
  "durationSec": 2.84,
  "segmentCount": 1,
  "wordCount": 7,
  "bytes": 70,
  "sha256": "..."
}
```

With `--full`, or without `-o`, the reply also has `text`, `segments`, `srt` and `vtt`. Version 0.8.1 always returns those and has no `--full`.

### 3. Background Remover — `cutout` (OR-MBG ONNX)

Removes the background into a transparent PNG, or composites onto a solid background and square canvas. iPhone HEIC/HEIF photos decode when ffmpeg with HEVC is on PATH.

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

A recording can run up to 12 hours, for this command and for `transcribe`. Both read it in parts, so memory does not grow with its length. Cleaning more than 10 minutes keeps the cleaned audio in a temporary file until the WAV is saved, about 350 MB per hour.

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

### 5. Image Upscaler — `upscale` (0.6.0 or later)

Choose a still image up to 12 MB, 1,024 pixels per side and 600,000 pixels total, including iPhone HEIC/HEIF when ffmpeg with HEVC is on PATH. Check `tooldrawer upscale --help` for the installed limit. Versions 0.11.0 and 0.11.1 enlarge up to 3×. Version 0.12.0, the chat panels and the website use Real-ESRGAN general v3 at 4× with transparency preserved. Set `--width` to export a smaller version and `--detail` from 0 to 100 to change the enhancement. The CLI, local MCP and chat panels default to 50. The website uses 100. Compare small lettering with the original at full size. If letters change, try a lower Detail setting in chat or on the command line.

```sh
npx -y --ignore-scripts tooldrawer@latest cache prepare upscale
npx --offline -y --ignore-scripts tooldrawer@latest upscale photo.jpg -o enlarged.png --detail 75 --offline --json
```

<a id="remove-fillers-and-pauses-locally"></a>

### 6. Remove Fillers & Pauses — `edit-video` / MCP `edit_video` (0.8.0 or later)

Cuts filler words and shortens long pauses in an English talking-head video, then saves a new MP4. The original file stays as it was. A video can be up to 30 minutes long. It finds those cuts itself. From 0.12.0 it can also [cut words you choose](#cut-words-you-choose). To click words on screen, use the [browser editor](edit-video.md). Pauses are shortened between words only. Time before the first word and after the last stays in, and `held` does not count it.

Use desktop Google Chrome on macOS or Windows with H.264 and AAC encoding. Chrome on Linux may lack AAC encoding. The editor re-encodes the video and may shrink large frames or convert HDR to standard color. The command runs it in the background and opens no window. For supported clips up to five minutes, [FFmpeg and ffprobe](#video-in-restricted-terminals) can handle the edit without Chrome.

Prepare the models before an agent's first call, because many clients stop waiting before a download that size ends:

```sh
npx -y tooldrawer cache prepare edit-video
```

Before downloading about 580 MB of models, the CLI checks for a supported video encoder. If FFmpeg with libx264 and AAC and ffprobe are available, the default check can skip Chrome. Add `--skip-check` only to prepare files for a different computer.

<a id="edit-video-from-a-source-checkout"></a>

#### Remove Fillers & Pauses from a source checkout

To test changes to this repository, run this from its root:

```sh
npm ci
npm ci --prefix packages/tooldrawer
npm run build:video-cli
node packages/tooldrawer/bin/tooldrawer.mjs cache prepare edit-video
```

`build:video-cli` builds the code that runs inside Chrome. Run it again when `src/tools/edit-video` changes. In the examples below, use `node packages/tooldrawer/bin/tooldrawer.mjs` in place of `npx -y tooldrawer`.

#### Clean a video, then make subtitles

```sh
npx -y tooldrawer edit-video update.mp4 -o update-edited.mp4 --json
npx -y tooldrawer transcribe update-edited.mp4 -o update-edited.srt --json
```

Pass the `path` from the first result to `transcribe`. Subtitles made from the original would drift after the first cut. The SRT is a separate file, and nothing is drawn on the picture. `transcribe` needs ffmpeg on `PATH` to read an MP4. Version 0.8.1 returns the reply below without `outputPath`, which repeats `path`.

```json
{
  "ok": true,
  "tool": "edit-video",
  "inputPath": "/abs/path/update.mp4",
  "path": "/abs/path/update-edited.mp4",
  "outputPath": "/abs/path/update-edited.mp4",
  "originalDurationSec": 12.5,
  "durationSec": 9.25,
  "removedSec": 3.25,
  "fillerCuts": 2,
  "pauseCuts": 1,
  "held": 1,
  "bytes": 1843200,
  "sha256": "..."
}
```

`held` counts possible cuts it left in, because a cut there could damage a word or lose something shown during a pause. When `fillerCuts` and `pauseCuts` are both 0 and you passed no cuts, the MP4 is a re-encoded copy with nothing removed.

| CLI | Local MCP | What it does |
| --- | --- | --- |
| `<file>` | `inputPath` | The video to edit |
| `-o`, `--out` | `outputPath` | Where to save the MP4. The default is `<name>-edited.mp4` beside the input. |
| `--keep-fillers` | `removeFillers: false` | Only shorten pauses |
| `--keep-pauses` | `shortenPauses: false` | Only cut fillers |
| `--analyze-only` | `analyzeOnly: true` | 0.12.0 or later. Return the numbered transcript and save no video |
| `--cut 12-16` | `cuts: [{ "from": 12, "to": 16 }]` | 0.12.0 or later. Cut these numbers too. Repeat it for more ranges, up to 200 |
| `--overwrite` | `overwrite: true` | Replace an existing output. It never replaces the input. |
| `--offline` | `offline: true` | Fail instead of downloading missing models |
| `--full` | `full: true` | 0.9.0 or later. Return every field instead of the [short receipt](#short-replies-for-saved-files) |

Both edits run by default. Turning both off is an error unless you pass cuts.

For a local agent, [connect the local server](#setup-for-coding-agents-local-stdio-mcp) and call the two tools in order:

```json
[
  { "name": "edit_video", "arguments": { "inputPath": "/abs/path/update.mp4", "outputPath": "/abs/path/update-edited.mp4" } },
  { "name": "transcribe", "arguments": { "inputPath": "/abs/path/update-edited.mp4", "outputPath": "/abs/path/update-edited.srt" } }
]
```

For a folder of videos, run [one batch](#many-files-in-one-command) instead of repeating these calls. It needs 0.9.0 or later.

If a single call is cut short, the next one starts the edit over. If it then says the output already exists, the earlier call may have finished, so check that file first.

From Node.js in the repository root:

```js
import { editVideo, transcribe } from "./packages/tooldrawer/src/index.mjs";

const edit = await editVideo({ inputPath: "update.mp4", outputPath: "update-edited.mp4" });
await transcribe({ inputPath: edit.path, outputPath: "update-edited.srt" });
```

Play the MP4 and listen across the cuts before you share it.

<a id="cut-words-you-choose"></a>

#### Cut words you choose

This needs 0.12.0 or later. Use it for a false start, a repeated take or a sentence that should go. First list the words:

```sh
npx -y tooldrawer edit-video update.mp4 --analyze-only
```

```text
[0:03] 12:Uh,(filler) 13:it 14:boils 15:water 16:in 17:two 18:minutes. 19:(0.5s pause)
[0:06] 20:Um,(filler) 21:sorry, 22:let 23:me 24:start 25:over. 26:(0.5s pause)
```

Every word and long pause has a number. Pass the numbers that should go:

```sh
npx -y tooldrawer edit-video update.mp4 --cut 20-26 -o update-edited.mp4 --json
```

Over local MCP the same two calls are:

```json
[
  { "name": "edit_video", "arguments": { "inputPath": "/abs/path/update.mp4", "analyzeOnly": true } },
  { "name": "edit_video", "arguments": { "inputPath": "/abs/path/update.mp4", "cuts": [{ "from": 20, "to": 26 }], "outputPath": "/abs/path/update-edited.mp4" } }
]
```

- **Check what went.** `chosenCuts` repeats each range with the words it removed, and `chosenWords` counts them.
- **Every run starts from the original.** Pass all the cuts you want each time. Leave one out to put those words back.
- **Fillers and long pauses are cut too.** Add `--keep-fillers --keep-pauses` to remove only the words you chose.
- **The numbers belong to one file.** ToolDrawer saves them on this computer, so the second call does not listen again. If the video changes, or you run `tooldrawer cache clear`, list the words again. The saved list holds the transcript.

<a id="reframe-video-local"></a>

### 7. Reframe Video — `reframe-video` / MCP `reframe_video` (0.9.0 or later)

Crops a wide video to a vertical 9:16 MP4 (up to 1080x1920) that follows whoever is speaking. The length and sound stay the same, and so does the original file. A video can be up to 30 minutes long.

Install FFmpeg with libx264 and AAC plus ffprobe for local speaker tracking without Chrome. Use `--analyze-only --json` to check speaker choices before rendering. Chrome with H.264 encoding remains available as a fallback.

Prepare its models first (about 23 MB).

```sh
npx -y tooldrawer cache prepare reframe-video
npx -y tooldrawer reframe-video interview.mp4 -o interview-vertical.mp4 --json
```

To run it from this repository, use the [source checkout setup](#edit-video-from-a-source-checkout). `npm run build:video-cli` builds all three video tools.

The command above returns a [short receipt](#short-replies-for-saved-files) with `sceneCount`. Add `--full` for the whole reply, including `scenes`:

```json
{
  "ok": true,
  "tool": "reframe-video",
  "inputPath": "/abs/path/interview.mp4",
  "path": "/abs/path/interview-vertical.mp4",
  "outputPath": "/abs/path/interview-vertical.mp4",
  "width": 1080,
  "height": 1920,
  "originalWidth": 1920,
  "originalHeight": 1080,
  "durationSec": 5.2,
  "shots": 1,
  "speakerCuts": 0,
  "layout": "follow",
  "wholePictureScenes": 0,
  "scenes": [
    {
      "scene": 1,
      "start": 0,
      "end": 5.2,
      "layout": "follow",
      "speaker": "left",
      "people": [
        { "id": "s0p1", "side": "left", "speaking": true },
        { "id": "s0p2", "side": "right", "speaking": false }
      ],
      "why": "speaker"
    }
  ],
  "analysisCached": false,
  "bytes": 5242880,
  "sha256": "..."
}
```

`durationSec` is how long the new video plays, to the end of its picture or sound, whichever is later. With `--analyze-only` it is the original's length.

A 720p source saves at 720x1280. A 1080p or larger one saves at 1080x1920, unless `--size` (`720` or `1080`) overrides it. `scenes` lists each scene with its number, timing, layout (`follow`, `split`, `slides`, `fit`), framed `speaker` side (`left`, `right`, `middle` or `null`), present `people` (`speaking` is `null` when it was not checked, for example with one face in the picture), planner reason (`why`), and `edited: true` when modified by an override. `speakerCuts` counts the times the frame moved to another person inside a shot. `wholePictureScenes` counts scenes shown whole because there was nobody to follow. `layout` is what the result used: `follow`, `split`, `fit` or `mixed`.

A result can be saved and still need a look. These fields appear only then, in the short reply too:

- `warning` says in plain words what to check. The CLI also prints it.
- `speakerChecked: false` means the check of who is speaking could not finish. Scenes with several people follow the largest face instead, from `speakerCheckedTo` seconds on, or throughout if that field is missing. `fallbacks` gives the fixed reason `speaker_check_failed`. This analysis is not kept, so running the same command again tries again.
- `frozenSeconds` is about how long the picture stands still because that part of the original could not be read. Running it again does not help.

| CLI | Local MCP | What it does |
| --- | --- | --- |
| `<file>` | `inputPath` | The wide video. A vertical one exits `2`. |
| `-o`, `--out` | `outputPath` | Where to save the MP4. The default is `<name>-vertical.mp4` beside the input. Cannot be combined with `--analyze-only`. |
| `--mode auto` | `mode: "auto"` | Follow the speaker. This is the default. |
| `--mode split` | `mode: "split"` | Stack two people. A scene with one person keeps following them. |
| `--mode fit` | `mode: "fit"` | Keep the whole picture over a blurred copy. It needs no models. |
| `--size <720\|1080>` | `size: 720 \| 1080` | Force output width (`720x1280` or `1080x1920`). Default matches source resolution. |
| `--no-auto-split` | `autoSplit: false` | Disable automatic split screen during crosstalk in `auto` mode. |
| `--analyze-only` | `analyzeOnly: true` | Inspect detected `scenes` and speakers without encoding an MP4. The reply has `analyzedOnly: true` and no `path`. |
| `--overrides <json>` / `--overrides-file <path>` | `overrides: [...]` | Per-scene (`scene`) or time-range (`start`, `end`) overrides with `layout`, `speaker`, `offsetX` (`-1` to `1`) and `panel` (`0` top, `1` bottom). |
| `--analysis-out <path>` / `--analysis-in <path>` | *(automatic cache)* | Save raw analysis JSON (the reply gives its `analysisPath`) or reuse a saved analysis file without re-running ML. The file holds the size and SHA-256 of its video. `--analysis-in` exits `2` for any other video, a damaged file or one saved without them. A renamed or moved video still matches. `--mode fit` alone makes no analysis to save. If the file can't be saved, the video still is, and the reply has a `warning`. |
| `--no-analysis-cache` | *(cache always on)* | Bypass reading and writing the automatic local analysis cache. |
| `--overwrite` | `overwrite: true` | Replace an existing output. It never replaces the input. |
| `--offline` | `offline: true` | Fail instead of downloading missing models |
| `--full` | `full: true` | Return every field including `scenes` instead of the [short receipt](#short-replies-for-saved-files) |

#### Inspect scenes first, then override quickly from cache

Reframe Video automatically caches its gzipped ML analysis under `~/.cache/tooldrawer/reframe-analysis/` (owner-only permissions, cleared by `tooldrawer cache clear`). A changed video, model or analyzer is analyzed again. Inspect scenes once with `--analyze-only`, then apply `--overrides` to re-export without re-running the 23 MB ML worker:

```sh
npx -y tooldrawer reframe-video interview.mp4 --analyze-only --size 1080 --json
npx -y tooldrawer reframe-video interview.mp4 --overrides '[{"scene":2,"speaker":"right"},{"start":10,"end":15,"layout":"split"}]' --size 1080 -o interview-vertical.mp4 --json
```

When a shot has several people and no detected speech, `why` is `no-speech`. It is `not-heard`, and the reply has a `warning`, when the step that hears who is speaking failed. That analysis is not kept, so the next run listens again. The `speaker` field describes the person in frame. Choose `split` or `fit` to keep both people visible.

For a second edit, use the same video and these rules.

- **Send every override again, new ones last.** Each run starts from the automatic framing and remembers no earlier overrides. Where two overlap, the later one wins. It keeps an earlier `offsetX` unless it sets its own, picks a `speaker` or uses `fit`.
- **Scene numbers refer to the original analysis.** They count the scenes before any override. Use the same video and framing settings. If an override cut or joined scenes, the whole picture was fitted without analysis, or a check failed, `scene` is `null`. Copy that scene's `start` and `end` instead. A fresh analysis can put cuts in different places.
- **Keep the same `--mode`, `--size` and `--no-auto-split`.** They can change which scenes exist, and so their numbers. Times always mean the same part of the video.
- **Rounded times are fine.** An edge within 0.08 seconds of a scene edge moves onto it, so no frame or two of the old framing is left behind. The reply shows the times used.
- **Only a crop can move.** Use `offsetX` with follow or split. The bottom panel (`panel: 1`) needs a split screen. The command stops with exit code `2` if there is no matching crop.

Repeated `--analyze-only` calls on a cached video plan directly in Node without launching Chrome.

Cut the words first, then change the shape. Pass the `path` from each result to the next step:

```sh
npx -y tooldrawer edit-video talk.mp4 -o talk-edited.mp4 --json
npx -y tooldrawer reframe-video talk-edited.mp4 -o talk-vertical.mp4 --json
```

The choice of speaker can be wrong. Check `scenes` and watch the MP4 before you share it. For a visual preview, use the [browser tool](reframe-video.md). From Node.js, call `reframeVideo({ inputPath, outputPath, mode, size, autoSplit, analyzeOnly, overrides })`.

## Model caching and SHA-256 verification

Use `tooldrawer cache prepare speak --voice af_heart` to prepare one voice before going offline. Add `--no-compact` to require the standard Q8 model. Prepare `transcribe`, `upscale`, `cutout`, `edit-video` or `reframe-video` by name. Clean Audio uses a bundled runtime. The [local runtime test plan](local-runtime-plan.md) includes a speech and transcription walkthrough.

If the voice model returns silence or invalid samples, the command can retry the whole script once using the same verified weights and a different CPU calculation. That retry works offline. It can take longer and use more memory. The command saves the WAV only after all sentences succeed.

Local processes with the same cache directory take turns downloading each missing model. Each reader verifies the bytes. A cancelled waiter leaves the active download alone. It says so while it waits. The lock of a killed process on the same computer is taken over after about 2 seconds, and any other abandoned lock after 30. A download that stops part way leaves `.download-<sha256>.part`, and the next run asks the host for the rest and checks the hash of the whole file. If the cache is full or cannot be written, a tool warns once on stderr and uses the checked model from memory for that run, while `cache prepare` fails and says what to change. Cache status and clearing cover files named by the current manifest, and clearing also removes their unfinished downloads. Unrelated files, old revisions and other cache directories stay in place. Finish current commands before clearing to avoid repopulating the cache.


- **Cache directory**: defaults to `~/.cache/tooldrawer` (or `$XDG_CACHE_HOME/tooldrawer`). Override with `TOOLDRAWER_CACHE_DIR`.
- **Repo QA cache fallback** reuses weights in `dist/qa-models` after checking the regular cache. Setting `QA_MODEL_DIR` replaces the automatic fallback locations, even if that directory is empty. `npm run models -- --cache` fills `dist/qa-models` from R2 and checks every hash (large download).
- **Model sources**. Mirrored files come from `models.tooldrawer.app` and use the shared `src/tools/model-files.json` manifest. If the mirror fails, the pinned revision on Hugging Face is used. Image Upscaler uses the same Real-ESRGAN general v3 pin as the website and chat panels (`src/tools/upscale-model.json`, copied by `node scripts/sync-cli-shared.mjs`). Remove Fillers & Pauses’ and Reframe Video’s models also come from their publishers, with the website's pins ([Remove Fillers & Pauses](edit-video.md#model-files), [Reframe Video](reframe-video.md#model-files)). Downloads must pass byte count and SHA-256 verification before caching and use.
- **Offline runs**: pass `--offline` to the installed command once weights are cached. If you launch it with `npx`, [keep npm offline too](#work-offline-or-retry-a-download).
- **Inspect or clear cache**: `tooldrawer cache status --json` (and `tooldrawer cache clear`).

## Privacy

The tools process files locally. The calling agent can see results. In 0.9.0 or later, a saved transcript stays out of the reply unless the agent asks for it. In 0.8.1, `transcribe` returns the text, timed segments, SRT and WebVTT even when it saves a file. Budget for that before processing a folder with an older version. Reporting is off by default. See [optional usage reports](../packages/tooldrawer/README.md#optional-usage-reports) for the opt-in fields. Model downloads and the three connectivity checks in `doctor` use the network. Use `doctor --offline` to skip the checks.

## Maintaining the package

Read this before you change `packages/tooldrawer`. For the whole new-tool flow (web, hosted MCP, models) start with the [new tool playbook](new-tool-playbook.md). Hosted MCP tool rules live in [MCP tools](mcp-tools.md). Model hosting and hashes live in [model delivery](model-delivery.md).

### How the package is built

| File | Job |
| --- | --- |
| `bin/tooldrawer.mjs` | Entry point. Checks the Node version, then calls `runCli`. It loads before the check, so it can import only files an old Node can parse. |
| `src/catalog.mjs` | `LOCAL_TOOLS`: id, CLI name, MCP name, model, size and JSON Schema per tool. Feeds `list`, `schema`, help and the CLI's number limits. It imports only the voice list, so it starts fast. |
| `src/cli.mjs` | One `case` per command in `executeCli`, plus `COMMAND_HELP` and `COMMAND_ALIASES` (MCP name to CLI name). |
| `src/mcp-server.mjs` | One `server.registerTool` per tool, with a hand-written zod schema. Heavy calls go through `enqueueInference` and run in the child process (`jobs.run`). Results go through `toolReply`. |
| `src/mcp-batch.mjs` | Read-only batch previews run in the server. Executions use the worker and return a link to the saved output list. |
| `src/tools/<tool>.mjs` | The tool itself. Takes `{ inputPath, outputPath, offline, signal, onProgress }`, returns plain JSON with `tool`, `path`, `bytes`, `sha256`. |
| `src/core/composition.mjs` | What each tool opens and saves, its one-sentence purpose and a useful next step. |
| `src/core/receipt.mjs` | The fields each tool may put in a short receipt, and the complete reply without raw bytes. |
| `src/core/batch-*.mjs` | Plans a batch and runs each step. `LOAD` in `batch-execute.mjs` is the one list of tool functions. |
| `src/job-worker.mjs` | The MCP server's child process (`src/core/jobs.mjs`). It holds the models and ends after 2 idle minutes, so an open server gives their memory back. After a call that was cut short it waits 10 minutes. The next call starts a new one. The CLI runs tools directly. |
| `src/core/` | Shared plumbing: `assets.mjs` (verified downloads and cache), `prepare.mjs` (`cache prepare` targets), `doctor.mjs` (`tooldrawer doctor` checks), `errors.mjs` (error and exit codes), `io.mjs` (output path checks, atomic `0600` writes), `model-lock.mjs`. |
| `src/core/tool-contract.mjs` | First-party `defineTool` contract: catalog-shaped spec, CLI/MCP argument mapping, validation, cancellation, receipts and `inspectRegisteredTools`. |
| `src/install.mjs` | `tooldrawer install`: finds clients, plans, asks, applies and checks. |
| `src/shared/` | Byte-for-byte copies of web app files. Never edit them here. |
| `src/index.mjs` | Programmatic exports, including `defineTool`. |

The CLI shares code and mirrored models with the web app through `src/shared/`. `scripts/sync-cli-shared.mjs` lists each pair (`SHARED_FILES`) and copies them. That includes `src/tools/model-files.json`, so the CLI downloads the same hashed R2 objects as the browser. Inference code (ONNX Runtime Node, sharp) is separate from the browser code.

### Add a tool to the CLI and stdio MCP

Design the command and MCP schema alongside the panel. Follow the [agent-first product rules](app-design.md#agent-first-product-rules). For a new file-producing tool, document which output field the next command can use, keep the saved-file response small and make reading the contents a separate choice.

1. **Prepare the model.** For models served from R2, the model must already be in `src/tools/model-files.json` and on R2. See [model delivery](model-delivery.md).
2. **Share pure-JS helpers.** Add each `[webPath, packagePath]` pair to `SHARED_FILES` in `scripts/sync-cli-shared.mjs`. If the file imports browser-only code, add a `TRANSFORMS` entry. Then run `node scripts/sync-cli-shared.mjs`.
3. **Write `src/tools/<tool>.mjs`.** Prefer `defineTool` from `src/core/tool-contract.mjs` so the spec carries catalog fields, `run`, receipts and cancellation. `runDeclaredTool` in that file applies the same validation, AbortSignal, privacy and output checks as the shipped commands. Load weights only with `fetchAsset(modelKey, fileName, { offline, onProgress, signal })`. Copy the path check and the save from `cutout.mjs`: `resolveOutputPath` and `assertOutputPathAllowed` before any slow work, `writeOutputFile` at the end. They never replace the input, and never replace another file unless `overwrite` is true. `atomicWriteFile` alone replaces both. Throw `inputError`, `networkError` or `unsupportedError` from `src/core/errors.mjs` so exit codes stay right. Never upload user input.
4. **Add the catalog entry** to `LOCAL_TOOLS` in `src/catalog.mjs`. Copy the frozen fields from `defineTool`. Set `cliName` (kebab-case), `mcpName` (snake_case) and `mcpEmptyInput` with the tool's web page. Write `jsonSchema.input` and `jsonSchema.output`. Add the tool to `src/core/composition.mjs`, `src/core/receipt.mjs` and `LOAD` in `src/core/batch-execute.mjs`. `inspectRegisteredTools` in `src/core/tool-contract.mjs` checks every catalog entry.
5. **Add the CLI command.** In `src/cli.mjs` add a `case` to the `switch` in `executeCli` (copy `cutout`) and a `COMMAND_HELP` entry. The MCP name works as a command on its own. Import the tool lazily inside the `case`. Support `--json`, `--full`, `--quiet`, `--offline` and `-o`.
6. **Add the MCP tool.** In `src/mcp-server.mjs` add `server.registerTool` with a `z.strictObject` schema whose keys, `minimum`, `maximum` and `enum` match the catalog. Make every field optional, `inputPath` too. A call with `{}` asks how to do the job on the website and gets the page from `mcpEmptyInput`, so say what to do there in the `browser` list. Run the tool with `jobs.run` inside `enqueueInference`. Pick `WRITE_LOCAL_ANNOTATIONS` for any tool with an `outputPath` (it replaces a file there, so it is destructive). A tool that writes nothing or reaches a public site needs its own set. Override `idempotentHint: false` if each call makes a new file. Write the description as: purpose; `Use it` for when; `Not for` with the sibling tool to use instead; what downloads or leaves the machine; and what it `Returns`. `test/mcp-quality.test.mjs` enforces this for every listed tool.
7. **Let people prepare it offline.** Add the model files to `PREPARE_TARGETS` in `src/core/assets.mjs`.
8. **Export it** from `src/index.mjs`. `test/composition.test.mjs` then names any place in steps 4, 7 and 8 you missed.
9. **Update the lists kept by hand.** Some tests keep a list or an example for each tool and fail until you add yours. Run `npm test --prefix packages/tooldrawer` and `node --test tests/agent-discovery.test.mjs tests/install-configs.test.mjs tests/local-package.test.mjs` to find them. Then add the tool to this doc and `packages/tooldrawer/README.md`.
10. **Wire headless discovery.** When a release puts the command on npm, take the id out of `NOT_ON_NPM` in `src/worker/install-md.js` and add a `LOCAL_CLI_EXAMPLES` entry keyed by the web tool id in `src/connectors.js`. The hosted `/mcp` returns it as `localCli`. Add the command to `public/.well-known/agent-skills/tooldrawer/SKILL.md` and run `node scripts/build-agent-skills.mjs`, which updates the digest and the package's copy. `tests/agent-discovery.test.mjs` passes every `localCli`, skill and `llms.txt` command through the CLI's own argument parser, so a wrong command or flag fails `npm run check`. Still run the command once yourself to see real output.
11. **Test with real output.** Add an end-to-end case to `test/e2e.test.mjs` that checks the file itself (audio length, pixels, text), not only `ok: true`. Run the commands below.

### Add an option

1. Add it to `jsonSchema.input` in `src/catalog.mjs` with a description. The CLI reads its number limits from there.
2. Add the same name and limits to the zod schema in `src/mcp-server.mjs`. Don't give zod a default. A call with `{}` has to stay empty, and `speak` keeps an earlier take's settings for whatever is left out.
3. Add the flag in `src/cli.mjs`: in `parseArgs`, in `COMMAND_HELP` and in the call to the tool. Write the name in kebab case. If the flag has another name, say so in the catalog description, as in `(CLI: --keep-ms)`.
4. Add it to the parameters of the tool function in `src/tools/<tool>.mjs`.

`test/options.test.mjs` names any place you missed.

### Commands to run

```sh
npm ci --prefix packages/tooldrawer                  # package deps (separate from root)
npm run build:video-cli                              # browser code for edit-video and reframe-video (needs root npm ci)
node scripts/sync-cli-shared.mjs --check             # shared files match the web app
node --test packages/tooldrawer/test/cli.test.mjs    # CLI contract, no model downloads
node --test packages/tooldrawer/test/cache.test.mjs  # cache and lock logic, mocked fetch
node --test packages/tooldrawer/test/mcp-quality.test.mjs  # tool definitions and annotations, network blocked
npm test --prefix packages/tooldrawer                # all suites; e2e and mcp-stdio download ~90 MB of models, and ~600 MB more where ffmpeg and a Chrome that saves MP4 are installed
```

Without models, `node packages/tooldrawer/bin/tooldrawer.mjs list --json` and `schema`, `list` and `cache status` still run. Set `TOOLDRAWER_CACHE_DIR` to a scratch folder to keep test caches out of your home cache.

### Rules and what enforces them

| Rule | Enforced by |
| --- | --- |
| `src/shared/` matches the web files | `node scripts/sync-cli-shared.mjs --check`. Included in `npm run check`. |
| Every option has one name and the same limits in the catalog, over MCP and in the CLI, is in `--help` and reaches the tool | `test/options.test.mjs`. |
| Every catalog tool satisfies the first-party contract (metadata, schema, CLI/MCP mapping, receipts, cancellation, output checks) | `test/tool-contract.test.mjs`. |
| Every MCP tool states purpose, when to use it and not, side effects and return value, with explicit, accurate annotations; `tools/list` downloads nothing | `test/mcp-quality.test.mjs`. |
| `{}` gets each tool's web page and what to do there, and starts no work | `test/mcp-quality.test.mjs`. `tests/agent-discovery.test.mjs` compares the page with the website's. |
| Every MCP tool scores at least 4.5 of 5 on the directory rubric and near siblings point to each other with "(use <tool>)" | `test/mcp-quality.test.mjs` with the hosted grader in `scripts/tool-grade`; `npm run tools:grade -- --server local -v` explains each score ([tool grading](tool-grading.md)). |
| The Docker image installs the package, runs `tooldrawer mcp` as a non-root user and fetches no models | `tests/docker-image.test.mjs`, part of `npm run check`. No test builds the image. |
| `--json` prints one JSON object and right exit codes | `test/cli.test.mjs`. |
| Every catalog tool has a composition, a short receipt, a batch step, an export and `cache prepare` | `test/composition.test.mjs`. |
| No tool replaces an existing file or its own input | `test/output-safety.test.mjs`, for every tool in `LOCAL_TOOLS`. |
| Downloads match size and SHA-256 | `fetchAsset` in `src/core/assets.mjs`, at runtime. `test/cache.test.mjs`. |
| `server.json` version equals root `package.json` version | `tests/server-manifest.test.mjs`, part of `npm run check`. |
| `packages/tooldrawer/package.json` version matches `server.json`, and npm already has that version with the same files | `scripts/release.mjs` stops before the site deploys or main moves (`tests/release-package.test.mjs`). |
| `localCli`, `llms.txt`, `llms-full.txt` and agent skill commands exist in the CLI with valid flags; the skill names every tool and call; its digest is current; `/mcp` lists 11 media tools plus discovery and routing, `/mcp/claude` lists Speech to Text plus those helpers | `tests/agent-discovery.test.mjs`, part of `npm run check`. |
| Listing drafts, `server.json`, Docker catalog files and `?via=` labels match the live eleven-tool catalog | `tests/listings.test.mjs`, part of `npm run check`. |
| Every client's install command, config file and one-click link reaches `https://tooldrawer.app/mcp` or `npx -y --ignore-scripts --fetch-retries=0 tooldrawer@latest mcp`, and the READMEs, `llms-install.md`, this doc and `/install` match `CLIENT_SETUP` in `src/client-setup.js` | `tests/install-configs.test.mjs`, part of `npm run check`. `node scripts/verify-client-configs.mjs` adds both servers with each client CLI installed on the machine and lists their tools. |
| `npx -y <tarball>` and `npx -y <tarball> mcp` work from an empty npm cache on Linux, macOS and Windows, and in a clean `node:22-bookworm-slim` container as a non-root user | `scripts/verify-local-package.mjs` and the container job in `.github/workflows/local-package.yml`. |

The root check runs the shared-file and package tests. Run the package commands separately when working on this code.

### Versions and publishing

- The tarball carries the MCP SDK, zod and everything they need (`bundleDependencies`), so an install never resolves them from npm. A security fix in one of them therefore needs a ToolDrawer release. npm packs them from `node_modules`: run `npm ci --prefix packages/tooldrawer` first. `npm pack` stops if they are missing.
- Keep three versions equal: root `package.json`, `server.json` (twice) and `packages/tooldrawer/package.json`. Code never repeats the number: the Worker, panel and site read it from `src/version.js` (root `package.json`), and the CLI and local MCP server read it from `packages/tooldrawer/src/version.mjs` (the package's own `package.json`). `tests/version.test.mjs` fails on a hard-coded copy.
- The [npm publishing workflow](distribution.md#publish-the-cli-from-an-agent) and website release are subject to the [publishing hold](distribution.md#publishing-hold). The npm workflow accepts only 0.12.0, and only the owner can ask for it.
- The site tells agents to run `npx -y tooldrawer`, so publish the package first. `npm run release` runs `npm view tooldrawer@<version> version` and stops until npm has the version in `packages/tooldrawer/package.json`. It then packs both copies and compares every file. The same version with different files stops the release, unless the owner passes `--allow-package-drift "<reason>"`, which is printed and saved in the release tag. Shared files such as `model-files.json` are in the package, so changing one means a new package version.
- Publishing to npm or the MCP Registry is a production release. Do it only when the owner explicitly asks. Never run `npm publish` on your own. `npm pack --dry-run` inside `packages/tooldrawer` is safe and shows the files that would ship.
