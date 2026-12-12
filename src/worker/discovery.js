import { BRAND, TOOLS_CATALOG } from "./catalog.js";
import { guides } from "../guides.js";
import { examples } from "../examples.js";
import { HOSTED_MCP_URL } from "../connectors.js";
import { serverCard, aiCatalog } from "./server-card.js";

const tools = TOOLS_CATALOG.filter(tool => tool.status === "live");
const summary = "ToolDrawer runs free AI tools in your browser or a compatible chat panel. No ToolDrawer account or API key is required.";
const privacy = "Files selected in a panel are processed on the device. Model downloads need a connection. Chat arguments reach the hosted MCP server. The user chooses whether to share a result or pass a download to the chat app.";
const instructions = "Use `find_tool` with a generic task description. For private material call `open_tool` with only the tool ID, then have the user pick a file or paste text inside the panel. Opening a panel does not return a processed file. If panels are unavailable, link to the browser tool.";

export function agentIndex(site) {
  return `# ToolDrawer

> ${summary}

${BRAND.slogan}

${privacy}

MCP endpoint (Streamable HTTP): ${HOSTED_MCP_URL}

${instructions}

## Tools

${tools.map(t => `- [${guides[t.id].linkText}](${site}${t.path}.md) · [Open in browser](${site}${t.path}): \`${t.mcpToolName}\` · ${guides[t.id].description}`).join("\n")}

## Reference

- [All guides in one file](${site}/llms-full.txt)
- [Tool IDs, browser links and MCP input schemas](${site}/tools.json)
- [Connect Claude or ChatGPT](${site}/docs)
- [Agent skill](${site}/.well-known/agent-skills/tooldrawer/SKILL.md)
- [Privacy](${site}/privacy)
- [Terms](${site}/terms)
`;
}

// Render only the public definitions. Never interpolate a search query or user input.
export function toolMarkdown(tool, site, level = "#") {
  const { id, name, path, mcpToolName } = tool;
  const g = guides[id];
  const call = `Use \`open_tool\` with \`{"tool_id":"${id}"}\` for private input. The direct MCP tool is \`${mcpToolName}\`.`;
  return `${level} ${name} | ${g.linkText}

${g.description}

[Open ${name}](${site}${path})

- Input: ${g.input}
- Output: ${g.output}
- ${g.limit}

${level}# ${g.heading}

${g.steps.map((step, i) => (i + 1) + ". " + step).join("\n")}

${examples[id]}

${level}# ${g.question}

${g.answer}

${level}# Use in chat

${level === "#" ? `Connect to ${HOSTED_MCP_URL}. ${call} See [input schemas](${site}/tools.json).\n\n${instructions}\n\n${privacy}` : call}

${level}# Related tools

${g.related.map(key => `- [${guides[key].linkText}](${site}/${key}.md)`).join("\n")}
`;
}

export function fullReference(site) {
  return `# ToolDrawer

> ${summary}

${instructions}

${privacy}

Connect to ${HOSTED_MCP_URL}. See [input schemas](${site}/tools.json).

[Connection guide](${site}/docs) · [Privacy](${site}/privacy)

${tools.map(tool => toolMarkdown(tool, site, "##")).join("\n")}`;
}

export function agentLinks(path) {
  return [
    `<${path}>; rel="canonical"`,
    path === "/" ? '</llms.txt>; rel="alternate"; type="text/plain"' : `<${path}.md>; rel="alternate"; type="text/markdown"`,
    '</tools.json>; rel="service-desc"; type="application/json"',
    '</docs>; rel="service-doc"; type="text/html"',
    '</.well-known/agent-skills/index.json>; rel="describedby"; type="application/json"',
    '</mcp/server-card>; rel="describedby"; type="application/mcp-server-card+json"',
  ].join(", ");
}

export async function cardResponse(request, catalog) {
  const body = JSON.stringify(catalog ? aiCatalog : serverCard);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const etag = '"' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2,"0")).join("") + '"';
  const matches = request.headers.get("if-none-match")?.split(",").some(tag =>
    tag.trim() === "*" || tag.trim().replace(/^W\//, "") === etag);
  return new Response(matches || request.method === "HEAD" ? null : body, {
    status: matches ? 304 : 200,
    headers: {
      "content-type": catalog ? "application/ai-catalog+json" : "application/mcp-server-card+json",
      "cache-control": "public, max-age=3600",
      "access-control-allow-origin": "*",
      "access-control-expose-headers": "etag",
      etag,
    },
  });
}
