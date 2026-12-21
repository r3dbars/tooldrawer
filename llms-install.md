# Installing ToolDrawer for an AI agent

Ask where the file lives. Choose the local server when the agent needs to read or write files on its machine. Choose the hosted server when the person wants to use a panel. ToolDrawer needs no account or key. Confirm the choice before changing client settings.

## Local server

Requires Node.js 20.10 or later. Add this to the client's MCP settings:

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

Or add it from the terminal:

```sh
claude mcp add --scope user tooldrawer-local -- npx -y tooldrawer mcp
codex mcp add tooldrawer-local -- npx -y tooldrawer mcp
gemini mcp add -s user tooldrawer-local npx -y tooldrawer mcp
```

Look for the five calls shared with this checkout, `speak`, `transcribe`, `cutout`, `clean_audio` and `upscale`. `upscale` needs version 0.6.0 or later. Models download once on first use and cache in `~/.cache/tooldrawer`. ToolDrawer processes files on that computer. The client receives the tool result and may share it with its provider.

To check the install, run `npx -y tooldrawer --version`, then list the server's tools and confirm all five appear. The npm package at 0.6.0 also exposes [five other calls](docs/agent-cli.md#which-tools-are-installed). A YouTube URL lookup contacts YouTube. The first start can take a minute while `npx` fetches the package.

The same tools run without an MCP client. This round trip makes a voiceover and reads it back:

```sh
npx -y tooldrawer speak "The red kite sailed over the dunes." -o voiceover.wav --json
npx -y tooldrawer transcribe voiceover.wav --json
```

## Hosted server

Add `https://tooldrawer.app/mcp` as a remote server with Streamable HTTP and no authentication. Each tool opens a panel where the person chooses files on their own device. In clients that do not show panels, each tool returns a link to the same tool in the browser.

```sh
claude mcp add --transport http --scope user tooldrawer https://tooldrawer.app/mcp
codex mcp add tooldrawer --url https://tooldrawer.app/mcp
gemini mcp add -s user --transport http tooldrawer https://tooldrawer.app/mcp
```

Check that `tools/list` includes `transcribe_audio`. Call it with `{}` and look for a panel or a `webUrl`. That confirms the handoff. The person still needs to select a recording. Keep private text out of chat and hosted arguments.

[Client settings](docs/listings/install-links.md#links-by-client) · [CLI reference](docs/agent-cli.md)
