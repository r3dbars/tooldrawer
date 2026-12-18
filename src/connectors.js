// Remote clients need the hosted endpoint even when setup is opened in a local preview.
export const HOSTED_MCP_URL = "https://tooldrawer.app/mcp";
export const CLAUDE_CONNECTORS_URL = "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=ToolDrawer&connectorUrl=" + encodeURIComponent(HOSTED_MCP_URL);
export const CHATGPT_PLUGINS_URL = "https://chatgpt.com/plugins";

// Public directory listings. Leave a value empty until that listing is
// published and has been installed from an unrelated account. Then paste its
// public URL here: every Add button, invite and setup step switches from the
// custom connector path to the listing. Claude listing URLs look like
// https://claude.ai/directory/connectors/<slug>. See docs/demos/README.md.
export const DIRECTORY_LISTINGS = Object.freeze({
  claude: "",
  chatgpt: "",
});
export const listed = host => Boolean(DIRECTORY_LISTINGS[host]);

// Steps follow the official help pages checked December 18, 2026:
// claude.com/docs/connectors/custom/add-unlisted, claude.com/docs/extend/overview,
// developers.openai.com/plugins/deploy/connect-chatgpt and
// help.openai.com/en/articles/12584461 (custom MCP servers are web only).
export const SETUP = {
  claude: listed("claude") ? {
    href: DIRECTORY_LISTINGS.claude,
    action: "Open in Claude",
    steps: [
      "Open the ToolDrawer listing in Claude and add it.",
      "In a chat, select + → Connectors and turn on ToolDrawer.",
    ],
    phone: "On a phone, connectors on your account also appear in the Claude app for iPhone and Android.",
    limits: "On Team and Enterprise plans, an Owner adds connectors for the organization.",
  } : {
    href: CLAUDE_CONNECTORS_URL,
    action: "Connect Claude",
    steps: [
      "Sign in to Claude. The Add custom connector form opens with ToolDrawer’s name and URL filled in. If it doesn’t, open Customize → Connectors, choose Add → Add custom connector and paste the URL.",
      "Choose Continue. Keep No sign-in, then choose Add.",
      "In a chat, select + → Connectors and turn on ToolDrawer.",
    ],
    phone: "On a phone, add it once on claude.ai or in the desktop app. It then appears in the Claude app for iPhone and Android under + → Connectors.",
    limits: "Claude Free allows one custom connector. On Team and Enterprise plans, an Owner adds it under Organization settings → Connectors.",
  },
  chatgpt: listed("chatgpt") ? {
    href: DIRECTORY_LISTINGS.chatgpt,
    action: "Open in ChatGPT",
    steps: [
      "Open ToolDrawer in the ChatGPT plugin directory and choose Install plugin.",
      "In a new chat, type @ and select ToolDrawer.",
    ],
    phone: "On a phone, find it under Plugins in the ChatGPT app.",
    limits: "Work and school workspaces may need an admin to allow it.",
  } : {
    href: CHATGPT_PLUGINS_URL,
    action: "Open ChatGPT",
    steps: [
      "In Plugins on chatgpt.com, choose + → Add custom MCP server.",
      "Name it ToolDrawer, paste the URL and choose no authentication. Read the warning, then choose Create as a plugin and Install.",
      "In a new chat, type @ and select ToolDrawer.",
    ],
    phone: "On a phone, the ChatGPT app can’t add custom servers. Add it on chatgpt.com in a browser.",
    limits: "Custom servers depend on your plan. In a work or school workspace, an admin may need to allow them.",
  },
};

// A personal ChatGPT plugin page is private. Share our public setup steps
// instead. Claude supports a URL that prefills its connector form directly.
export const INVITES = {
  chatgpt: DIRECTORY_LISTINGS.chatgpt || new URL("/#add-chatgpt", HOSTED_MCP_URL).href,
  claude: SETUP.claude.href,
};
export const LIBRARY_PROMPT = "Open ToolDrawer and show me the tool library. Use open_tool with tool_id home.";

// One source for every MCP client's setup. The /install page, the READMEs, llms-install.md,
// docs/agent-cli.md and docs/listings/install-links.md are checked against it by
// tests/install-configs.test.mjs. `verified` says how each entry was proven on `checked`:
// "run" means the client added the server on a test machine and listed its tools
// (scripts/verify-client-configs.mjs); "docs" means it follows the client's official docs
// at `docs` and every link was decoded back to the same config; "earlier" means an earlier
// run tested it and it was not rerun on `checked`.
export const REMOTE_NAME = "tooldrawer";
export const LOCAL_NAME = "tooldrawer-local";
export const LOCAL_PACKAGE = "tooldrawer";
export const LOCAL_STDIO = Object.freeze({ command: "npx", args: Object.freeze(["-y", LOCAL_PACKAGE, "mcp"]) });
export const LOCAL_MCP_COMMAND = [LOCAL_STDIO.command, ...LOCAL_STDIO.args].join(" ");
export const CLIENTS_CHECKED = "2026-12-18";

const base64Json = value => {
  const json = JSON.stringify(value);
  return typeof btoa === "function" ? btoa(json) : Buffer.from(json, "utf8").toString("base64");
};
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

const gooseRemote = [
  ["url", HOSTED_MCP_URL], ["type", "streamable_http"], ["id", REMOTE_NAME], ["name", "ToolDrawer"],
  ["description", "Voiceovers, transcripts, cleaner audio, cutouts and redaction"], ["timeout", "300"],
];
const gooseLocal = [
  ["cmd", LOCAL_STDIO.command], ...LOCAL_STDIO.args.map(arg => ["arg", arg]), ["id", LOCAL_NAME], ["name", "ToolDrawer local"],
  ["description", "Ten media and document tools on local files"], ["timeout", "300"],
];

// `remote` and `local` are null when the client cannot use that server; `unsupported` says why.
export const CLIENT_SETUP = Object.freeze([
  {
    id: "claude-code", name: "Claude Code",
    docs: ["https://code.claude.com/docs/en/mcp"],
    remote: { verified: "run", command: "claude mcp add --transport http --scope user " + REMOTE_NAME + " " + HOSTED_MCP_URL, check: "claude mcp list" },
    local: { verified: "run", command: "claude mcp add --scope user " + LOCAL_NAME + " -- " + LOCAL_MCP_COMMAND, check: "claude mcp list" },
  },
  {
    id: "claude-desktop", name: "Claude Desktop",
    docs: ["https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp", "https://modelcontextprotocol.io/docs/develop/connect-local-servers"],
    remote: { verified: "docs", link: CLAUDE_CONNECTORS_URL, steps: "Customize → Connectors → Add → Add custom connector. Paste the URL, keep No sign-in and choose Add." },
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
    remote: { verified: "run", command: "codex mcp add " + REMOTE_NAME + " --url " + HOSTED_MCP_URL, check: "codex mcp list", toml: `[mcp_servers.${REMOTE_NAME}]\nurl = "${HOSTED_MCP_URL}"` },
    local: { verified: "run", command: "codex mcp add " + LOCAL_NAME + " -- " + LOCAL_MCP_COMMAND, check: "codex mcp list", toml: `[mcp_servers.${LOCAL_NAME}]\ncommand = "${LOCAL_STDIO.command}"\nargs = [${LOCAL_STDIO.args.map(a => JSON.stringify(a)).join(", ")}]` },
  },
  {
    id: "chatgpt", name: "ChatGPT",
    docs: ["https://developers.openai.com/api/docs/guides/developer-mode", "https://help.openai.com/en/articles/12584461"],
    remote: { verified: "docs", link: CHATGPT_PLUGINS_URL, steps: SETUP.chatgpt.steps.join(" ") },
    local: null,
    unsupported: "ChatGPT connects only to remote servers.",
  },
  {
    id: "gemini", name: "Gemini CLI",
    docs: ["https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md"],
    remote: { verified: "docs", command: "gemini mcp add -s user --transport http " + REMOTE_NAME + " " + HOSTED_MCP_URL, check: "gemini mcp list" },
    local: { verified: "docs", command: "gemini mcp add -s user " + LOCAL_NAME + " " + LOCAL_MCP_COMMAND, check: "gemini mcp list" },
  },
  {
    id: "openclaw", name: "OpenClaw",
    docs: [],
    remote: null,
    unsupported: "Use the local server on the machine that holds the files.",
    local: { verified: "earlier", command: "openclaw mcp add " + LOCAL_NAME + " --command npx" + LOCAL_STDIO.args.map(arg => " --arg " + arg).join("") + " --connect-timeout 60", check: "openclaw mcp probe" },
  },
].map(client => Object.freeze(client)));
export const clientSetup = id => CLIENT_SETUP.find(client => client.id === id);

const cliRow = (id, name, side) => ({ id, name, cmd: clientSetup(id)[side].command });
export const CLI_COMMANDS = [
  cliRow("claude-code", "Claude Code", "remote"),
  cliRow("codex", "Codex CLI", "remote"),
  cliRow("gemini", "Gemini CLI", "remote"),
];

export const LOCAL_CLI_COMMANDS = [
  cliRow("claude-code", "Claude Code", "local"),
  cliRow("codex", "Codex CLI", "local"),
  cliRow("gemini", "Gemini CLI", "local"),
  { id: "cli", name: "Direct CLI", cmd: "npx -y tooldrawer <tool> --json" },
];

export const LOCAL_CLI_EXAMPLES = Object.freeze({
  voice: 'npx -y tooldrawer speak "Your script here" -o voiceover.wav --json',
  transcribe: "npx -y tooldrawer transcribe ./recording.wav --format srt --json",
  cutout: "npx -y tooldrawer cutout ./photo.png -o cutout.png --json",
  "clean-audio": "npx -y tooldrawer clean-audio ./noisy.wav -o clean.wav --json",
  upscale: "npx -y tooldrawer upscale ./photo.png -o enlarged.png --json",
  extract: "npx -y tooldrawer ocr ./screenshot.png --json",
  redact: "npx -y tooldrawer redact ./screenshot.png -o redacted.png --json",
  youtube: 'npx -y tooldrawer youtube "https://www.youtube.com/watch?v=VIDEO_ID" --json',
});

// Coding agents run the published package on the person's computer, so files never leave it.
export const AGENT_COMMANDS = [
  ...LOCAL_CLI_COMMANDS.filter(c => c.id !== "cli"),
  { id: "stdio", name: "Other agents", cmd: LOCAL_MCP_COMMAND },
];
export const INSTALL_PATH = "/install";

// Setup screens that already list the @ step pass { mention: false }.
export function firstRun(host, tool, { mention = true } = {}) {
  const prefix = host === "chatgpt" && mention ? "In a new chat, type @ and select ToolDrawer. " : "";
  if (!tool || tool.id === "transcribe")
    return prefix + "Ask “Open ToolDrawer Speech to Text to transcribe a voice memo.” Try the 11-second sample. The first run downloads about 50 MB.";
  if (tool.id === "voice")
    return prefix + "Ask “Open ToolDrawer Text to Speech to make a voiceover.” Choose a sample and press Play. Select WAV to save the audio.";
  const action = {
    upscale: "Choose a small image, compare Original and Enhanced, then choose Save PNG.",
    youtube: "Paste a public YouTube link or copied captions, then save the transcript.",
    cutout: "Try a sample, then choose Save transparent PNG.",
    spreadsheet: "Select receipts together, check the totals, then choose Save CSV.",
    caption: "Try a sample, edit a line, then choose Save SRT.",
    redact: "Try a sample and check every mask before saving.",
    "clean-audio": "Try a sample and compare Original with Cleaned.",
    audiobook: "Try a sample, choose a narrator and select Make audiobook.",
    clip: "Try a sample, find a quote and choose Save clip WAV.",
  }[tool.id] ?? "Try a sample" + (tool.pick ? " or select “" + tool.pick + "”." : ".");
  return prefix + "Ask “Open ToolDrawer " + tool.label + ".” " + action;
}

export const PRIVACY_TIP = "ToolDrawer’s server gets the text your assistant sends to a tool. To keep a draft private, paste it directly into the tool.";
// The one habit that keeps a file private in chat: the file is chosen inside the open tool, never attached.
export const FILE_PRIVACY = "Ask your AI to open the tool first, then choose your file inside the tool. Your file stays on your device.";

// Keep manual copy available without requiring a pointer or clipboard permission.
export function selectForCopy(element) {
  element.focus();
  const selection = window.getSelection();
  if (selection) selection.selectAllChildren(element);
}
