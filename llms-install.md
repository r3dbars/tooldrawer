# Installing ToolDrawer for an AI agent

ToolDrawer is free and needs no account, API key or environment variable. Choose the local server for work on files, or the hosted server for interactive panels in chat.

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

The server runs ten tools on local files: `speak`, `transcribe`, `cutout`, `clean_audio`, `upscale`, `ocr`, `redact`, `youtube_transcript`, `convert_image` and `image_info`. `upscale` needs version 0.6.0 or later. Models download once on first use and cache in `~/.cache/tooldrawer`. Files stay on the computer.

To check the install, run `npx -y tooldrawer --version`, then list the server's tools and confirm all ten appear. The first start can take a minute while `npx` fetches the package.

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

More commands for specific clients are in the [CLI and local MCP guide](docs/agent-cli.md).
