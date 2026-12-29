# Installing ToolDrawer for an AI agent

Ask where the file lives. Choose the local server when the agent needs to read or write files on its machine. Choose the hosted server when the person wants to use a panel. ToolDrawer needs no account or key. Confirm the choice before changing client settings.

## Local server

Requires Node.js 20.12 or later. Run this once and wait for it to finish. It downloads about 160 MB, longer than many clients wait on a first start.

```sh
npx -y --ignore-scripts tooldrawer@latest --version
```

Then add this to the client's MCP settings:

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

Or add it from the terminal:

```sh
claude mcp add --scope user tooldrawer-local -- npx -y --ignore-scripts --fetch-retries=0 tooldrawer@latest mcp
codex mcp add tooldrawer-local -- npx -y --ignore-scripts --fetch-retries=0 tooldrawer@latest mcp
gemini mcp add -s user tooldrawer-local npx -y --ignore-scripts --fetch-retries=0 tooldrawer@latest mcp
```

Version 0.10.0 lists nine calls: `speak`, `transcribe`, `cutout`, `clean_audio`, `upscale`, `edit_video`, `reframe_video`, `add_captions` and `run_batch`. `upscale` needs 0.6.0 or later, `edit_video` needs 0.8.0 or later, and `reframe_video` and `run_batch` need 0.9.0 or later. For all video options use Google Chrome on Mac or Windows. Short MP4 jobs can also use FFmpeg with limited options. `edit_video` cuts ums and long pauses. Cutting chosen words needs a newer version that isn’t published yet. To pick words on screen, use the [browser editor](https://tooldrawer.app/edit-video). To put captions on the picture, use [Add Captions](https://tooldrawer.app/add-captions). The local call is `add_captions` in 0.10.0 or later. `run_batch` runs the same steps over [many files](docs/agent-cli.md#many-files-in-one-command). Models download once on first use and cache in `~/.cache/tooldrawer`. ToolDrawer processes files on that computer. The client receives the tool result and may share it with its provider.

Restart the client, open a new conversation and check `tools/list` on `tooldrawer-local` for the calls the job needs. If a call is missing, check the installed version and any client tool filters. Check that the client starts `tooldrawer@latest` as above. If the client says disconnected or timed out, the download may still be running. Wait a minute and check again. The npm package at 0.6.0 also exposes [five other calls](docs/agent-cli.md#which-tools-are-installed). A YouTube URL lookup contacts YouTube. Version 0.6.0 replaces an existing output file, and even the input file if you give the same path. Always use a new output name.

Version 0.11.0 adds `find_moments`, `identify_speakers` and `remove_music` locally. The hosted calls with the same names open panels where the person chooses a file.

### Check a voiceover and its subtitles

Start in an empty folder. The first command downloads the package and a voice model.

```sh
npx -y --ignore-scripts tooldrawer@latest speak "The red kite sailed over the dunes." -o kite.wav --json
```

Only continue if the command returns `ok: true` and saves the new WAV. Run this in the same folder. The first transcription downloads a second model.

```sh
npx -y --ignore-scripts tooldrawer@latest transcribe kite.wav --format srt -o kite.srt --json
```

With local MCP, call `speak` with the sentence as `text` and the full path for `kite.wav` as `outputPath`. Check that `isError` is not true and `structuredContent.path` points to the new WAV. Pass this path to `transcribe` as `inputPath`, with `format: "srt"` and the full path for `kite.srt` as `outputPath`. Check that both files open, all seven words are present and the cue fits the audio. Review punctuation. Return both paths.

While connected, run both lines to save the package and the two models.

```sh
npx -y --ignore-scripts tooldrawer@latest cache prepare speak --voice af_heart
npx -y --ignore-scripts tooldrawer@latest cache prepare transcribe
```

To stay offline, add `--offline` just after `npx` for npm and again at the end of each command for ToolDrawer. If npm reports `ENOTCACHED`, reconnect and run both preparation lines. If only the transcription model is missing, keep the WAV, prepare `transcribe` and repeat just the subtitle command. For an installed local MCP server, set `offline: true` on both calls.

For a folder, read the [narration](https://tooldrawer.app/.well-known/agent-skills/free-text-to-speech/SKILL.md) and [subtitle](https://tooldrawer.app/.well-known/agent-skills/subtitle-generator/SKILL.md) skills. The [agent skills guide](docs/agent-skills.md) explains how clients discover workflows.

## Hosted server

Follow the [ChatGPT](https://tooldrawer.app/install#chatgpt) or [Claude](https://tooldrawer.app/install#claude) steps. Add `https://tooldrawer.app/mcp` as a remote server with Streamable HTTP and no authentication. Each tool opens a panel where the person chooses files on their own device. In clients that do not show panels, each tool returns a link to the same tool in the browser. The hosted server lists eleven panels plus `find_tool` and `open_tool`.

`tools/list` should include these eleven live tools, plus `find_tool` and `open_tool`:

- `read_aloud`: [Text to Speech](https://tooldrawer.app/voice)
- `transcribe_audio`: [Speech to Text](https://tooldrawer.app/transcribe)
- `clean_audio`: [Clean Up Audio](https://tooldrawer.app/clean-audio)
- `cutout`: [Background Remover](https://tooldrawer.app/cutout)
- `upscale`: [Image Upscaler](https://tooldrawer.app/upscale)
- `edit_video`: [Remove Fillers & Pauses](https://tooldrawer.app/edit-video)
- `add_captions`: [Add Captions](https://tooldrawer.app/add-captions)
- `reframe_video`: [Reframe Video](https://tooldrawer.app/reframe-video)
- `find_moments`: [Find Video Moments](https://tooldrawer.app/find-moments)
- `identify_speakers`: [Identify Speakers](https://tooldrawer.app/identify-speakers)
- `remove_music`: [Remove Background Music](https://tooldrawer.app/remove-music)

```sh
claude mcp add --transport http --scope user tooldrawer https://tooldrawer.app/mcp
codex mcp add tooldrawer --url https://tooldrawer.app/mcp
gemini mcp add -s user --transport http tooldrawer https://tooldrawer.app/mcp
```

Check that `tools/list` includes `transcribe_audio`. Call it with `{}` and look for a panel or a `webUrl`. That confirms the handoff. Have the person try the 11-second sample, replay the last line against the transcript and save the TXT file. Keep private text out of chat and hosted arguments.

[Client settings](docs/listings/install-links.md#links-by-client) · [CLI reference](docs/agent-cli.md)
