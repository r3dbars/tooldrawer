// How a script starts Claude Code without the person's own MCP servers and connectors.
//
// `--strict-mcp-config` alone still loads them: checked on Claude Code 2.1, December 28, 2026.
// A person's ToolDrawer connector then connects unmarked, and our testing counts as real use.
// An explicit empty list stops that. The variable stops the claude.ai account's connectors in
// commands that take no list, such as `claude mcp list`.
export const NO_MCP = Object.freeze(["--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}']);
export const claudeEnv = (env = process.env) => ({ ...env, ENABLE_CLAUDEAI_MCP_SERVERS: "false" });
