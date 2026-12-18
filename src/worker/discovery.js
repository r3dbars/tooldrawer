import { BRAND, TOOLS_CATALOG } from "./catalog.js";
import { guides } from "../guides.js";
import { examples } from "../examples.js";
import { HOSTED_MCP_URL, LOCAL_CLI_EXAMPLES } from "../connectors.js";
import { serverCardJson, aiCatalogJson } from "./server-card.js";
import { KOKORO_VOICES } from "../tools/kokoro-voices.js";
import { SEARCH_PAGES } from "../search-pages.js";

const MAX_ORIGINS = 16;
const encoder = new TextEncoder();

const tools = TOOLS_CATALOG.filter(tool => tool.status === "live");
const catalogToolById = new Map(tools.map(tool => [tool.id, tool]));
const summary = "ToolDrawer runs free AI tools in your browser or a compatible chat panel. No ToolDrawer account or API key is required.";
const privacy = "Files selected in a panel are processed on the device. Model downloads need a connection. Chat arguments reach the hosted MCP server. The user chooses whether to share a result or pass a download to the chat app.";
const instructions = "Use `find_tool` with a generic task description. For private material call `open_tool` with only the tool ID, then have the user pick a file or paste text inside the panel. Opening a panel does not return a processed file. If panels are unavailable, link to the browser tool.";

const LOCAL_CLI_COMMANDS_BLOCK = Object.values(LOCAL_CLI_EXAMPLES).join("\n");

const LOCAL_CLI_SECTION = `## Run locally in coding agents & terminals

Setup for coding agents: https://tooldrawer.app/install

Run ToolDrawer tools directly on local files with zero API keys or uploads. Model weights download once and cache in \`~/.cache/tooldrawer\`.

Start the local stdio MCP server:

\`\`\`sh
npx -y tooldrawer mcp
\`\`\`

Or run individual tools directly with structured \`--json\` output:

\`\`\`sh
${LOCAL_CLI_COMMANDS_BLOCK}
\`\`\``;

// Links an agent can write when nothing is connected. The page reads them in applyQueryPrefill
// (src/ui/app.js). buildVoiceWebUrl writes the same voice link for the hosted connector.
const LINK_EXAMPLE_TEXT = "The red kite sailed over the dunes.";
const LINK_VOICES = KOKORO_VOICES.map(voice => "`" + voice.id + "`").join(", ");
const linkRules = site => `Percent-encode the text the way \`encodeURIComponent\` does. A space becomes \`%20\` and a new line \`%0A\`. To pick a narrator, add \`?voice=<id>\` before the \`#\`: ${LINK_VOICES}. Links under 2,000 characters are safest because some chat apps shorten longer ones. The page reads up to 8,000 characters of text. For longer text, link to ${site}/voice and ask the person to paste it. Text after the \`#\` stays in the browser and is not sent to ToolDrawer.`;
const toolLinks = {
  voice: site => `Link to \`${site}/voice#text=<percent-encoded text>\`. The page opens with the script ready to play. The person presses Play and can save a WAV.

Example: ${site}/voice?voice=bm_george#text=${encodeURIComponent(LINK_EXAMPLE_TEXT)}

${linkRules(site)}`,
  youtube: site => `Link to \`${site}/youtube#youtube=<11-character video ID>\`. The page opens with the video ready. The person presses Get transcript.`,
};

const linkSection = site => `## Open a tool from a link

With no connector and no terminal, give the person a link. It opens the tool in their browser with the input loaded. No account or install is needed.

- [Read text aloud](${site}/voice): \`${site}/voice#text=<percent-encoded text>\` opens the script ready to play. The person presses Play and can save a WAV.
- [YouTube transcript](${site}/youtube): \`${site}/youtube#youtube=<11-character video ID>\` opens the video ready. The person presses Get transcript.

Example: ${site}/voice?voice=bm_george#text=${encodeURIComponent(LINK_EXAMPLE_TEXT)}

${linkRules(site)}`;

const AGENT_INDEX_HEAD = `# ToolDrawer

> ${summary}

${BRAND.slogan}

${privacy}

MCP endpoint (Streamable HTTP): ${HOSTED_MCP_URL}

${instructions}

`;

const FULL_REF_HEAD = `# ToolDrawer

> ${summary}

${instructions}

${privacy}

Connect to ${HOSTED_MCP_URL}. See [input schemas](`;

const AGENT_LINKS_SUFFIX =
  ', </tools.json>; rel="service-desc"; type="application/json"' +
  ', </docs>; rel="service-doc"; type="text/html"' +
  ', </.well-known/agent-skills/index.json>; rel="describedby"; type="application/json"' +
  ', </mcp/server-card>; rel="describedby"; type="application/mcp-server-card+json"';

const precomputedAgentLinks = new Map([
  ["/", '</>; rel="canonical", </llms.txt>; rel="alternate"; type="text/plain"' + AGENT_LINKS_SUFFIX],
]);
for (const tool of tools) {
  precomputedAgentLinks.set(
    tool.path,
    `<${tool.path}>; rel="canonical", <${tool.path}.md>; rel="alternate"; type="text/markdown"${AGENT_LINKS_SUFFIX}`
  );
}

// Precompute static numbered steps per tool so cold renders skip map/join.
const staticStepsById = new Map();
for (const tool of tools) {
  const g = guides[tool.id];
  staticStepsById.set(tool.id, g.steps.map((step, i) => (i + 1) + ". " + step).join("\n"));
}

const agentIndexCache = new Map();
const fullReferenceCache = new Map();
const toolMarkdownCache = new Map();

function cachePut(map, key, value) {
  if (map.size >= MAX_ORIGINS) {
    map.delete(map.keys().next().value);
  }
  map.set(key, value);
  return value;
}

function getAgentIndexEntry(site) {
  const cached = agentIndexCache.get(site);
  if (cached !== undefined) return cached;

  let toolLines = "";
  for (let i = 0; i < tools.length; i++) {
    const t = tools[i];
    const g = guides[t.id];
    if (i > 0) toolLines += "\n";
    toolLines += `- [${g.linkText}](${site}${t.path}.md) · [Open in browser](${site}${t.path}): \`${t.mcpToolName}\` · ${g.description}`;
  }

  let taskLines = "";
  for (let i = 0; i < SEARCH_PAGES.length; i++) {
    const page = SEARCH_PAGES[i];
    if (i > 0) taskLines += "\n";
    taskLines += `- [${page.h1}](${site}${page.path}): ${page.description}`;
  }

  const text = `${AGENT_INDEX_HEAD}${linkSection(site)}

${LOCAL_CLI_SECTION}

## Tools

${toolLines}

## Free tools by task

These pages open the same tools in the browser, with notes on privacy and limits.

${taskLines}

## Reference

- [All guides in one file](${site}/llms-full.txt)
- [Tool IDs, browser links and MCP input schemas](${site}/tools.json)
- [Connect Claude or ChatGPT](${site}/docs)
- [Agent skill](${site}/.well-known/agent-skills/tooldrawer/SKILL.md)
- [Privacy](${site}/privacy)
- [Terms](${site}/terms)
`;
  return cachePut(agentIndexCache, site, { text, bytes: null });
}

export function agentIndex(site) {
  return getAgentIndexEntry(site).text;
}

export function agentIndexBytes(site) {
  const entry = getAgentIndexEntry(site);
  return entry.bytes ?? (entry.bytes = encoder.encode(entry.text));
}

function renderToolMarkdown(tool, site, level) {
  const { id, name, path, mcpToolName } = tool;
  const g = guides[id];
  const steps = staticStepsById.get(id) ?? g.steps.map((step, i) => (i + 1) + ". " + step).join("\n");
  const call = `Use \`open_tool\` with \`{"tool_id":"${id}"}\` for private input. The direct MCP tool is \`${mcpToolName}\`.`;
  let related = "";
  for (let i = 0; i < g.related.length; i++) {
    const key = g.related[i];
    if (i > 0) related += "\n";
    related += `- [${guides[key].linkText}](${site}/${key}.md)`;
  }
  const localCli = LOCAL_CLI_EXAMPLES[id];
  const localSection = localCli
    ? `\n${level}# Run locally from a terminal or coding agent\n\n${
        id === "youtube"
          ? "Run directly from a terminal with zero API keys, or connect via local stdio MCP (`npx -y tooldrawer mcp`):"
          : "Run directly on local files with zero API keys or uploads (model weights cache in `~/.cache/tooldrawer`), or connect via local stdio MCP (`npx -y tooldrawer mcp`):"
      }\n\n\`\`\`sh\n${localCli}\n\`\`\`${
        id === "youtube"
          ? `\n\nYou can also fetch public captions directly as JSON via \`GET ${site}/api/youtube/<video_id>\` (returns \`{ title, language, automatic, cues }\`).`
          : ""
      }\n`
    : "";
  const link = toolLinks[id];
  const linkBlock = link ? `\n${level}# Open from a link, with nothing installed\n\n${link(site)}\n` : "";
  return `${level} ${name} | ${g.linkText}

${g.description}

[Open ${name}](${site}${path})

- Input: ${g.input}
- Output: ${g.output}
- ${g.limit}

${level}# ${g.heading}

${steps}

${examples[id]}

${level}# ${g.question}

${g.answer}

${level}# Use in chat

${level === "#" ? `Connect to ${HOSTED_MCP_URL}. ${call} See [input schemas](${site}/tools.json).\n\n${instructions}\n\n${privacy}` : call}
${linkBlock}${localSection}
${level}# Related tools

${related}
`;
}

function getToolMarkdownEntry(tool, site) {
  let byTool = toolMarkdownCache.get(site);
  if (byTool !== undefined) {
    const cached = byTool.get(tool.id);
    if (cached !== undefined) return cached;
  } else {
    byTool = cachePut(toolMarkdownCache, site, new Map());
  }
  const entry = { text: renderToolMarkdown(tool, site, "#"), bytes: null };
  byTool.set(tool.id, entry);
  return entry;
}

// Render only the public definitions. Never interpolate a search query or user input.
export function toolMarkdown(tool, site, level = "#") {
  if (level === "#" && catalogToolById.get(tool.id) === tool) {
    return getToolMarkdownEntry(tool, site).text;
  }
  return renderToolMarkdown(tool, site, level);
}

export function toolMarkdownBytes(tool, site) {
  if (catalogToolById.get(tool.id) === tool) {
    const entry = getToolMarkdownEntry(tool, site);
    return entry.bytes ?? (entry.bytes = encoder.encode(entry.text));
  }
  return encoder.encode(renderToolMarkdown(tool, site, "#"));
}

function getFullReferenceEntry(site) {
  const cached = fullReferenceCache.get(site);
  if (cached !== undefined) return cached;

  let body = "";
  for (let i = 0; i < tools.length; i++) {
    if (i > 0) body += "\n";
    body += renderToolMarkdown(tools[i], site, "##");
  }
  const text = `${FULL_REF_HEAD}${site}/tools.json).

[Connection guide](${site}/docs) · [Privacy](${site}/privacy)

${LOCAL_CLI_SECTION}

${body}`;
  return cachePut(fullReferenceCache, site, { text, bytes: null });
}

export function fullReference(site) {
  return getFullReferenceEntry(site).text;
}

export function fullReferenceBytes(site) {
  const entry = getFullReferenceEntry(site);
  return entry.bytes ?? (entry.bytes = encoder.encode(entry.text));
}

export function agentLinks(path) {
  const cached = precomputedAgentLinks.get(path);
  if (cached !== undefined) return cached;
  return `<${path}>; rel="canonical", <${path}.md>; rel="alternate"; type="text/markdown"${AGENT_LINKS_SUFFIX}`;
}

let cachedCatalogCard = null;
let cachedServerCard = null;
let pendingCatalogCard = null;
let pendingServerCard = null;

async function buildCardEntry(catalog) {
  const body = catalog ? aiCatalogJson : serverCardJson;
  const bodyBytes = encoder.encode(body);
  const hash = await crypto.subtle.digest("SHA-256", bodyBytes);
  const hashBytes = new Uint8Array(hash);
  let hex = '"';
  for (let i = 0; i < hashBytes.length; i++) {
    const b = hashBytes[i];
    hex += (b < 16 ? "0" : "") + b.toString(16);
  }
  hex += '"';
  const headers = new Headers({
    "content-type": catalog ? "application/ai-catalog+json" : "application/mcp-server-card+json",
    "cache-control": "public, max-age=3600",
    "access-control-allow-origin": "*",
    "access-control-expose-headers": "etag",
    etag: hex,
  });
  const entry = {
    bodyBytes,
    etag: hex,
    init200: Object.freeze({ status: 200, headers }),
    init304: Object.freeze({ status: 304, headers }),
  };
  if (catalog) {
    cachedCatalogCard = entry;
    pendingCatalogCard = null;
  } else {
    cachedServerCard = entry;
    pendingServerCard = null;
  }
  return entry;
}

function etagMatches(header, etag) {
  if (!header) return false;
  if (header === etag || header === "*") return true;
  const parts = header.split(",");
  for (let i = 0; i < parts.length; i++) {
    const trimmed = parts[i].trim();
    if (trimmed === "*" || (trimmed.startsWith("W/") ? trimmed.slice(2) : trimmed) === etag) {
      return true;
    }
  }
  return false;
}

export async function cardResponse(request, catalog) {
  let entry = catalog ? cachedCatalogCard : cachedServerCard;
  if (!entry) {
    if (catalog) {
      entry = await (pendingCatalogCard ??= buildCardEntry(true));
    } else {
      entry = await (pendingServerCard ??= buildCardEntry(false));
    }
  }
  const matches = etagMatches(request.headers.get("if-none-match"), entry.etag);
  return new Response(
    matches || request.method === "HEAD" ? null : entry.bodyBytes,
    matches ? entry.init304 : entry.init200
  );
}
