// Remote clients need the hosted endpoint even when setup is opened in a local preview.
export const HOSTED_MCP_URL = "https://tooldrawer.app/mcp";
export const CLAUDE_CONNECTORS_URL = "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=ToolDrawer&connectorUrl=" + encodeURIComponent(HOSTED_MCP_URL);
export const CHATGPT_PLUGINS_URL = "https://chatgpt.com/plugins";
// A personal ChatGPT plugin page is private. Share our public setup steps
// instead. Claude supports a URL that prefills its connector form directly.
export const INVITES = {
  chatgpt: new URL("/#add-chatgpt", HOSTED_MCP_URL).href,
  claude: CLAUDE_CONNECTORS_URL,
};
export const LIBRARY_PROMPT = "Open ToolDrawer and show me the tool library. Use open_tool with tool_id home.";

export const CLI_COMMANDS = [
  { id: "claude-code", name: "Claude Code", cmd: "claude mcp add --transport http --scope user tooldrawer " + HOSTED_MCP_URL },
  { id: "codex", name: "Codex CLI", cmd: "codex mcp add tooldrawer --url " + HOSTED_MCP_URL },
  { id: "gemini", name: "Gemini CLI", cmd: "gemini mcp add -s user --transport http tooldrawer " + HOSTED_MCP_URL },
];

export const LOCAL_CLI_COMMANDS = [
  { id: "claude-code", name: "Claude Code", cmd: "claude mcp add --scope user tooldrawer-local -- npx -y tooldrawer mcp" },
  { id: "codex", name: "Codex CLI", cmd: "codex mcp add tooldrawer-local -- npx -y tooldrawer mcp" },
  { id: "gemini", name: "Gemini CLI", cmd: "gemini mcp add -s user tooldrawer-local npx -y tooldrawer mcp" },
  { id: "cli", name: "Direct CLI", cmd: "npx -y tooldrawer <tool> --json" },
];

export const LOCAL_CLI_EXAMPLES = Object.freeze({
  voice: 'npx -y tooldrawer speak "Your script here" -o voiceover.wav --json',
  transcribe: "npx -y tooldrawer transcribe ./recording.wav --format srt --json",
  cutout: "npx -y tooldrawer cutout ./photo.png -o cutout.png --json",
  "clean-audio": "npx -y tooldrawer clean-audio ./noisy.wav -o clean.wav --json",
  extract: "npx -y tooldrawer ocr ./screenshot.png --json",
  redact: "npx -y tooldrawer redact ./screenshot.png -o redacted.png --json",
  youtube: 'npx -y tooldrawer youtube "https://www.youtube.com/watch?v=VIDEO_ID" --json',
});

export const SETUP = {
  claude: {
    steps: "Choose Continue → No sign-in → Add. Turn on ToolDrawer in chat. If the form doesn’t open, go to Customize → Connectors → Add custom connector. Enter ToolDrawer and the URL above.",
  },
  chatgpt: {
    steps: "On the web, choose + → Add custom MCP server. Name it ToolDrawer. Paste the URL and choose No authentication. Read the warning. Choose Create as a plugin, then Install.",
  },
};

export function firstRun(host, tool) {
  const prefix = host === "chatgpt" ? "In a new chat, type @ and select ToolDrawer. " : "";
  if (!tool || tool.id === "transcribe")
    return prefix + "Ask “Open ToolDrawer to transcribe a voice memo.” Try the 11-second sample. The first run downloads about 50 MB.";
  if (tool.id === "voice")
    return prefix + "Ask “Open ToolDrawer Text to Speech to make a voiceover.” Choose a sample and press Play. Select WAV to save the audio.";
  const action = {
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

// Keep manual copy available without requiring a pointer or clipboard permission.
export function selectForCopy(element) {
  element.focus();
  const selection = window.getSelection();
  if (selection) selection.selectAllChildren(element);
}
