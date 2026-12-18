# Install links for MCP clients

Generated and round-trip checked on December 18, 2026. Each link only opens the client's own review dialog; nothing installs until the person confirms. Recheck a client's format before adding a link to a public page.

Two entries are used everywhere:

| Name | Connects to | Runs work |
| --- | --- | --- |
| `tooldrawer` | Remote Streamable HTTP `https://tooldrawer.app/mcp`, no auth | Clients without inline panels get a `webUrl` for the standalone tool, which processes files in the browser |
| `tooldrawer-local` | `npx -y tooldrawer mcp` over stdio, Node.js 20.10 or newer | Nine tools on local files, models downloaded once to the machine |

GitHub and npm READMEs only keep `https` links. Use the Cursor and VS Code web links there. The `cursor://`, `vscode:`, `lmstudio://` and `goose://` links work on web pages and in docs viewed outside GitHub.

The site's setup offers ChatGPT, Claude, Copy URL, terminal commands and an LM Studio link. Cursor and VS Code buttons were removed on purpose in commit 8083566. These links are for READMEs and listings. Putting them back on the site is a separate design decision.

## README block

In `README.md` under **Quick start**, the first section a visitor sees. **Connect ToolDrawer** points back to it:

```markdown
[![Install in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/install-mcp?name=tooldrawer&config=eyJ1cmwiOiJodHRwczovL3Rvb2xkcmF3ZXIuYXBwL21jcCJ9)
[![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_ToolDrawer-0098FF?logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522tooldrawer%2522%252C%2522type%2522%253A%2522http%2522%252C%2522url%2522%253A%2522https%253A%252F%252Ftooldrawer.app%252Fmcp%2522%257D)
[![Install in VS Code Insiders](https://img.shields.io/badge/VS_Code_Insiders-Install_ToolDrawer-24bfa5?logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect?url=vscode-insiders%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522tooldrawer%2522%252C%2522type%2522%253A%2522http%2522%252C%2522url%2522%253A%2522https%253A%252F%252Ftooldrawer.app%252Fmcp%2522%257D)
```

At the top of `packages/tooldrawer/README.md`, under the tagline. It shows on npm after the next package release:

```markdown
[![Install in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/install-mcp?name=tooldrawer-local&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInRvb2xkcmF3ZXIiLCJtY3AiXX0%3D)
[![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_tooldrawer--local-0098FF?logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522tooldrawer-local%2522%252C%2522type%2522%253A%2522stdio%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522tooldrawer%2522%252C%2522mcp%2522%255D%257D)
```

In `README.md` under **Listings**, the connector score badge:

```markdown
[![ToolDrawer MCP connector](https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer/badges/score.svg)](https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer)
```

## Links by client

### Cursor

Web link, base64 JSON in `config`. It opens Cursor's install dialog.

- Remote: https://cursor.com/install-mcp?name=tooldrawer&config=eyJ1cmwiOiJodHRwczovL3Rvb2xkcmF3ZXIuYXBwL21jcCJ9
- Local: https://cursor.com/install-mcp?name=tooldrawer-local&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInRvb2xkcmF3ZXIiLCJtY3AiXX0%3D
- App deeplink, remote: `cursor://anysphere.cursor-deeplink/mcp/install?name=tooldrawer&config=eyJ1cmwiOiJodHRwczovL3Rvb2xkcmF3ZXIuYXBwL21jcCJ9`

Button images: `https://cursor.com/deeplink/mcp-install-dark.svg` and `https://cursor.com/deeplink/mcp-install-light.svg`.

### VS Code and VS Code Insiders

URL-encoded JSON with `name`. VS Code opens the server details editor for review. `vscode.dev/redirect` turns the `vscode:` link into an `https` link and was checked to return the exact `vscode:` URL.

- Remote: https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522tooldrawer%2522%252C%2522type%2522%253A%2522http%2522%252C%2522url%2522%253A%2522https%253A%252F%252Ftooldrawer.app%252Fmcp%2522%257D
- Local: https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522tooldrawer-local%2522%252C%2522type%2522%253A%2522stdio%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522tooldrawer%2522%252C%2522mcp%2522%255D%257D
- Insiders remote: https://vscode.dev/redirect?url=vscode-insiders%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522tooldrawer%2522%252C%2522type%2522%253A%2522http%2522%252C%2522url%2522%253A%2522https%253A%252F%252Ftooldrawer.app%252Fmcp%2522%257D
- Insiders local: https://vscode.dev/redirect?url=vscode-insiders%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522tooldrawer-local%2522%252C%2522type%2522%253A%2522stdio%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522tooldrawer%2522%252C%2522mcp%2522%255D%257D
- Deeplink, remote: `vscode:mcp/install?%7B%22name%22%3A%22tooldrawer%22%2C%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Ftooldrawer.app%2Fmcp%22%7D`

`vscode:mcp/by-name/io.github.r3dbars/tooldrawer` would open the gallery entry. VS Code's default gallery did not list ToolDrawer on December 18, 2026, so do not use it yet.

### LM Studio

Base64 JSON, same object as Cursor. The site already uses the remote link.

- Remote: `lmstudio://add_mcp?name=tooldrawer&config=eyJ1cmwiOiJodHRwczovL3Rvb2xkcmF3ZXIuYXBwL21jcCJ9`
- Local: `lmstudio://add_mcp?name=tooldrawer-local&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInRvb2xkcmF3ZXIiLCJtY3AiXX0%3D`

Button images: `https://files.lmstudio.ai/deeplink/mcp-install-light.svg` and `-dark.svg`.

### Goose

URL-encoded query parameters. `timeout` is 300 seconds because first use downloads a model.

- Remote: `goose://extension?url=https%3A%2F%2Ftooldrawer.app%2Fmcp&type=streamable_http&id=tooldrawer&name=ToolDrawer&description=Voiceovers%2C%20transcripts%2C%20cleaner%20audio%2C%20cutouts%20and%20redaction&timeout=300`
- Local: `goose://extension?cmd=npx&arg=-y&arg=tooldrawer&arg=mcp&id=tooldrawer-local&name=ToolDrawer%20local&description=Nine%20media%20and%20document%20tools%20on%20local%20files&timeout=300`

### Clients without install links

Paste these into the client's settings.

**Zed** · `settings.json`:

```json
{
  "context_servers": {
    "tooldrawer": { "url": "https://tooldrawer.app/mcp" },
    "tooldrawer-local": { "command": "npx", "args": ["-y", "tooldrawer", "mcp"] }
  }
}
```

Zed asks remote servers without an `Authorization` header to sign in through MCP OAuth. ToolDrawer has no OAuth, so check that Zed connects without a prompt before recommending it.

**Windsurf, now Devin Desktop** · Shows servers from configured MCP registries in its MCP list. Our official registry entry is the listing. For manual setup use the client's MCP config reference; the field names changed with the rename, so check them before publishing a snippet.

**Cline** · MCP Servers → Remote Servers → add `https://tooldrawer.app/mcp` with Streamable HTTP. Its marketplace is in [community directories](README.md#cline-marketplace).

**Claude Code, Codex CLI, Gemini CLI, OpenClaw** · Commands are in [the agent CLI guide](../agent-cli.md) and the README.

## Regenerate

The links come from the config objects in the table above. To check a link, decode it:

```sh
node -e 'const u=new URL(process.argv[1]);console.log(Buffer.from(u.searchParams.get("config"),"base64").toString())' '<cursor or lmstudio link>'
node -e 'const u=new URL(process.argv[1]);console.log(decodeURIComponent(u.searchParams.get("url").split("install?")[1]))' '<vscode.dev link>'
```
