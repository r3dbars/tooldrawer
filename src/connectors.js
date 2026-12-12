// A hosted connector must be reachable by the chat provider even in local previews.
export const HOSTED_MCP_URL = "https://tooldrawer.app/mcp";
export const CLAUDE_CONNECTORS_URL = "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=ToolDrawer&connectorUrl=" + encodeURIComponent(HOSTED_MCP_URL);
export const CHATGPT_PLUGINS_URL = "https://chatgpt.com/plugins";

// Keep setup and the first run consistent on the homepage and in each tool.
export const SETUP = {
  claude: {
    steps: "Check the name and URL or paste the URL above. Choose Continue → No sign-in → Add. Enable ToolDrawer in chat.",
    start: "Ask “Open ToolDrawer to transcribe a voice memo.” Tap “Try an 11-second sample” to see the transcript.",
  },
  chatgpt: {
    steps: "On the web, go to Plugins → + → Add custom MCP server. Name it ToolDrawer, paste the URL and choose no authentication. Review permissions, create and install the plugin.",
    start: "In a new chat, type @ and select ToolDrawer. Ask “Transcribe a voice memo.” Tap “Try an 11-second sample” to see the transcript.",
  },
};
