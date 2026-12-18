# Installing ToolDrawer for an AI agent

ToolDrawer needs no account, API key or environment variable. Choose the local server for work on files, or the hosted server for interactive panels in chat.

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

The server runs ten tools on local files: `speak`, `transcribe`, `cutout`, `clean_audio`, `upscale`, `ocr`, `redact`, `youtube_transcript`, `convert_image` and `image_info`. Models download once on first use and cache in `~/.cache/tooldrawer`. Files stay on the computer.

To check the install, list the server's tools and confirm all ten appear. The first start can take a minute while `npx` fetches the package.

The same tools run without an MCP client:

```sh
npx -y tooldrawer speak "Your script here" -o voiceover.wav --json
```

## Hosted server

Add `https://tooldrawer.app/mcp` as a remote server with Streamable HTTP and no authentication. Each tool opens a panel where the person chooses files on their own device. In clients that do not show panels, each tool returns a link to the same tool in the browser.

More commands for specific clients are in the [CLI and local MCP guide](docs/agent-cli.md).
