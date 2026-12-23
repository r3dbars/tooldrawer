import { BRAND, TOOLS_CATALOG } from "./catalog.js";
import { guides, guideFacts } from "../guides.js";
import { examples } from "../examples.js";
import { HOSTED_MCP_URL, LOCAL_CLI_EXAMPLES, LOCAL_MCP_COMMAND } from "../connectors.js";
import { serverCardJson, aiCatalogJson } from "./server-card.js";
import { KOKORO_VOICES } from "../tools/kokoro-voices.js";
import { SEARCH_PAGES, SEARCH_PAGE_BY_PATH } from "../search-pages.js";
import { websiteApps } from "../website.js";
import { hostedMcpOmits } from "../edition.js";

function callLabel(tool) {
  return `\`${tool.mcpToolName}\``;
}

const MAX_ORIGINS = 16;
const encoder = new TextEncoder();

const tools = TOOLS_CATALOG.filter(tool => tool.status === "live");
const catalogToolById = new Map(tools.map(tool => [tool.id, tool]));
// The hosted MCP endpoint omits these (src/edition.js); they run in the browser and the CLI.
const hostedCall = t => hostedMcpOmits.includes(t.id) ? "Browser or CLI only" : callLabel(t);
// The homepage tools lead every agent list. The rest keep catalog order.
const LEAD_IDS = Object.keys(websiteApps);
const leadFirst = [...LEAD_IDS.map(id => catalogToolById.get(id)), ...tools.filter(t => !LEAD_IDS.includes(t.id))];
const summary = "Free local AI tools for people and AI agents: text to speech, speech to text, background removal, audio cleanup, video editing by transcript, vertical video and image upscaling. No account, API key or signup. The models run on the person's own device.";
const privacy = "Files selected in a panel are processed on the device. Model downloads need a connection. Chat arguments reach the hosted MCP server. The user chooses whether to share a result or pass a download to the chat app.";
const instructions = "Use `find_tool` with a generic task description. For private material call `open_tool` with only the tool ID, then have the user pick a file or paste text inside the panel. Opening a panel does not return a processed file. If panels are unavailable, link to the browser tool.";

const toolDescription = g => [g.description, g.agentNote].filter(Boolean).join(" ");
const factLines = id => guideFacts(id).map(([label, value]) => `- ${label}: ${value}`).join("\n");

const LOCAL_CLI_COMMANDS_BLOCK = Object.values(LOCAL_CLI_EXAMPLES).join("\n");
// People can have an older copy. Name the first release with each command.
export const BATCH_SINCE = "0.9.0"; // minimum release
export const CLI_SINCE = { upscale: "0.6.0", "edit-video": "0.8.0", "reframe-video": "0.9.0", "add-captions": "0.10.0" }; // minimum release
const CLI_SINCE_NOTE = Object.entries(CLI_SINCE)
  .map(([id, version]) => `\`${LOCAL_CLI_EXAMPLES[id].split(" ")[3]}\` needs tooldrawer ${version} or later.`).join(" ") + " Check with `npx -y tooldrawer --version`. If a command is missing, use `npx -y tooldrawer@latest` in place of `npx -y tooldrawer`.";
// The editor cuts any words a person picks. The local command makes only the automatic cuts.
export const VIDEO_CLI_SCOPE = "The local command cuts ums and long pauses only. To cut chosen words, use the panel or the browser.";
const VIDEO_CLI_NEEDS = "It needs Google Chrome, normally on a Mac or Windows computer, and downloads about 580 MB once.";
export const REFRAME_CLI_NEEDS = `The local command needs tooldrawer ${CLI_SINCE["reframe-video"]} or later and Google Chrome, normally on a Mac or Windows computer. It downloads about 23 MB once.`;
const CLI_NOTES = { "edit-video": `${VIDEO_CLI_SCOPE} ${VIDEO_CLI_NEEDS}`, "reframe-video": REFRAME_CLI_NEEDS };
const cliCommand = id => LOCAL_CLI_EXAMPLES[id].replace("npx -y tooldrawer ", "");

// Only stdio reads local files. Hosted calls open panels with different arguments.
export const localRecipes = {
  voice: {
    call: { name: "speak", arguments: { text: "The red kite sailed over the dunes.", outputPath: "voiceover.wav" } },
    check: "Play the WAV and check the last word and the pronunciation of names.",
  },
  transcribe: {
    call: { name: "transcribe", arguments: { inputPath: "./recording.wav", format: "text", outputPath: "transcript.txt" } },
    check: "Compare the saved text with the original English speech, especially names and numbers.",
  },
  cutout: {
    call: { name: "cutout", arguments: { inputPath: "./photo.png", outputPath: "cutout.png" } },
    check: "Inspect the transparent PNG on light and dark backgrounds for missing edges.",
  },
  "clean-audio": {
    call: { name: "clean_audio", arguments: { inputPath: "./noisy.wav", outputPath: "clean.wav" } },
    check: "Compare the same passage in both WAV files for quieter noise and clear speech.",
  },
  upscale: {
    call: { name: "upscale", arguments: { inputPath: "./photo.png", outputPath: "enlarged.png" } },
    check: "Check that each PNG dimension tripled and inspect fine edges at full size.",
  },
  "edit-video": {
    call: { name: "edit_video", arguments: { inputPath: "./talk.mp4", outputPath: "talk-edited.mp4" } },
    check: `Play the MP4 and listen across each cut for a clipped word. ${VIDEO_CLI_SCOPE}`,
  },
  "add-captions": {
    call: { name: "add_captions", arguments: { inputPath: "./talk.mp4", outputPath: "captioned.mp4" } },
    check: "Play the MP4 and check that the words appear in time with the speech.",
  },
  "reframe-video": {
    call: { name: "reframe_video", arguments: { inputPath: "./talk.mp4", outputPath: "talk-vertical.mp4" } },
    check: "Play the MP4 and check that the frame follows the right person in each scene. It should be as long as the original.",
  },
};

// One command for many files or several steps. It belongs to no single tool, so /tools.json
// lists it beside the local server. The hosted server has no such call.
export const localBatch = {
  minVersion: BATCH_SINCE,
  versionCheck: "npx -y tooldrawer batch --help",
  cliCommand: "npx -y tooldrawer batch ./recordings --steps clean-audio,transcribe -o finished --format srt --json",
  call: { name: "run_batch", arguments: { inputs: ["/full/path/recordings"], steps: ["clean-audio", "transcribe"], outputDir: "/full/path/finished", format: "srt" } },
  check: "Compare total with the number of files you expected. If failed is above 0, read the manifest at manifestPath, fix those files and run the same command again.",
};

// The first screen an agent reads: what it is, the three ways in, and which call does the common jobs.
const QUICK_JOBS = [
  ["voice", "Voiceover or read text aloud, saved as WAV"],
  ["transcribe", "Transcribe a recording"],
  ["cutout", "Remove a photo background"],
  ["clean-audio", "Reduce background noise in speech"],
  ["add-captions", "Add word-by-word captions to a video"],
  ["edit-video", "Cut words, ums and pauses from a video"],
  ["reframe-video", "Make a wide video vertical, following the speaker"],
  ["upscale", "Enlarge a small image (4× on the web, 3× in chat or locally)"],
];
const QUICK_CLI = { transcribe: "transcribe ./recording.wav --json" };
function quickRow(site, [id, job]) {
  const t = catalogToolById.get(id);
  const cli = QUICK_CLI[id] ?? (LOCAL_CLI_EXAMPLES[id] ? cliCommand(id) : "");
  const local = cli ? "`" + cli + "`" + (CLI_SINCE[id] ? ` (${CLI_SINCE[id]} or later${id === "edit-video" ? "; ums and long pauses only" : ""})` : "") : "Hosted or browser only";
  return `| ${job} | ${hostedCall(t)} | ${local} | ${site}${t.path} |`;
}
const quickStart = site => `## Three ways to use it

1. **Hosted MCP, for chat apps.** Add \`${HOSTED_MCP_URL}\` (Streamable HTTP, no sign-in). Each call opens a panel where the person picks files, which stay on their device. In a host without panels, each call returns a browser link.
2. **Local CLI and stdio MCP, for files on this computer.** \`${LOCAL_MCP_COMMAND}\` starts a local MCP server. \`npx -y tooldrawer <command> --json\` runs one job and prints JSON. Needs Node.js 20.12 or later. Models download once.
3. **Browser link, nothing to install.** Send the person to a tool page such as ${site}/voice.

[Local stdio calls and output checks](${site}/tools.json). Use \`localRecipe.call\` where provided as example parameters for \`tools/call\` on the local server only.

## Which tool to call

| Job | Hosted MCP call | Local command, after \`npx -y tooldrawer\` | Browser |
| --- | --- | --- | --- |
${QUICK_JOBS.map(job => quickRow(site, job)).join("\n")}

For many files or several steps, use one local [batch](#many-files-or-several-steps) (${BATCH_SINCE} or later). The hosted server has no batch call.

Not sure which fits? Call \`find_tool\` with the job in a few words. Every tool is listed under Tools below.`;

const LOCAL_CLI_SECTION = `## Run locally in coding agents & terminals

Setup for coding agents: https://tooldrawer.app/install.md

Run ToolDrawer tools directly on local files with zero API keys or uploads. Model weights download once and cache in \`~/.cache/tooldrawer\`.

Start the local stdio MCP server:

\`\`\`sh
${LOCAL_MCP_COMMAND}
\`\`\`

Or run individual tools directly with structured \`--json\` output:

\`\`\`sh
${LOCAL_CLI_COMMANDS_BLOCK}
\`\`\`

${CLI_SINCE_NOTE}

For \`edit-video\`: ${CLI_NOTES["edit-video"]}

For \`reframe-video\`: ${CLI_NOTES["reframe-video"]}

### Many files or several steps

\`batch\` runs the same steps over files or folders. Each step opens the file the step before it saved. It needs tooldrawer ${BATCH_SINCE} or later. \`${localBatch.versionCheck}\` fails in older versions, and their local server does not list \`run_batch\`.

\`\`\`sh
${localBatch.cliCommand}
\`\`\`

The same job on the local MCP server:

\`\`\`json
${JSON.stringify(localBatch.call)}
\`\`\`

${localBatch.check} Finished files are skipped. To cut ums and pauses first, use the steps \`edit-video,transcribe\`. Steps always use the command names, with hyphens.

### Checking results and connecting steps

In ${BATCH_SINCE} or later, saving a file returns its \`path\` and a short summary. Add \`--full\` in the CLI or \`"full": true\` in MCP to get every field.

Run \`npx -y tooldrawer schema <command>\` to check the \`composition\` section. It lists the file types the tool \`accepts\` and \`produces\` and suggests a useful \`next\` tool.`;

// Links an agent can write when nothing is connected. The page reads them in applyQueryPrefill
// (src/ui/app.js). buildVoiceWebUrl writes the same voice link for the hosted connector.
const LINK_EXAMPLE_TEXT = "The red kite sailed over the dunes.";
const LINK_VOICES = KOKORO_VOICES.map(voice => "`" + voice.id + "`").join(", ");
const linkRules = site => `Percent-encode the text the way \`encodeURIComponent\` does. A space becomes \`%20\` and a new line \`%0A\`. To pick a narrator, add \`?voice=<id>\` before the \`#\`: ${LINK_VOICES}. Links under 2,000 characters are safest because some chat apps shorten longer ones. The page reads up to 8,000 characters of text. For longer text, link to ${site}/voice and ask the person to paste it. Text after the \`#\` stays in the browser and is not sent to ToolDrawer.`;
const toolLinks = {
  voice: site => `Link to \`${site}/voice#text=<percent-encoded text>\`. The page opens with the script ready to play. The person presses Play and can save a WAV.

Example: ${site}/voice?voice=bm_george#text=${encodeURIComponent(LINK_EXAMPLE_TEXT)}

${linkRules(site)}`,
};

const linkSection = site => `## Open a tool from a link

With no connector and no terminal, give the person a link. It opens the tool in their browser with the input loaded. No account or install is needed.

- [Read text aloud](${site}/voice): \`${site}/voice#text=<percent-encoded text>\` opens the script ready to play. The person presses Play and can save a WAV.

Example: ${site}/voice?voice=bm_george#text=${encodeURIComponent(LINK_EXAMPLE_TEXT)}

${linkRules(site)}`;

const agentIndexHead = site => `# ToolDrawer

> ${summary}

${BRAND.slogan}

${quickStart(site)}

## Privacy and calling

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
  ["/", '<https://tooldrawer.app/>; rel="canonical", </llms.txt>; rel="alternate"; type="text/plain"' + AGENT_LINKS_SUFFIX],
]);
for (const tool of tools) {
  precomputedAgentLinks.set(
    tool.path,
    `<https://tooldrawer.app${tool.path}>; rel="canonical", <${tool.path}.md>; rel="alternate"; type="text/markdown"${AGENT_LINKS_SUFFIX}`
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
  for (let i = 0; i < leadFirst.length; i++) {
    const t = leadFirst[i];
    const g = guides[t.id];
    if (i > 0) toolLines += "\n";
    toolLines += `- [${g.linkText}](${site}${t.path}.md) · [Open in browser](${site}${t.path}): ${hostedCall(t)} · ${toolDescription(g)}`;
  }

  let taskLines = "";
  for (let i = 0; i < SEARCH_PAGES.length; i++) {
    const page = SEARCH_PAGES[i];
    if (i > 0) taskLines += "\n";
    taskLines += `- [${page.h1}](${site}${page.path}): ${page.description} · [Markdown](${site}${page.path}.md)`;
  }

  const text = `${agentIndexHead(site)}${linkSection(site)}

${LOCAL_CLI_SECTION}

## Tools

${toolLines}

## Free tools by task

These pages open the same tools in the browser, with notes on privacy and limits.

${taskLines}

## Reference

- [All tool guides](${site}/llms-full.txt)
- [Tool IDs, browser links and MCP input schemas](${site}/tools.json)
- [Connect Claude or ChatGPT](${site}/docs)
- [Model directory](${site}/local-models.html)
- [Workflow skills and digests](${site}/.well-known/agent-skills/index.json)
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

// Task pages and their Markdown twins share the examples, questions and limits.
// Preserve sample fragments when the text is read outside the original site.
export function taskMarkdown(page, site) {
  const tool = catalogToolById.get(page.tool);
  const name = websiteApps[page.tool] || tool.name;
  const parts = [
    `# ${page.h1}`,
    page.lede,
    `[Open ${name}](${site}${page.path}) · [Tool guide](${site}${tool.path}.md)`,
    factLines(page.tool),
  ];
  for (const { h, p = [], steps, list, code, after } of page.sections) {
    parts.push(`## ${h}`, ...p);
    if (steps) parts.push(steps.map((step, i) => `${i + 1}. ${step}`).join("\n"));
    if (list) parts.push(list.map(item => `- ${item}`).join("\n"));
    if (code) parts.push("```\n" + code + "\n```");
    if (after) parts.push(after);
  }
  parts.push("## Questions");
  for (const { q, a } of page.faq) parts.push(`### ${q}`, a);
  const related = page.related.map(path => `- [${SEARCH_PAGE_BY_PATH.get(path).h1}](${site}${path})`);
  parts.push("## More free tools", [...related, `- [All tools](${site}/tools)`].join("\n"));
  return parts.join("\n\n").replace(/\]\(\//g, () => `](${site}/`) + "\n";
}

function renderToolMarkdown(tool, site, level) {
  const { id, name, path } = tool;
  const g = guides[id];
  const steps = staticStepsById.get(id) ?? g.steps.map((step, i) => (i + 1) + ". " + step).join("\n");
  const call = hostedMcpOmits.includes(id)
    ? `The hosted MCP endpoint does not offer it. Use the browser link, or the local CLI and stdio MCP, where the tool is ${callLabel(tool)}.`
    : `Use \`open_tool\` with \`{"tool_id":"${id}"}\` for private input. The direct MCP tool is ${callLabel(tool)}.`;
  let related = "";
  for (let i = 0; i < g.related.length; i++) {
    const key = g.related[i];
    if (i > 0) related += "\n";
    related += `- [${guides[key].linkText}](${site}/${key}.md)`;
  }
  const localCli = LOCAL_CLI_EXAMPLES[id];
  const localSection = localCli
    ? `\n${level}# Run locally from a terminal or coding agent\n\nRun directly on local files with zero API keys or uploads (model weights cache in \`~/.cache/tooldrawer\`), or connect via local stdio MCP (\`${LOCAL_MCP_COMMAND}\`):\n\n\`\`\`sh\n${localCli}\n\`\`\`\n${CLI_NOTES[id] ? `\n${CLI_NOTES[id]}\n` : ""}`
    : "";
  const recipe = localRecipes[id];
  const stdioSection = recipe
    ? `\n${level}# Local stdio MCP example${CLI_SINCE[id] ? ` (v${CLI_SINCE[id]} or later)` : ""}

Use these \`tools/call\` parameters only on the local server. Replace the example input and use a new output path on the machine running the server.

\`\`\`json
${JSON.stringify(recipe.call)}
\`\`\`

${recipe.check}
`
    : "";
  const link = toolLinks[id];
  const linkBlock = link ? `\n${level}# Open from a link, with nothing installed\n\n${link(site)}\n` : "";
  return `${level} ${name} | ${g.linkText}

${g.summary}${g.agentNote ? "\n\n" + g.agentNote : ""}

[Open ${name}](${site}${path})

${factLines(id)}

${level}# ${g.heading}

${steps}

${examples[id]}

${level}# ${g.question}

${g.answer}

${level}# Use in chat

${level === "#" ? `Connect to ${HOSTED_MCP_URL}. ${call} See [input schemas](${site}/tools.json).\n\n${instructions}\n\n${privacy}` : call}
${linkBlock}${localSection}${stdioSection}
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
  for (let i = 0; i < leadFirst.length; i++) {
    if (i > 0) body += "\n";
    body += renderToolMarkdown(leadFirst[i], site, "##");
  }
  const text = `${FULL_REF_HEAD}${site}/tools.json).

[Connection guide](${site}/docs) · [Privacy](${site}/privacy)

${quickStart(site)}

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
  return `<https://tooldrawer.app${path}>; rel="canonical", <${path}.md>; rel="alternate"; type="text/markdown"${AGENT_LINKS_SUFFIX}`;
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
