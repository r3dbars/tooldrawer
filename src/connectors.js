// A hosted connector must be reachable by the chat provider even in local previews.
export const HOSTED_MCP_URL = "https://tooldrawer.app/mcp";
export const CLAUDE_CONNECTORS_URL = "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=ToolDrawer&connectorUrl=" + encodeURIComponent(HOSTED_MCP_URL);
export const CHATGPT_PLUGINS_URL = "https://chatgpt.com/plugins";
