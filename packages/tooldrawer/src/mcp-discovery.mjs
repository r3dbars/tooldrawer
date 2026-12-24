// Scalable local catalog search and two-stage stdio MCP discovery (find_tool + run_tool).
// Shared by `tooldrawer list --query` and `tooldrawer mcp --two-stage` (or automatically
// when the local catalog grows past MAX_DIRECT_LOCAL_TOOLS).
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { LOCAL_TOOLS, findTool } from "./catalog.mjs";
import { inputError } from "./core/errors.mjs";
import { fold, OTHER_NAMES } from "./shared/tool-names.js";
import { suggestCommand, websiteOnly, retiredCommand } from "./suggest.mjs";

export const MAX_DIRECT_LOCAL_TOOLS = 13;
const MAX_BROWSE_LOCAL = 15;
const MAX_SEARCH_LOCAL = 8;

const STOPWORDS = new Set((
  "a an and any are be can do does for from get got has have help how i in into is it me my " +
  "need now of on or out please ready show so some something that the there this to tool tools " +
  "tooldrawer up want what which who with you your list all available"
).split(" "));

const GENERIC = new Set((
  "audio sound voice speech recording recordings video videos clip clips footage movie film " +
  "photo photos image images picture pictures file files document documents pdf pdfs text txt " +
  "mp3 mp4 wav m4a mov webm ogg flac png jpg jpeg webp save export local locally computer free " +
  "copy new make create turn use run open result input output"
).split(" "));

const norm = (value) => String(value ?? "").toLowerCase().trim();
const tokenize = (value) => norm(value)
  .split(/[^a-z0-9+.#]+/)
  .map((t) => t.replace(/^[.#]+|[.#]+$/g, ""))
  .filter((t) => t && !STOPWORDS.has(t));
const stem = (word) => (word.length <= 4 ? word : word.replace(/(ing|ers|er|ed|es|s|e|ion|ions)$/, ""));

function bigramsOf(text) {
  const raw = tokenize(text);
  const out = [];
  for (let i = 0; i + 1 < raw.length; i++) {
    const a = raw[i], b = raw[i + 1];
    if (a === b || (GENERIC.has(a) && GENERIC.has(b))) continue;
    const ra = stem(a), rb = stem(b);
    if (ra.length >= 2 && rb.length >= 2) out.push(ra + "_" + rb);
  }
  return out;
}

const OTHER_BY_CLI = new Map(
  Object.entries(OTHER_NAMES).map(([id, names]) => [id === "voice" ? "speak" : id, names]),
);

function buildLocalIndex(tools) {
  const rootDf = new Map();
  const bigramDf = new Map();
  const items = tools.map((tool, index) => {
    const wordsByInitial = new Map();
    const roots = new Set();
    const bigrams = new Set();
    const aliases = OTHER_BY_CLI.get(tool.cliName) ?? [];
    for (const [text, weight, forBg] of [
      [tool.id.replaceAll("-", " "), 6, true],
      [tool.cliName.replaceAll("-", " "), 6, true],
      [tool.title, 6, true],
      [tool.mcpName.replaceAll("_", " "), 5, false],
      [aliases.join(" "), 4, true],
      [tool.summary, 3, true],
      [tool.inputSummary, 2, false],
      [tool.outputSummary, 2, false],
      [tool.model, 1.5, false],
    ]) {
      for (const word of tokenize(text)) {
        const root = stem(word);
        if (weight >= 2) roots.add(root);
        if (!wordsByInitial.has(word[0])) wordsByInitial.set(word[0], []);
        wordsByInitial.get(word[0]).push({ word, root, weight });
      }
      if (forBg) for (const bg of bigramsOf(text)) bigrams.add(bg);
    }
    for (const root of roots) rootDf.set(root, (rootDf.get(root) ?? 0) + 1);
    for (const bg of bigrams) bigramDf.set(bg, (bigramDf.get(bg) ?? 0) + 1);
    return { tool, index, wordsByInitial, bigrams };
  });
  return { items, n: items.length, rootDf, bigramDf };
}

const smoothIdf = (df, n) => Math.log(1 + (n - df + 0.5) / (df + 0.5));
const indexCache = new WeakMap();
function getLocalIndex(tools) {
  let idx = indexCache.get(tools);
  if (!idx) {
    idx = buildLocalIndex(tools);
    indexCache.set(tools, idx);
  }
  return idx;
}

/**
 * Rank local CLI/MCP tools for a plain-English task query.
 * Exact live ID/CLI/MCP names always win over aliases.
 */
export function searchLocalTools(query, tools = LOCAL_TOOLS, { limit = MAX_SEARCH_LOCAL } = {}) {
  const typed = typeof query === "string" ? query.trim() : "";
  if (!typed) {
    const truncated = tools.length > MAX_BROWSE_LOCAL;
    return {
      query: "",
      total: tools.length,
      truncated,
      matches: truncated ? tools.slice(0, MAX_DIRECT_LOCAL_TOOLS) : [...tools],
    };
  }

  // Pass 1: exact live tool id, cliName, mcpName or title takes precedence over synonyms.
  const exactFold = fold(typed);
  const direct =
    tools.find((t) => fold(t.id) === exactFold || fold(t.cliName) === exactFold || fold(t.mcpName) === exactFold) ??
    tools.find((t) => fold(t.title) === exactFold);
  if (direct) return { query: typed, total: tools.length, truncated: false, matches: [direct] };

  // Pass 2: alias lookup from OTHER_NAMES when no live tool owns that exact name.
  const aliasCmd = suggestCommand(typed, { toolsOnly: true });
  if (aliasCmd && typed.split(/\s+/).length <= 3) {
    const aliased = tools.find((t) => t.cliName === aliasCmd);
    if (aliased) return { query: typed, total: tools.length, truncated: false, matches: [aliased] };
  }

  const tokens = [...new Set(tokenize(typed))].map((token) => ({ token, root: stem(token) }));
  if (!tokens.length) {
    const truncated = tools.length > MAX_BROWSE_LOCAL;
    return {
      query: typed,
      total: tools.length,
      truncated,
      matches: truncated ? tools.slice(0, MAX_DIRECT_LOCAL_TOOLS) : [...tools],
    };
  }

  const queryBigrams = [...new Set(bigramsOf(typed))];
  const corpus = getLocalIndex(tools);
  const scored = corpus.items.map(({ tool, index, wordsByInitial, bigrams }) => {
    let score = 0;
    let specificHits = 0;
    for (const { token, root } of tokens) {
      const bucket = wordsByInitial.get(token[0]);
      if (!bucket) continue;
      for (const cand of bucket) {
        const exact = cand.word === token || (root.length >= 4 && cand.root === root);
        if (exact || (token.length >= 3 && cand.word.startsWith(token)) || (cand.word.length >= 4 && token.startsWith(cand.word))) {
          const idf = smoothIdf(corpus.rootDf.get(cand.root) ?? 1, corpus.n);
          const precision = exact ? 1.15 : 0.85;
          if (GENERIC.has(token) || GENERIC.has(cand.word)) {
            score += 0.35 * cand.weight * Math.min(idf, 1.2);
          } else {
            score += cand.weight * idf * precision;
            specificHits += 1;
          }
          break;
        }
      }
    }
    for (const bg of queryBigrams) {
      if (bigrams.has(bg)) {
        score += 6 * smoothIdf(corpus.bigramDf.get(bg) ?? 1, corpus.n);
        specificHits += 1;
      }
    }
    return { tool, index, score, specificHits };
  });

  const top = Math.max(0, ...scored.map((r) => r.score));
  const floor = Math.max(2, top * 0.35);
  const matches = scored
    .filter((r) => r.score >= floor && (tokens.length < 2 || r.specificHits > 0))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((r) => r.tool);

  return { query: typed, total: tools.length, truncated: false, matches };
}

export const TWO_STAGE_LOCAL_INSTRUCTIONS = [
  "ToolDrawer runs locally with two-stage discovery. Call find_tool with a short task description to locate a local tool and its input schema, then call run_tool with tool_id and arguments (or call a known direct tool name). Use run_batch for multiple files.",
  "Use only supplied inputs and absolute paths. Relative paths start in the server launch folder. Models download once and files are never uploaded. Saves return a short receipt with path.",
].join("\n");

const TWO_STAGE_LISTED = new Set(["find_tool", "run_tool", "run_batch"]);

/**
 * Enable compact two-stage discovery (find_tool + run_tool + run_batch) in tools/list
 * while keeping every registered direct local tool callable via tools/call.
 */
export function enableTwoStageDiscovery(server, { tools = LOCAL_TOOLS, failedCall } = {}) {
  const READ_ONLY_LOCAL = Object.freeze({
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  });
  const RUN_TOOL_ANNOTATIONS = Object.freeze({
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  });

  server.registerTool(
    "find_tool",
    {
      title: "Find Local Tool",
      description:
        "Search all local ToolDrawer tools by task description and return matching tool IDs, summaries and JSON input schemas. " +
        "Use it to discover which local tool fits a file job before calling run_tool, not to execute a job itself. " +
        "To run a matched tool use run_tool. For many files in one sequence use run_batch. " +
        "Pass query as a short English phrase such as remove background noise, or omit query to browse featured tools; set includeSchema=false for a shorter list. " +
        "Runs locally with no network or downloads, changes no file, and returns matches with tool_id and inputSchema.",
      inputSchema: z.strictObject({
        query: z.string().trim().max(512).optional()
          .describe("Optional short English task description, e.g. remove background from photo. Omit to browse featured tools."),
        limit: z.number().int().min(1).max(15).optional()
          .describe("Maximum matching tools to return, from 1 to 15 (default 8)."),
        includeSchema: z.boolean().optional()
          .describe("Include each matched tool's inputSchema for run_tool (default true)."),
      }),
      annotations: READ_ONLY_LOCAL,
    },
    async ({ query = "", limit = MAX_SEARCH_LOCAL, includeSchema = true } = {}) => {
      const { matches, total, truncated } = searchLocalTools(query, tools, { limit });
      const results = matches.map((t) => ({
        tool_id: t.cliName,
        mcpName: t.mcpName,
        title: t.title,
        summary: t.summary,
        approxSize: t.approxSize,
        exampleCli: t.exampleCli,
        ...(includeSchema ? { inputSchema: t.jsonSchema.input } : {}),
      }));
      const note = results.length
        ? truncated
          ? `Showing ${results.length} of ${total} local tools. Pass a specific query to search all ${total} tools, then execute with run_tool.`
          : `Found ${results.length} local tool${results.length === 1 ? "" : "s"} of ${total}. Execute a match via run_tool with its tool_id and arguments, or pass arguments: {} for its free browser link.`
        : `No local tool matched "${query}". Omit query to browse featured tools or try a plain English task description.`;
      const structured = { query, total, matches: results, note };
      return { structuredContent: structured, content: [{ type: "text", text: JSON.stringify(structured) }] };
    },
  );

  // Capture the SDK's native CallToolRequestSchema handler so run_tool reuses the
  // exact same Zod validation, progress, receipts, and error paths as direct calls.
  const nativeCall = server.server._requestHandlers.get("tools/call");
  const nativeList = server.server._requestHandlers.get("tools/list");

  server.registerTool(
    "run_tool",
    {
      title: "Run Local Tool",
      description:
        "Execute one local ToolDrawer tool on this computer by tool_id with its arguments and save the output file. " +
        "Use it after find_tool for a single local job, not for multi-file batches (use run_batch) or searching (use find_tool). " +
        "Pass tool_id from find_tool and an arguments object matching its inputSchema; pass arguments: {} for a free browser link. " +
        "Models download once locally and files are never uploaded. Replacing an existing file requires overwrite=true. Returns a short receipt with path, bytes and sha256.",
      inputSchema: z.strictObject({
        tool_id: z.string().trim().min(1).max(80)
          .describe("Local tool ID or MCP name from find_tool, such as speak, transcribe, cutout or clean-audio."),
        arguments: z.record(z.string(), z.unknown()).optional()
          .describe("Arguments object matching the target tool's inputSchema from find_tool. Pass {} for its browser link."),
      }),
      annotations: RUN_TOOL_ANNOTATIONS,
    },
    async ({ tool_id, arguments: toolArgs = {} }, extra) => {
      try {
        const entry = findTool(tool_id);
        if (!entry) {
          const page = websiteOnly(tool_id);
          if (page) throw inputError(`"${tool_id}" runs in the browser, not on this server.`, `Give the person this link: ${page}.`);
          const retired = retiredCommand(tool_id);
          const suggestion = !retired && suggestCommand(tool_id, { toolsOnly: true });
          throw inputError(
            retired ?? `Unknown local tool "${tool_id}".`,
            suggestion ? `Call run_tool with tool_id "${suggestion}", or call find_tool.` : "Call find_tool to search available local tools.",
          );
        }
        return await nativeCall(
          { method: "tools/call", params: { name: entry.mcpName, arguments: toolArgs } },
          extra,
        );
      } catch (err) {
        return failedCall ? failedCall(err) : { isError: true, content: [{ type: "text", text: err?.message ?? String(err) }] };
      }
    },
  );

  // Override tools/list to expose only the compact two-stage surface while keeping
  // every direct tool enabled in server._registeredTools for backwards compatibility.
  server.server.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
    const result = await nativeList(request, extra);
    return {
      ...result,
      tools: result.tools.filter((tool) => TWO_STAGE_LISTED.has(tool.name)),
    };
  });

  // Preserve native CallToolRequestSchema reference for clarity and explicitness.
  if (nativeCall) {
    server.server.setRequestHandler(CallToolRequestSchema, nativeCall);
  }
}
