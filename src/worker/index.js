import { mcpAnalytics } from "./mcp-analytics.js";
import { collect, observeDiscovery, observeRpc, tagReply } from "./observability.js";
import { buildVoiceWebUrl } from "../voice-url.js";
import { videoUrl, youtubeId } from "../youtube.js";
import { youtubeResponse } from "./youtube.js";
import { directoryIds } from "../edition.js";
import { workflows } from "../tools/workflow-list.js";
import { HOSTED_MCP_URL } from "../connectors.js";
import { APP_BUILD, HOME_VERSION, HOME_CSS, CLIENT_JS, ENGINE_PATH, DIRECTORY_HASH, DIRECTORY_HTML, CHUNKS, GUIDE_JS, GUIDE_VERSION, UI_HTML, UI_HASH, STANDALONE_HTML, TOOLS_CSS, CSS_VERSION, TOOLS_JS, JS_VERSION } from "./html.generated.js";
import {
  injectAppRouteMeta,
  renderDocsPage,
  renderSupportPage,
  renderProPage,
  renderPrivacyPage,
  renderTermsPage,
} from "./pages.js";
import { renderLandingPage } from "./landing.js";
import { BRAND, TOOLS_CATALOG, searchCatalog, getToolById } from "./catalog.js";
import { agentIndex, fullReference, agentLinks, toolMarkdown, cardResponse } from "./discovery.js";
import { prefersMarkdown } from "./accept.js";
import { examples } from "../examples.js";
import { guides } from "../guides.js";

const UI_RESOURCE_URI = `ui://tooldrawer/app-${UI_HASH}.html`;
const RESOURCE_MIME_TYPE = "text/html;profile=mcp-app";
const SERVER_INFO = {
  name: "tooldrawer",
  version: "0.4.1",
};

const CSP_CONFIG = {
  connectDomains: [
    "https://storage.googleapis.com",
    "https://models.tooldrawer.app",
    "https://huggingface.co",
    "https://*.huggingface.co",
    "https://*.hf.co",
    "https://*.xethub.hf.co",
    "https://cdn.jsdelivr.net",
    "https://fastly.jsdelivr.net",
  ],
  resourceDomains: [
    "https://i.ytimg.com",
    "https://storage.googleapis.com",
    "https://models.tooldrawer.app",
    "https://cdn.jsdelivr.net",
    "https://fastly.jsdelivr.net",
    "https://huggingface.co",
    "https://*.huggingface.co",
    "https://*.hf.co",
    "https://*.xethub.hf.co",
  ],
};

const TOOL_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const UI_TOOL_META = {
  ui: { resourceUri: UI_RESOURCE_URI },
  "ui/resourceUri": UI_RESOURCE_URI,
  "openai/outputTemplate": UI_RESOURCE_URI,
};

const KOKORO_VOICES = ["af_heart", "af_bella", "af_nova", "af_sky", "am_michael", "am_adam", "bf_emma", "bm_george"];
const DEFAULT_VOICE = "af_heart";

// Only drawers with a paste field can accept text from chat. Files stay in the panel.
function drawerTool(name, description, textDescription) {
  return {
    name,
    title: getToolById(name).name,
    description,
    annotations: { ...TOOL_ANNOTATIONS },
    inputSchema: {
      type: "object",
      properties: textDescription ? { text: { type: "string", description: textDescription } } : {},
      additionalProperties: false,
    },
    _meta: { ...UI_TOOL_META },
  };
}

const DRAWER_TOOLS = [
  ...workflows.map(t => drawerTool(t.mcpToolName, t.tagline + " Pick " + t.formats + " locally. " + guides[t.id].limit)),
  drawerTool(
    "redact",
    "Mask sensitive details in an image, PDF or text before sharing. Open the local review panel and ask the user to check every page. For private text, omit text and paste in the panel.",
    "Optional text already in chat to redact. For private text, omit this and paste it directly in the panel."
  ),
  drawerTool(
    "clean_audio",
    "Reduce fan noise, hiss and background sounds in speech. In the local panel, choose audio or video, optionally select Shorten pauses and save a mono WAV. For a transcript use transcribe_audio."
  ),
  drawerTool(
    "cutout",
    "Remove a photo background locally. Save a transparent PNG or choose White or Dark in the panel and select Save with background for a flattened PNG. For masking private details use redact."
  ),
  drawerTool(
    "extract",
    "Copy printed text from a screenshot, photo or scanned PDF using local OCR. In the panel, use Check a quote to compare wording with the extracted text. For rows and columns use spreadsheet."
  ),
  drawerTool(
    "spreadsheet",
    "Convert receipts or photographed tables into editable rows and CSV. Pick images or PDFs locally. Receipts yield one total per page. For plain text use extract."
  ),
  drawerTool(
    "caption",
    "Create timed English subtitles from local audio or video. Edit captions in the panel and export SRT or WebVTT, or choose Save TXT for the edited words without timestamps. For transcription alone use transcribe_audio."
  ),
  drawerTool(
    "audiobook",
    "Narrate a PDF, article or long draft in chapters and export WAV audio. Pick a file locally or use text already in chat. For a short script use read_aloud.",
    "Optional article or book text already in chat to narrate."
  ),
  drawerTool(
    "clip",
    "Find a spoken passage in an English recording and trim it by transcript. The user picks audio or video locally. The saved excerpt is audio only."
  ),
  drawerTool(
    "upscale",
    "Enlarge a small photo to 3× width and height. Choose the image locally, compare detail and save a PNG. Estimated detail can change lettering."
  ),
  drawerTool(
    "cluster",
    "Sort English notes or feedback by topic without dropping repeated lines. Choose a list locally, adjust the groups and save TXT.",
    "Optional notes already in chat, one per line. For private notes omit text and paste inside the panel."
  ),
  drawerTool("attention", "See what might catch the eye first. Choose a screenshot, poster or photo. Adjust the overlay to compare hot spots with your headline or call to action. Warm colors indicate stronger predicted attention. This estimate cannot measure eye movements or clicks. Files are chosen locally."),
  drawerTool("charts", "Save figures and tables from a PDF as images. Choose an unlocked PDF with up to 30 pages. Review the figures in page order. Check each crop. The detector can miss figures or their captions. Table images keep the original layout as pixels. Files are chosen locally."),
  drawerTool("grab", "Tap one object to lift it out of a photo. Open a photo containing the object you want. Tap inside the object. Use Choose another to try a different point. Choose a clear object. Fine details and overlapping items can merge into the selection. Files are chosen locally."),
  drawerTool("whiteboard", "Straighten a board photo and soften shadows. Choose a photo with the whole board visible. Drag the four corners to the board edges. Visible edges help. If a corner is missing, adjust it manually. Faint marks can wash out during cleanup. Files are chosen locally."),
  drawerTool("takes", "Find video takes marked with a thumbs-up. Open a video with a thumbs-up after each good take. Choose a take and adjust its start and end in seconds. Hold a thumbs-up for a second after each take. Brief gestures can be missed. Clip boundaries are approximate. Files are chosen locally."),
  drawerTool("trace", "Turn a favorite photo into a coloring sheet. Pick a photo with a simple background. Adjust the amount of detail and the ink darkness. Files are chosen locally."),
  drawerTool("erase", "Brush away a small object in a photo. Pick a picture and adjust the brush size. Paint over a small distraction and choose Erase. Files are chosen locally."),
  drawerTool("compare", "Compare revisions and see exactly what moved. Choose the earlier version or paste its text. Add the revision and select Compare versions. Files are chosen locally.", "Optional source text already in chat. Omit for private work."),
  drawerTool("client_check", "Find leftover client names before sending a proposal. Pick a proposal or paste the draft. Enter the intended recipient and choose Check names. Files are chosen locally.", "Optional source text already in chat. Omit for private work."),
  drawerTool("fit_thread", "Pick relevant messages for your next chat. Paste the conversation with speaker labels or choose a text file. Enter a question and character budget to rank the messages. Files are chosen locally.", "Optional source text already in chat. Omit for private work."),
  drawerTool("dumpling", "Turn a selfie into an animated dumpling sticker. Pick a photo or a short video with one clearly visible face. Preview the dumpling acting out your expression. Files are chosen locally."),
];

const TOOLS = [
  {
    name: "read_aloud",
    title: "Text to Speech",
    description:
      "Create a voiceover from a script or read a draft aloud. Preview eight voices and save a WAV. Opens a player for text already in chat. For private text call open_tool with only tool_id voice. For chapter narration use audiobook.",
    annotations: { ...TOOL_ANNOTATIONS },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        text: {
          type: "string",
          description: "The text to read aloud using Kokoro voice.",
        },
        voice: {
          type: "string",
          enum: KOKORO_VOICES,
          description: "Optional voice ID (default: af_heart).",
        },
      },
      required: ["text"],
    },
    _meta: { ...UI_TOOL_META },
  },
  {
    name: "transcribe_audio",
    title: "Transcribe Audio or Get YouTube Captions",
    description:
      "Open a panel for local audio transcription or a searchable YouTube transcript. Pass youtube_url for a public video. The user selects Get transcript to check for captions. They can also paste captions or transcribe a playing tab in desktop Chrome or Edge. Sharing with chat is optional. In the panel, Check a quote compares wording with the transcript only. For timed subtitles use caption. For noise removal use clean_audio.",
    annotations: { ...TOOL_ANNOTATIONS },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        youtube_url: {
          type: "string",
          description: "Optional HTTPS YouTube video link. Only the video ID is needed for lookup.",
        },
        hint: {
          type: "string",
          description: "Optional short note about what the user wants to do with the transcript.",
        },
      },
    },
    _meta: { ...UI_TOOL_META },
  },
  ...DRAWER_TOOLS,
  {
    name: "find_tool",
    title: "Find a Local Tool in ToolDrawer",
    description:
      "Find a local tool by the desired outcome. Returns matching tools, call names and browser links without opening a panel. Use a generic query without private material. Omit the query to list all tools.",
    annotations: { ...TOOL_ANNOTATIONS },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: {
          type: "string",
          description: "What the user wants to do, or leave empty to list all tools.",
        },
      },
    },
  },
  {
    name: "open_tool",
    title: "Open a ToolDrawer Tool",
    description:
      "For requests to open or browse ToolDrawer use tool_id home. For a specific task open a local panel by tool_id (for example 'voice' or 'transcribe'). Files selected inside the tool are processed locally. Text supplied through chat reaches the hosted MCP server.",
    annotations: { ...TOOL_ANNOTATIONS },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        tool_id: {
          type: "string",
          description: "Use home for the interactive library, or a tool ID from find_tool.",
        },
        text: {
          type: "string",
          description: "Optional text already in chat for Text to Speech, Audiobook, Redact, What Changed?, Wrong Client Check, Fit This Thread or Note Sorter. Pick private files in the local panel.",
        },
        voice: {
          type: "string",
          description: "Optional voice ID or name (for voice).",
        },
        hint: {
          type: "string",
          description: "Optional short note about the task (for transcribe).",
        },
      },
      required: ["tool_id"],
    },
    _meta: { ...UI_TOOL_META },
  },
];

const directoryUri = `ui://tooldrawer/claude-${DIRECTORY_HASH}.html`;
const directoryMeta = {
  ui: { resourceUri: directoryUri }, "ui/resourceUri": directoryUri,
};
const directoryNames = new Set(directoryIds.map(id => getToolById(id).mcpToolName));
const directoryTools = TOOLS.filter(t => directoryNames.has(t.name) || ["open_tool", "find_tool"].includes(t.name))
  .map(t => {
    if (t.name === "find_tool") return t;
    const entry = { ...t, _meta: directoryMeta };
    if (t.name === "open_tool") {
      entry.description = "Open ToolDrawer with tool_id home to browse, or open a document or transcription tool from find_tool.";
      entry.inputSchema = { ...t.inputSchema, properties: {
        tool_id: { type: "string", enum: ["home", ...directoryIds] },
        text: { type: "string", description: "Optional text for a panel that accepts pasted text." },
        hint: t.inputSchema.properties.hint,
      }};
    }
    return entry;
  });

const VOICE_NAME_ALIASES = new Map(KOKORO_VOICES.map(id => [id.split("_")[1], id]));

function normalizeVoice(voice = DEFAULT_VOICE) {
  // Older clients send display names or a name with a different voice prefix.
  return VOICE_NAME_ALIASES.get(voice.trim().toLowerCase().replace(/^[ab][fm]_/, ""));
}

function catalogList() {
  return Array.isArray(TOOLS_CATALOG) ? TOOLS_CATALOG : [];
}

function liveCatalogTools() {
  return catalogList().filter((tool) => tool && tool.status === "live");
}

function toolWebUrl(tool, origin) {
  const path = typeof tool?.path === "string" && tool.path.startsWith("/") ? tool.path : `/${tool?.id || ""}`;
  return new URL(path, origin).toString();
}

function howToOpen(tool) {
  const viaOpen = `call open_tool with {"tool_id":"${tool.id}"}`;
  return tool.mcpToolName
    ? `Call ${tool.mcpToolName} directly, or ${viaOpen}.`
    : `${viaOpen.charAt(0).toUpperCase()}${viaOpen.slice(1)}.`;
}

function summarizeLiveTool(tool, origin) {
  return {
    id: tool.id,
    mcpToolName: tool.mcpToolName,
    openArgs: { tool_id: tool.id },
    name: tool.name,
    model: tool.model,
    size: tool.size,
    tagline: tool.tagline,
    webUrl: toolWebUrl(tool, origin),
    howToOpen: howToOpen(tool),
  };
}

function summarizeUpcomingTool(tool) {
  return {
    id: tool.id,
    name: tool.name,
    model: tool.model,
    size: tool.size,
    tagline: tool.tagline,
    status: "soon",
  };
}

function textResult(payload, withUi = false) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
    ...(withUi ? { _meta: { ...UI_TOOL_META } } : {}),
  };
}

function buildLiveToolResult(tool, args, origin) {
  if (tool.id === "voice") {
    const text = typeof args.text === "string" ? args.text : "";
    const voice = normalizeVoice(args.voice) ?? DEFAULT_VOICE;
    const webUrl = buildVoiceWebUrl(origin, text, voice);
    return textResult(
      {
        tab: "voice",
        text,
        voice,
        webUrl,
        note: `This opens the Text to Speech player. No audio has been generated yet. ${text.trim() ? "Review the script" : "Paste a script in Edit or choose a sample"} and press Play. Text supplied through chat reaches the hosted MCP server. If the panel or Kokoro fails to start, offer the webUrl.${text.trim() && !new URL(webUrl).hash ? " Paste the script again in the browser." : ""}`,
      },
      true
    );
  }

  if (tool.id === "transcribe") {
    const id = youtubeId(args.youtube_url);
    if (id) return textResult({
      tab: "transcribe", youtube_url: videoUrl(id),
      webUrl: new URL("/transcribe#youtube=" + id, origin).toString(),
      note: "The video link is ready. Select Get transcript in the panel. If lookup fails, paste the text from Show transcript or open the browser tool to transcribe shared tab audio in desktop Chrome or Edge. If no panel appears, share the webUrl. No transcript has been fetched yet.",
    }, true);
    return textResult(
      {
        tab: "transcribe",
        hint: typeof args.hint === "string" ? args.hint : "",
        webUrl: new URL("/transcribe", origin).toString(),
        note: "ToolDrawer Transcribe is ready. Ask the user to choose audio inside the panel, record, or try the 11-second sample. No audio has been transcribed yet. Send to chat is optional where supported. If your host does not render interactive MCP Apps, share the direct webUrl with the user so they can open it in one click.",
      },
      true
    );
  }

  const payload = { tab: tool.id, webUrl: toolWebUrl(tool, origin) };
  if (["redact", "audiobook", "fit-thread", "client-check", "compare", "cluster"].includes(tool.id) && typeof args.text === "string" && args.text) payload.text = args.text;
  const next = payload.text?.trim()
    ? "In the panel, review the prefilled text and select " + (tool.id === "redact" ? "Review text." : tool.id === "audiobook" ? "Set up chapters." : "Continue.")
    : tool.id === "cutout" ? "Try a sample or choose a photo in the panel, even if it is attached to chat. Select Save transparent PNG."
    : tool.id === "spreadsheet" ? "Try a sample or select all receipts together, one per page. Review totals and Save CSV before starting over."
    : "Select “" + tool.pick + "” inside the panel or try a sample.";
  payload.note = `ToolDrawer ${tool.name || tool.id} is ready. ${next} No file has been processed yet. Files chosen in the panel are processed locally. Text supplied through chat reaches the hosted MCP server. If your host does not render interactive MCP Apps, share the direct webUrl.${payload.text?.trim() ? " In the browser, paste the text again. The link does not include it." : ""}`;
  return textResult(payload, true);
}

function buildFindToolResult(args, origin, focused) {
  const query = typeof args.query === "string" ? args.query.trim() : "";
  const result = searchCatalog(query) || {};
  if (focused) {
    result.liveMatches = result.liveMatches.filter(t => directoryIds.includes(t.id));
    result.upcomingMatches = [];
    result.totalLive = result.totalCatalog = directoryIds.length;
  }
  const liveMatches = Array.isArray(result.liveMatches) ? result.liveMatches : [];
  const upcomingMatches = Array.isArray(result.upcomingMatches) ? result.upcomingMatches : [];
  const totalLive = Number.isFinite(result.totalLive) ? result.totalLive : liveCatalogTools().length;
  const totalCatalog = Number.isFinite(result.totalCatalog) ? result.totalCatalog : catalogList().length;

  let note;
  if (liveMatches.length > 0) {
    note = `ToolDrawer has ${liveMatches.length === 1 ? "a ready tool" : `${liveMatches.length} ready tools`} for this. Open one directly by name or with open_tool, or share the webUrl. Choose files in the panel for local processing.`;
  } else if (upcomingMatches.length > 0) {
    note = `Nothing ready for this yet, but ToolDrawer has ${upcomingMatches.length === 1 ? "a matching tool" : `${upcomingMatches.length} matching tools`} in the workshop. See everything at ${origin}/#drawer.`;
  } else {
    note = `No ToolDrawer tool matches${query ? ` "${query}"` : ""} yet. There are ${totalLive} ready tools; call find_tool with an empty query to list them, or browse ${origin}/#drawer.`;
  }

  return textResult({
    query,
    readyNow: liveMatches.map((tool) => summarizeLiveTool(tool, origin)),
    comingSoon: upcomingMatches.map(summarizeUpcomingTool),
    totalLive,
    totalCatalog,
    note,
  });
}

function buildOpenToolResult(args, origin) {
  const toolId = typeof args.tool_id === "string" ? args.tool_id.trim() : "";
  const tool = toolId ? getToolById(toolId) || getToolById(toolId.toLowerCase()) : null;
  const liveTools = liveCatalogTools().map((t) => summarizeLiveTool(t, origin));
  const drawerUrl = `${origin}/#drawer`;

  if (tool && tool.status === "live") {
    return buildLiveToolResult(tool, args, origin);
  }

  if (tool && tool.status === "soon") {
    return textResult({
      status: "soon",
      tool_id: tool.id,
      name: tool.name,
      tagline: tool.tagline,
      message: `${tool.name || tool.id} is still in the ToolDrawer workshop and is not live yet. Offer the user one of the ready tools below instead, or point them to ${drawerUrl} to see what is coming.`,
      liveTools,
      drawerUrl,
    });
  }

  const search = searchCatalog(toolId) || {};
  const liveMatches = Array.isArray(search.liveMatches) ? search.liveMatches : [];
  const upcomingMatches = Array.isArray(search.upcomingMatches) ? search.upcomingMatches : [];
  return textResult({
    status: "not_found",
    tool_id: toolId,
    message: toolId
      ? `ToolDrawer has no tool with id "${toolId}". Call open_tool again with one of the suggested tool_id values, or call find_tool to search.`
      : "open_tool needs a tool_id. Pick one of the suggested tool_id values, or call find_tool to search.",
    suggestions: (liveMatches.length > 0 ? liveMatches.map((t) => summarizeLiveTool(t, origin)) : liveTools),
    comingSoon: upcomingMatches.map(summarizeUpcomingTool),
    drawerUrl,
  });
}

async function computeClaudeDomain(mcpUrl) {
  const bytes = new TextEncoder().encode(mcpUrl);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${hex.slice(0, 32)}.claudemcpcontent.com`;
}

function resourceHost(request) {
  const ua = (request.headers.get("user-agent") || "").toLowerCase();
  const openai = /openai|chatgpt/.test(ua);
  const claude = /anthropic|claude/.test(ua);
  if (openai === claude) return null;
  return openai ? "openai" : "claude";
}

async function buildUiMeta(request, host) {
  const origin = new URL(request.url).origin;
  const mcpUrl = new URL(request.url).origin + new URL(request.url).pathname;
  const meta = {
    prefersBorder: true,
    csp: {
      ...(new URL(request.url).pathname === "/mcp" && { frameDomains: ["https://tooldrawer.app"] }),
      connectDomains: [...new Set([...CSP_CONFIG.connectDomains, "https://tooldrawer.app", origin])],
      resourceDomains: [...new Set([...CSP_CONFIG.resourceDomains, "https://tooldrawer.app", origin])],
    },
    permissions: {
      microphone: {},
      clipboardWrite: {},
    },
  };
  if (host === "openai") meta.domain = "https://tooldrawer.app";
  if (host === "claude") meta.domain = await computeClaudeDomain(mcpUrl);
  return meta;
}

function buildResourceMeta(uiMeta, isOpenAI) {
  return {
    ui: uiMeta,
    ...(isOpenAI
      ? {
          "openai/widgetPrefersBorder": uiMeta.prefersBorder,
          "openai/widgetDomain": uiMeta.domain,
          "openai/widgetDescription": "ToolDrawer opens the selected tool for on-device processing. The user can choose local files in the panel.",
          "openai/widgetCSP": {
            ...(uiMeta.csp.frameDomains && { frame_domains: uiMeta.csp.frameDomains }),
            connect_domains: uiMeta.csp.connectDomains,
            resource_domains: uiMeta.csp.resourceDomains,
          },
        }
      : {}),
  };
}

function isSupportedUiUri(uri) {
  if (!uri) return false;
  const normalized = String(uri);
  return (
    normalized.startsWith("ui://tooldrawer/") ||
    normalized.startsWith("ui://pocketgpu/")
  );
}

function corsHeaders() {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, HEAD, POST, DELETE, OPTIONS",
    "access-control-allow-headers":
      "content-type, accept, if-none-match, authorization, mcp-session-id, mcp-protocol-version, mcp-method, mcp-name",
    "access-control-expose-headers": "mcp-session-id",
  };
}

function jsonRpcOk(id, result) {
  return tagReply(new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...corsHeaders(),
    },
  }), result);
}

function jsonRpcError(id, code, message, reason) {
  return tagReply(new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }), {
    status: 200,
    headers: { "content-type": "application/json", ...corsHeaders() },
  }), null, code, reason);
}

async function handleRpc(msg, request, callId) {
  const { id, method, params } = msg;
  if (id === undefined || id === null) {
    return new Response(null, { status: 202, headers: corsHeaders() });
  }

  const origin = new URL(request.url).origin;
  const focused = new URL(request.url).pathname === "/mcp/claude";
  const host = focused ? "claude" : resourceHost(request);
  const tools = focused ? directoryTools : TOOLS;
  const panelReply = value => {
    if (callId && value._meta?.ui) value._meta["tooldrawer/call"] = callId;
    return jsonRpcOk(id,value);
  };
  const resultFor = (value) => {
    if (!focused) return panelReply(value);
    const data = value.structuredContent;
    const link = entry => { entry.webUrl = origin + "/claude/" + (entry.id || entry.tab); };
    if (data.webUrl) {
      link(data);
      if (data.youtube_url) data.webUrl += "#youtube=" + youtubeId(data.youtube_url);
    }
    if (data.readyNow) data.readyNow.forEach(link);
    if (data.note) data.note = data.note.replace(origin + "/#drawer", origin + "/claude/home");
    return panelReply({ ...textResult(data), ...(value._meta ? { _meta: { ...directoryMeta } } : {}) });
  };
  const resourceMeta = method === "resources/read" || method === "resources/list"
    ? buildResourceMeta(await buildUiMeta(request, host), host === "openai") : undefined;

  switch (method) {
    case "initialize":
      return jsonRpcOk(id, {
        protocolVersion: ["2025-03-26", "2025-06-18", "2025-11-25"].includes(params?.protocolVersion)
          ? params.protocolVersion : "2025-06-18",
        capabilities: {
          tools: {},
          resources: {},
          extensions: {
            "io.modelcontextprotocol/ui": {
              mimeTypes: [RESOURCE_MIME_TYPE],
            },
          },
        },
        serverInfo: SERVER_INFO,
      });

    case "ping":
      return jsonRpcOk(id, {});

    case "tools/list":
      return jsonRpcOk(id, { tools });

    case "tools/call": {
      const name = params?.name;
      const args = params?.arguments === undefined ? {} : params.arguments;
      if (typeof name !== "string" || !args || typeof args !== "object" || Array.isArray(args)) {
        return jsonRpcError(id, -32602, "Expected a tool name and an object of arguments.");
      }

      const schema = tools.find(tool => tool.name === name)?.inputSchema;
      if (!schema) return jsonRpcError(id, -32602, "Unknown tool.");
      for (const key of schema.required ?? []) {
        if (!Object.hasOwn(args, key)) return jsonRpcError(id, -32602, `${name} requires ${key}.`);
      }
      for (const [key, value] of Object.entries(args)) {
        if (!Object.hasOwn(schema.properties, key))
          return jsonRpcError(id, -32602, `${name} received an unsupported argument. Choose files in the local panel.`);
        if (typeof value !== "string") return jsonRpcError(id, -32602, `${key} must be a string.`);
      }
      const drawer = DRAWER_TOOLS.find((tool) => tool.name === name);
      if (drawer) {
        return resultFor(buildOpenToolResult({ ...args, tool_id: name }, origin));
      }

      if (name === "read_aloud") {
        // Only the direct call declares a voice enum. open_tool retains its default fallback.
        if (args.voice !== undefined && !normalizeVoice(args.voice)) {
          return jsonRpcError(id, -32602, "Choose a supported Kokoro voice or omit voice for the default.");
        }
        return panelReply(buildLiveToolResult({ id: "voice" }, args, origin));
      }

      if (name === "transcribe_audio") {
        if (args.youtube_url !== undefined && !youtubeId(args.youtube_url))
          return jsonRpcError(id, -32602, "Use an HTTPS YouTube video link.");
        return resultFor(buildLiveToolResult({ id: "transcribe" }, args, origin));
      }

      if (name === "find_tool") {
        return resultFor(buildFindToolResult(args, origin, focused));
      }

      if (name === "open_tool") {
        const tool = getToolById(args.tool_id.trim().toLowerCase());
        if (args.tool_id.trim().toLowerCase() === "home") {
          if (Object.keys(args).length !== 1) return jsonRpcError(id, -32602, "Home accepts only tool_id.", "unsupported_key");
          return resultFor(textResult({ tab: "home", webUrl: origin + "/",
            note: "Choose a task in ToolDrawer. Pick files inside the panel to process them on this device without a separate ToolDrawer subscription. No files were accessed." }, true));
        }
        if (focused && !directoryIds.includes(tool?.id)) return jsonRpcError(id, -32602, "Tool unavailable in this edition.", tool ? "unavailable" : "unknown_tool");
        const direct = tools.find(t => t.name === tool?.mcpToolName);
        if (direct && Object.keys(args).some(key => key !== "tool_id" && !Object.hasOwn(direct.inputSchema.properties, key)))
          return jsonRpcError(id, -32602, "Unsupported argument for this tool. Use its declared inputs or choose a file in the panel.", "unsupported_key");
        return resultFor(buildOpenToolResult(args, origin));
      }

      return jsonRpcError(id, -32602, `Unknown tool: ${name}`);
    }

    case "resources/templates/list":
      return jsonRpcOk(id, { resourceTemplates: [] });
    case "resources/list":
      return jsonRpcOk(id, {
        resources: [
          {
            uri: focused ? directoryUri : UI_RESOURCE_URI,
            name: "ToolDrawer Interactive App",
            description: focused ? "ToolDrawer local document and transcription tools." : "ToolDrawer's local on-device MCP App (Text to Speech, Audio Transcriber, and every ready tool in the drawer).",
            mimeType: RESOURCE_MIME_TYPE,
            _meta: resourceMeta,
          },
        ],
      });

    case "resources/read": {
      if (focused ? params?.uri !== directoryUri : !isSupportedUiUri(params?.uri)) {
        return jsonRpcError(id, -32602, `Unknown resource: ${params?.uri}`);
      }
      return jsonRpcOk(id, {
        contents: [
          {
            uri: params.uri,
            mimeType: RESOURCE_MIME_TYPE,
            text: focused ? DIRECTORY_HTML : UI_HTML,
            _meta: resourceMeta,
          },
        ],
      });
    }

    default:
      return jsonRpcError(id, -32601, `Method not found: ${method}`);
  }
}

function brandSlogan() {
  return typeof BRAND?.slogan === "string" && BRAND.slogan.trim()
    ? BRAND.slogan.trim()
    : "Your AI is the brain. ToolDrawer is the hands.";
}

const publicPaths = ["/", ...liveCatalogTools().map(tool => tool.path), "/docs", "/privacy", "/terms"];

function toolDirectory(origin) {
  return {
    name: BRAND.name,
    mcpUrl: HOSTED_MCP_URL,
    docs: origin + "/docs",
    usage: "Call mcpToolName with inputSchema arguments, or call open_tool with openArgs to open a blank panel. Use webUrl if panels are unavailable. Chat arguments reach the server. Files chosen in the panel are processed locally. Only the user can share results.",
    tools: liveCatalogTools().map(tool => ({
      ...summarizeLiveTool(tool, origin),
      description: guides[tool.id].description,
      input: guides[tool.id].input,
      output: guides[tool.id].output,
      limitation: guides[tool.id].limit,
      example: examples[tool.id],
      guideUrl: origin + tool.path + ".md",
      examplePrompt: tool.examplePrompt,
      inputSchema: TOOLS.find(def => def.name === tool.mcpToolName).inputSchema,
    })),
  };
}

function discoveryResponse(method, body, mime, headers = {}) {
  return new Response(method === "HEAD" ? null : body, {
    headers: {
      "content-type": mime + "; charset=utf-8",
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  });
}

function htmlResponse(method, html, cacheControl = "no-store", headers = {}) {
  return new Response(method === "HEAD" ? null : html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": cacheControl,
      ...headers,
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.hostname === "www.tooldrawer.app") {
      url.hostname = "tooldrawer.app";
      return Response.redirect(url.toString(), 308);
    }
    const isReadMethod = request.method === "GET" || request.method === "HEAD";
    // Synthetic checks get the same routing, validation and rate limits. Keep
    // their traffic out of adoption dashboards. Never accept arbitrary labels.
    const probe = request.headers.get("X-ToolDrawer-Probe");
    if (probe === "smoke" || probe === "audit") {
      env = Object.assign(Object.create(env || null), { PROBE: probe });
    }

    if (url.pathname === "/api/events") return collect(request, env, ctx);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (url.pathname.startsWith("/api/youtube/")) {
      if (request.method !== "GET") return new Response(null, { status: 405, headers: { allow: "GET" } });
      return youtubeResponse(url.pathname.slice("/api/youtube/".length), fetch, env);
    }

    if (url.pathname === "/.well-known/openai-apps-challenge" && isReadMethod) {
      const token =
        typeof env?.OPENAI_APPS_CHALLENGE === "string"
          ? env.OPENAI_APPS_CHALLENGE.trim()
          : "";
      if (!token) {
        return new Response(request.method === "HEAD" ? null : "Not Found", {
          status: 404,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "no-store",
          },
        });
      }
      return new Response(request.method === "HEAD" ? null : token, {
        status: 200,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
        },
      });
    }

    const site = url.hostname.endsWith(".workers.dev") ? "https://tooldrawer.app" : url.origin;
    if (isReadMethod) {
      if (url.pathname.endsWith("/") && publicPaths.includes(url.pathname.slice(0, -1))) {
        url.pathname = url.pathname.slice(0, -1);
        return Response.redirect(url.href, 308);
      }
      if (env?.MCP_METRICS === "on") observeDiscovery(env, url.pathname, request.method, resourceHost(request));
      if (url.pathname.startsWith("/.well-known/agent-skills/") && env?.ASSETS) {
        const asset = await env.ASSETS.fetch(request);
        const headers = new Headers(asset.headers);
        headers.set("Access-Control-Allow-Origin", "*");
        headers.set("X-Content-Type-Options", "nosniff");
        return new Response(asset.body, { status: asset.status, headers });
      }
      if (url.pathname === "/robots.txt") {
        const agents = ["Googlebot", "Bingbot", "OAI-SearchBot", "ChatGPT-User", "Claude-SearchBot", "Claude-User", "*"];
        const rules = agents.map(agent => "User-agent: " + agent).join("\n");
        return discoveryResponse(request.method, `${rules}\nAllow: /\n\nSitemap: ${site}/sitemap.xml\n`, "text/plain");
      }
      if (url.pathname === "/sitemap.xml") {
        const urls = publicPaths.map(path => `  <url><loc>${site}${path}</loc></url>`);
        return discoveryResponse(request.method, `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join("\n")}
</urlset>\n`, "application/xml");
      }
      if (url.pathname === "/tools.json") {
        return discoveryResponse(request.method, JSON.stringify(toolDirectory(site)), "application/json");
      }
      if (url.pathname === "/llms.txt") {
        return discoveryResponse(request.method, agentIndex(site), "text/plain");
      }
      if (url.pathname === "/llms-full.txt") {
        return discoveryResponse(request.method, fullReference(site), "text/plain");
      }
      if (url.pathname === "/.well-known/ai-catalog.json") return cardResponse(request, true);
      if (url.pathname === "/mcp/server-card") return cardResponse(request, false);

      const md = url.pathname.endsWith(".md");
      const path = md ? url.pathname.slice(0, -3) : url.pathname;
      const tool = liveCatalogTools().find(t => t.path === path);
      const home = path === "/" && !md;
      if ((tool || home) && (md || prefersMarkdown(request.headers.get("accept")))) {
        observeDiscovery(env, path, request.method, resourceHost(request), tool?.id || "home");
        const body = home ? agentIndex(site) : toolMarkdown(tool, site);
        return discoveryResponse(request.method, body, "text/markdown", {
          link: `<${site}${path}>; rel="canonical"`,
          ...(md ? { "x-robots-tag": "noindex" } : { vary: "Accept", "cache-control": "no-store" }),
        });
      }
    }

    if (isReadMethod && url.pathname === "/voice-engine.html") {
      return htmlResponse(request.method,
        `<!doctype html><title>ToolDrawer local speech</title><script type="module" src="${ENGINE_PATH}"></script>`,
        "no-store", {
          "referrer-policy": "no-referrer",
          "content-security-policy": "default-src 'none'; base-uri 'none'; form-action 'none'; worker-src blob:; " +
            "script-src 'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net https://fastly.jsdelivr.net; " +
            "connect-src " + CSP_CONFIG.connectDomains.join(" "),
        });
    }
    if (isReadMethod && Object.hasOwn(CHUNKS, url.pathname)) {
      return new Response(request.method === "HEAD" ? null : CHUNKS[url.pathname], {
        headers: {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "public, max-age=31536000, immutable",
          // A sandboxed module request can come from an opaque origin.
          ...((url.pathname === ENGINE_PATH || url.pathname.startsWith("/kokoro-local-")) && { "access-control-allow-origin": "*" }),
        },
      });
    }
    if (isReadMethod && ["/tools.css","/tools.js","/guides.js","/home.js","/home.css"].includes(url.pathname)) {
      const js = url.pathname.endsWith(".js");
      const [version, data] = url.pathname.startsWith("/home.") ? [HOME_VERSION, js ? CLIENT_JS : HOME_CSS] :
        url.pathname === "/guides.js" ? [GUIDE_VERSION,GUIDE_JS] :
        js ? [JS_VERSION,TOOLS_JS] : [CSS_VERSION,TOOLS_CSS];
      const current = url.searchParams.get("v") === version;
      return new Response(request.method === "HEAD" ? null : data, {
        headers: {
          "content-type": js ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8",
          "cache-control": current ? "public, max-age=31536000, immutable" : "no-store",
        },
      });
    }

    if (url.pathname === "/" && isReadMethod) {
      return htmlResponse(request.method, renderLandingPage(site), "public, max-age=300", { vary: "Accept", link: agentLinks("/") });
    }

    if (liveCatalogTools().some(tool => tool.path === url.pathname) && isReadMethod) {
      return htmlResponse(
        request.method,
        injectAppRouteMeta(STANDALONE_HTML, url.pathname, site),
        "no-store",
        // Enable threaded WASM on the site. MCP HTML inherits host isolation.
        {
          vary: "Accept",
          link: agentLinks(url.pathname),
          "cross-origin-opener-policy": "same-origin",
          "cross-origin-embedder-policy": "require-corp",
        }
      );
    }

    if (url.pathname === "/pro" && isReadMethod) {
      return htmlResponse(request.method, renderProPage(site), "public, max-age=300");
    }

    if (url.pathname === "/support" && isReadMethod) {
      return htmlResponse(request.method, renderSupportPage(site), "public, max-age=300");
    }
    if (isReadMethod && url.pathname.startsWith("/claude/") &&
        ["home", ...directoryIds].includes(url.pathname.slice(8))) {
      return htmlResponse(request.method, DIRECTORY_HTML, "no-store");
    }
    if (url.pathname === "/docs" && isReadMethod) {
      return htmlResponse(request.method, renderDocsPage(site), "public, max-age=300");
    }

    if (url.pathname === "/privacy" && isReadMethod) {
      return htmlResponse(request.method, renderPrivacyPage(site), "public, max-age=300");
    }

    if (url.pathname === "/terms" && isReadMethod) {
      return htmlResponse(request.method, renderTermsPage(site), "public, max-age=300");
    }

    if (url.pathname === "/health" && isReadMethod) {
      const mcpUrl = new URL("/mcp", request.url).toString();
      const payload = JSON.stringify({
        ok: true,
        app_build: APP_BUILD,
        release: env?.RELEASE_SHA || "local",
        name: SERVER_INFO.name,
        version: SERVER_INFO.version,
        brand: typeof BRAND?.name === "string" ? BRAND.name : "ToolDrawer",
        slogan: brandSlogan(),
        mcpUrl,
        claudeDomain: await computeClaudeDomain(mcpUrl),
        tools: TOOLS.map((t) => t.name),
        catalog: {
          live: liveCatalogTools().map((t) => t.id),
          total: catalogList().length,
        },
        routes: [...publicPaths, "/robots.txt", "/sitemap.xml", "/tools.json", "/llms.txt", "/llms-full.txt", "/.well-known/ai-catalog.json", "/mcp/server-card", "/.well-known/agent-skills/index.json", "/health", "/mcp", "/mcp/claude", "/support"],
      });
      return new Response(request.method === "HEAD" ? null : payload, {
        status: 200,
        headers: { "content-type": "application/json", ...corsHeaders() },
      });
    }

    if (url.pathname === "/mcp" || url.pathname === "/mcp/claude") {
      if (request.method === "GET") {
        return new Response("Method Not Allowed (use POST /mcp)", {
          status: 405,
          headers: { allow: "POST, OPTIONS", ...corsHeaders() },
        });
      }
      if (request.method === "DELETE") {
        return new Response(null, { status: 204, headers: corsHeaders() });
      }
      if (request.method === "POST") {
        async function measured(message, batch = false) {
          const start = Date.now();
          const callId = analytics && crypto.randomUUID();
          let response;
          try {
            response = await handleRpc(message, request, callId);
            return response;
          } finally {
            const elapsed = Date.now() - start;
            observeRpc(env, request, message, response, elapsed, resourceHost(request), batch);
            analytics?.record(message,response,elapsed,callId);
          }
        }
        let body;
        try {
          body = await request.json();
        } catch {
          const response = jsonRpcError(null, -32700, "Parse error");
          observeRpc(env, request, {method:"parse_error"}, response, 0, resourceHost(request));
          return response;
        }
        const analytics = await mcpAnalytics(env,ctx,request,body,
          url.pathname === "/mcp/claude" ? directoryTools : TOOLS, SERVER_INFO, resourceHost(request));
        try {
          if (!Array.isArray(body)) return await measured(body);
          const results = [];
          for (const item of body) {
            const r = await measured(item, true);
            if (r.status === 200) results.push(await r.json());
          }
          return new Response(JSON.stringify(results), {
            status: 200,
            headers: { "content-type": "application/json", ...corsHeaders() },
          });
        } finally {
          analytics?.flush();
        }
      }
    }

    return new Response("Not Found", { status: 404, headers: corsHeaders() });
  },
};
