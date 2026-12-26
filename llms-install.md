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

Version 0.10.0 or later has nine calls: `speak`, `transcribe`, `cutout`, `clean_audio`, `upscale`, `edit_video`, `reframe_video`, `add_captions` and `run_batch`. `upscale` needs 0.6.0 or later, `edit_video` needs 0.8.0 or later, and `reframe_video` and `run_batch` need 0.9.0 or later. For all video options use Google Chrome on Mac or Windows. Short MP4 jobs can also use FFmpeg with limited options. `edit_video` cuts ums and long pauses. From 0.12.0 it also cuts chosen words: call it with `analyzeOnly`, then with `cuts`. To pick words on screen, use the [browser editor](https://tooldrawer.app/edit-video). To put captions on the picture, use [Add Captions](https://tooldrawer.app/add-captions). The local call is `add_captions` in 0.10.0 or later. `run_batch` runs the same steps over [many files](docs/agent-cli.md#many-files-in-one-command). Models download once on first use and cache in `~/.cache/tooldrawer`. ToolDrawer processes files on that computer. The client receives the tool result and may share it with its provider.

To check the install, list the server's tools and confirm all nine appear. If `run_batch` is missing, the copy is older than 0.9.0. Check that the client starts `tooldrawer@latest`, as above, and restart it. If the client says disconnected or timed out, the download may still be running. Wait a minute and check again. The npm package at 0.6.0 also exposes [five other calls](docs/agent-cli.md#which-tools-are-installed). A YouTube URL lookup contacts YouTube. Version 0.6.0 replaces an existing output file, and even the input file if you give the same path. Always use a new output name.

The hosted server also lists `find_moments`, `identify_speakers` and `remove_music`. Those three run in a panel or the browser. They are not in the npm package yet, so this local server will not list them.

The same tools run without an MCP client. This round trip makes a voiceover and reads it back:

```sh
npx -y tooldrawer speak "The red kite sailed over the dunes." -o voiceover.wav --json
npx -y tooldrawer transcribe voiceover.wav --json
```

## Hosted server

Add `https://tooldrawer.app/mcp` as a remote server with Streamable HTTP and no authentication. Each tool opens a panel where the person chooses files on their own device. In clients that do not show panels, each tool returns a link to the same tool in the browser. The hosted server lists eleven panels plus `find_tool` and `open_tool`.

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

Check that `tools/list` includes `transcribe_audio`. Call it with `{}` and look for a panel or a `webUrl`. That confirms the handoff. The person still needs to select a recording. Keep private text out of chat and hosted arguments.

[Client settings](docs/listings/install-links.md#links-by-client) · [CLI reference](docs/agent-cli.md)
