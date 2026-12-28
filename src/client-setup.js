// One source for every MCP client's setup. The /install page, the READMEs, llms-install.md,
// docs/agent-cli.md and docs/listings/install-links.md are checked against it by
// tests/install-configs.test.mjs. `verified` says how each entry was proven:
// "run" means the client added the server on a test machine and listed its tools
// (scripts/verify-client-configs.mjs, last run on CLIENTS_RUN in src/setup-prompt.js); "docs" means
// it follows the client's official docs at `docs`, read on CLIENTS_CHECKED, and every link decodes
// back to the same config.
// Server-side and tooling only: importing it from browser code grows the page bundle.
import {
  CHATGPT_PLUGINS_URL, CLAUDE_CONNECTORS_URL, CLIENT_COMMANDS, HOSTED_MCP_URL, LOCAL_NAME, LOCAL_STDIO,
  REMOTE_NAME, SETUP,
} from "./connectors.js";

export const CLIENTS_CHECKED = "2026-12-18"; // official docs read

const base64Json = value => btoa(JSON.stringify(value));
const remoteEntry = { url: HOSTED_MCP_URL };
const localEntry = { command: LOCAL_STDIO.command, args: [...LOCAL_STDIO.args] };

// One-click links. Each one only opens the client's own review dialog.
export const INSTALL_LINKS = Object.freeze({
  cursor: (name, config) => "https://cursor.com/install-mcp?name=" + name + "&config=" + encodeURIComponent(base64Json(config)),
  cursorApp: (name, config) => "cursor://anysphere.cursor-deeplink/mcp/install?name=" + name + "&config=" + encodeURIComponent(base64Json(config)),
  vscode: (name, config, scheme = "vscode") =>
    "https://vscode.dev/redirect?url=" + encodeURIComponent(scheme + ":mcp/install?" + encodeURIComponent(JSON.stringify({ name, ...config }))),
  lmstudio: (name, config) => "lmstudio://add_mcp?name=" + name + "&config=" + encodeURIComponent(base64Json(config)),
  goose: params => "goose://extension?" + params.map(([key, value]) => key + "=" + encodeURIComponent(value)).join("&"),
});

// Goose shows this when it asks to add the server.
const GOOSE_DESCRIPTION = "Voiceovers, transcripts, cleaner audio, cutouts, upscaling, captions, video, speakers and music";
const gooseRemote = [
  ["url", HOSTED_MCP_URL], ["type", "streamable_http"], ["id", REMOTE_NAME], ["name", "ToolDrawer"],
  ["description", GOOSE_DESCRIPTION + "."], ["timeout", "300"],
];
const gooseLocal = [
  ["cmd", LOCAL_STDIO.command], ...LOCAL_STDIO.args.map(arg => ["arg", arg]), ["id", LOCAL_NAME], ["name", "ToolDrawer local"],
  ["description", GOOSE_DESCRIPTION + ". Works on local files."], ["timeout", "300"],
];

// `remote` and `local` are null when the client cannot use that server; `unsupported` says why.
export const CLIENT_SETUP = Object.freeze([
  {
    id: "claude-code", name: "Claude Code",
    docs: ["https://code.claude.com/docs/en/mcp"],
    remote: { verified: "run", command: CLIENT_COMMANDS["claude-code"].remote, check: "claude mcp list" },
    local: {
      verified: "run", command: CLIENT_COMMANDS["claude-code"].local, check: "claude mcp list",
      note: "If Claude Code says “Not checked” because the folder is untrusted, run claude mcp list in a project you already trust.",
    },
  },
  {
    id: "claude-desktop", name: "Claude Desktop",
    docs: ["https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp", "https://modelcontextprotocol.io/docs/develop/connect-local-servers"],
    remote: { verified: "docs", link: CLAUDE_CONNECTORS_URL, steps: "Customize → Connectors → Add → Add custom connector. Enter ToolDrawer and paste the URL. Choose Continue, keep No sign-in and choose Add. In a chat, select + → Connectors and turn on ToolDrawer." },
    local: {
      verified: "docs",
      files: { macos: "~/Library/Application Support/Claude/claude_desktop_config.json", windows: "%APPDATA%\\Claude\\claude_desktop_config.json", linux: "~/.config/Claude/claude_desktop_config.json" },
      config: { mcpServers: { [LOCAL_NAME]: localEntry } },
    },
  },
  {
    id: "cursor", name: "Cursor",
    docs: ["https://cursor.com/docs/context/mcp", "https://cursor.com/docs/context/mcp/install-links"],
    remote: {
      verified: "run", files: { global: "~/.cursor/mcp.json", project: ".cursor/mcp.json" },
      config: { mcpServers: { [REMOTE_NAME]: remoteEntry } },
      links: { web: INSTALL_LINKS.cursor(REMOTE_NAME, remoteEntry), app: INSTALL_LINKS.cursorApp(REMOTE_NAME, remoteEntry) },
      check: "cursor-agent mcp list-tools " + REMOTE_NAME,
    },
    local: {
      verified: "run", files: { global: "~/.cursor/mcp.json", project: ".cursor/mcp.json" },
      config: { mcpServers: { [LOCAL_NAME]: localEntry } },
      links: { web: INSTALL_LINKS.cursor(LOCAL_NAME, localEntry), app: INSTALL_LINKS.cursorApp(LOCAL_NAME, localEntry) },
      check: "cursor-agent mcp list-tools " + LOCAL_NAME,
    },
  },
  {
    id: "vscode", name: "VS Code",
    docs: ["https://code.visualstudio.com/docs/copilot/reference/mcp-configuration", "https://code.visualstudio.com/docs/copilot/customization/mcp-servers"],
    remote: {
      verified: "docs", files: { user: "~/.copilot/mcp-config.json", workspace: ".mcp.json" },
      config: { mcpServers: { [REMOTE_NAME]: { type: "http", url: HOSTED_MCP_URL, tools: ["*"] } } },
      links: { web: INSTALL_LINKS.vscode(REMOTE_NAME, { type: "http", url: HOSTED_MCP_URL }), insiders: INSTALL_LINKS.vscode(REMOTE_NAME, { type: "http", url: HOSTED_MCP_URL }, "vscode-insiders") },
    },
    local: {
      verified: "docs", files: { user: "~/.copilot/mcp-config.json", workspace: ".mcp.json" },
      config: { mcpServers: { [LOCAL_NAME]: { type: "stdio", ...localEntry, tools: ["*"] } } },
      links: { web: INSTALL_LINKS.vscode(LOCAL_NAME, { type: "stdio", ...localEntry }), insiders: INSTALL_LINKS.vscode(LOCAL_NAME, { type: "stdio", ...localEntry }, "vscode-insiders") },
    },
  },
  {
    id: "windsurf", name: "Windsurf (Devin Desktop)",
    docs: ["https://docs.devin.ai/desktop/cascade/mcp", "https://docs.devin.ai/cli/extensibility/mcp/configuration"],
    remote: {
      verified: "docs", files: { user: "~/.config/devin/mcp_config.json", windows: "%APPDATA%\\devin\\mcp_config.json" },
      config: { mcpServers: { [REMOTE_NAME]: { url: HOSTED_MCP_URL, transport: "http" } } },
    },
    local: {
      verified: "docs", files: { user: "~/.config/devin/mcp_config.json", windows: "%APPDATA%\\devin\\mcp_config.json" },
      config: { mcpServers: { [LOCAL_NAME]: localEntry } },
    },
  },
  {
    id: "goose", name: "Goose",
    docs: ["https://goose-docs.ai/docs/getting-started/using-extensions"],
    remote: {
      verified: "docs", links: { app: INSTALL_LINKS.goose(gooseRemote) }, files: { user: "~/.config/goose/config.yaml" },
      yaml: `extensions:\n  ${REMOTE_NAME}:\n    name: ToolDrawer\n    type: streamable_http\n    uri: ${HOSTED_MCP_URL}\n    enabled: true\n    timeout: 300`,
    },
    local: {
      verified: "docs", links: { app: INSTALL_LINKS.goose(gooseLocal) }, files: { user: "~/.config/goose/config.yaml" },
      yaml: `extensions:\n  ${LOCAL_NAME}:\n    name: ToolDrawer local\n    type: stdio\n    cmd: ${LOCAL_STDIO.command}\n    args: [${LOCAL_STDIO.args.join(", ")}]\n    enabled: true\n    timeout: 300`,
    },
  },
  {
    id: "lmstudio", name: "LM Studio",
    docs: ["https://lmstudio.ai/docs/app/mcp", "https://lmstudio.ai/docs/app/mcp/deeplink"],
    remote: { verified: "docs", file: "mcp.json (Program → Install → Edit mcp.json)", config: { mcpServers: { [REMOTE_NAME]: remoteEntry } }, links: { app: INSTALL_LINKS.lmstudio(REMOTE_NAME, remoteEntry) } },
    local: { verified: "docs", file: "mcp.json (Program → Install → Edit mcp.json)", config: { mcpServers: { [LOCAL_NAME]: localEntry } }, links: { app: INSTALL_LINKS.lmstudio(LOCAL_NAME, localEntry) } },
  },
  {
    id: "cline", name: "Cline",
    docs: ["https://docs.cline.bot/mcp/configuring-mcp-servers"],
    remote: {
      verified: "docs", file: "cline_mcp_settings.json (MCP Servers → Configure → Configure MCP Servers)",
      steps: "MCP Servers → Remote Servers. Server Name tooldrawer, Server URL https://tooldrawer.app/mcp, Transport Type Streamable HTTP, then Add Server.",
      config: { mcpServers: { [REMOTE_NAME]: { type: "streamableHttp", url: HOSTED_MCP_URL } } },
    },
    local: { verified: "docs", file: "cline_mcp_settings.json (MCP Servers → Configure → Configure MCP Servers)", config: { mcpServers: { [LOCAL_NAME]: localEntry } } },
  },
  {
    id: "zed", name: "Zed",
    docs: ["https://zed.dev/docs/ai/mcp"],
    remote: null,
    unsupported: "Zed asks a remote server without an Authorization header to sign in with MCP OAuth. ToolDrawer has no sign-in, so use the local server.",
    local: { verified: "docs", file: "settings.json (zed: open settings file)", config: { context_servers: { [LOCAL_NAME]: localEntry } } },
  },
  {
    id: "codex", name: "Codex",
    docs: ["https://developers.openai.com/codex/mcp", "https://developers.openai.com/codex/config-file/config-reference"],
    remote: { verified: "run", command: CLIENT_COMMANDS.codex.remote, check: "codex mcp list", toml: `[mcp_servers.${REMOTE_NAME}]\nurl = "${HOSTED_MCP_URL}"` },
    local: { verified: "run", command: CLIENT_COMMANDS.codex.local, check: "codex mcp list", toml: `[mcp_servers.${LOCAL_NAME}]\ncommand = "${LOCAL_STDIO.command}"\nargs = [${LOCAL_STDIO.args.map(a => JSON.stringify(a)).join(", ")}]` },
  },
  {
    id: "chatgpt", name: "ChatGPT",
    docs: ["https://developers.openai.com/plugins/deploy/connect-chatgpt", "https://help.openai.com/en/articles/12584461"],
    remote: { verified: "docs", link: CHATGPT_PLUGINS_URL, steps: SETUP.chatgpt.steps.join(" ") },
    local: null,
    unsupported: "ChatGPT connects only to remote servers.",
  },
  {
    id: "gemini", name: "Gemini CLI",
    docs: ["https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md"],
    remote: { verified: "run", command: CLIENT_COMMANDS.gemini.remote, check: "gemini mcp list" },
    local: { verified: "run", command: CLIENT_COMMANDS.gemini.local, check: "gemini mcp list" },
  },
  {
    id: "openclaw", name: "OpenClaw",
    docs: [],
    remote: null,
    unsupported: "Use the local server on the machine that holds the files.",
    local: { verified: "run", command: CLIENT_COMMANDS.openclaw.local, check: "openclaw mcp probe" },
  },
].map(client => Object.freeze(client)));
export const clientSetup = id => CLIENT_SETUP.find(client => client.id === id);
