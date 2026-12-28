// Remote clients need the hosted endpoint even when setup is opened in a local preview.
export const HOSTED_MCP_URL = "https://tooldrawer.app/mcp";
export const CLAUDE_CONNECTORS_URL = "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=ToolDrawer&connectorUrl=" + encodeURIComponent(HOSTED_MCP_URL);
export const CHATGPT_PLUGINS_URL = "https://chatgpt.com/plugins";

// Public directory listings. Leave a value empty until that listing is
// published and has been installed from an unrelated account. Then paste its
// public URL here: every Add button and setup step switches from the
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
      "Sign in to Claude. Check that the form says ToolDrawer. If it doesn’t open, go to Customize → Connectors → Add → Add custom connector. Enter ToolDrawer and paste the URL above.",
      "Choose Continue. Keep No sign-in, then choose Add.",
      "In a chat, select + → Connectors and turn on ToolDrawer.",
    ],
    phone: "On a phone, add ToolDrawer on claude.ai first. Then open + → Connectors in the Claude app for iPhone and Android.",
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
      "Name it ToolDrawer and describe it, for example “Transcribe audio on my device.” Under Connection, paste the URL and choose no authentication. Review the warning before you continue. Choose Create as a plugin, review the tools, then select Install.",
      "In a new chat, type @ and select ToolDrawer.",
    ],
    phone: "On a phone, use chatgpt.com in your browser. The ChatGPT app can’t add custom servers.",
    limits: "Custom servers depend on your plan. In a work or school workspace, an admin may need to allow them.",
  },
};

export const LIBRARY_PROMPT = "Open ToolDrawer and show me the tool library. Use open_tool with tool_id home.";

// Server names and the commands that add them. Every client's full setup is in
// src/client-setup.js, kept out of the browser bundle.
export const REMOTE_NAME = "tooldrawer";
export const LOCAL_NAME = "tooldrawer-local";
export const LOCAL_PACKAGE = "tooldrawer";
// Clients wait about 30 seconds for a server to start, and npx asks npm for the version each time.
// `@latest` stops an older global copy from answering. `--fetch-retries=0` starts the cached copy in
// 0.3 s when npm can't be reached; npm's own retries take 70 s. `--ignore-scripts` skips the
// onnxruntime-node script that downloads 205 MB of unused GPU files on Linux x64.
export const LOCAL_STDIO = Object.freeze({ command: "npx", args: Object.freeze(["-y", "--ignore-scripts", "--fetch-retries=0", LOCAL_PACKAGE + "@latest", "mcp"]) });
export const LOCAL_MCP_COMMAND = [LOCAL_STDIO.command, ...LOCAL_STDIO.args].join(" ");
// Run once before a client first starts the server, so its wait is not spent on the download.
// It keeps npm's normal retries. The package name must match LOCAL_STDIO's: npx caches by that text.
export const LOCAL_NPX = "npx -y --ignore-scripts " + LOCAL_PACKAGE + "@latest";
export const LOCAL_PREFETCH = LOCAL_NPX + " --version";

// Terminal commands that add ToolDrawer to each agent CLI.
export const CLIENT_COMMANDS = Object.freeze({
  "claude-code": {
    remote: "claude mcp add --transport http --scope user " + REMOTE_NAME + " " + HOSTED_MCP_URL,
    local: "claude mcp add --scope user " + LOCAL_NAME + " -- " + LOCAL_MCP_COMMAND,
  },
  codex: { remote: "codex mcp add " + REMOTE_NAME + " --url " + HOSTED_MCP_URL, local: "codex mcp add " + LOCAL_NAME + " -- " + LOCAL_MCP_COMMAND },
  gemini: { remote: "gemini mcp add -s user --transport http " + REMOTE_NAME + " " + HOSTED_MCP_URL, local: "gemini mcp add -s user " + LOCAL_NAME + " " + LOCAL_MCP_COMMAND },
  openclaw: { local: "openclaw mcp add " + LOCAL_NAME + " --command npx" + LOCAL_STDIO.args.map(arg => " --arg " + arg).join("") + " --connect-timeout 60 --timeout 1800" },
});
const cliRow = (id, name, side) => ({ id, name, cmd: CLIENT_COMMANDS[id][side] });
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
  transcribe: "npx -y tooldrawer transcribe ./recording.wav --format text -o transcript.txt --json",
  cutout: "npx -y tooldrawer cutout ./photo.png -o cutout.png --json",
  "clean-audio": "npx -y tooldrawer clean-audio ./noisy.wav -o clean.wav --json",
  upscale: "npx -y tooldrawer upscale ./photo.png -o enlarged.png --json",
  "edit-video": "npx -y tooldrawer edit-video ./talk.mp4 -o talk-edited.mp4 --json",
  "add-captions": "npx -y tooldrawer add-captions ./talk.mp4 -o captioned.mp4 --json",
  "reframe-video": "npx -y tooldrawer reframe-video ./talk.mp4 -o talk-vertical.mp4 --json",
  "find-moments": LOCAL_NPX + " find-moments ./demo.mp4 --highlights -o moments.json --json",
  "identify-speakers": LOCAL_NPX + " identify-speakers ./interview.wav -o speakers.json --json",
  "remove-music": LOCAL_NPX + " remove-music ./vlog.mp4 -o vlog-voice.mp4 --json",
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
    return prefix + "Ask “Open ToolDrawer Speech to Text to transcribe a voice memo.” Try the 11-second sample. The first run downloads about 21 MB.";
  if (tool.id === "voice")
    return prefix + "Ask “Open ToolDrawer Text to Speech to make a voiceover.” Choose a sample and press Play. Select WAV to save the audio.";
  const action = {
    upscale: "Choose a small image, compare Original and Enhanced, then choose Save PNG.",
    cutout: "Try a sample, then choose Save transparent PNG.",
    "clean-audio": "Try a sample and compare Original with Cleaned.",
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
