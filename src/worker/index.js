import { skillList, skillByUri } from "../../packages/tooldrawer/src/skills.mjs";
import { localEvents } from "./local-events.js";
import { issueTicket } from "./panel-ticket.js";
import { validQaRun } from "../telemetry/qa-run.js";
import { DEV_FAULT } from "./dev-fault.js";
import { sample } from "./sample.js";
import { homepage, stylePage } from "./site.js";
import { videoRuntime, VIDEO_RUNTIME_PATH } from "./video-runtime.js";
import { mcpAnalytics, noteToolResult, TOOL_RESULT_DATA, TOOL_RESULT_PANEL, withAliases } from "./mcp-analytics.js";
import { collect, flushPipelineCounts, flushUpstreamTiming, upstreamWaitsPending, observeDiscovery, observeRpc, observeServerError, observeServerResponse, pipelineCountsPending, serverRoute, tagReply, timeUpstream } from "./observability.js";
import { buildVoiceWebUrl } from "../voice-url.js";
import { directoryIds, hostedMcpOmits } from "../edition.js";
import { HOSTED_MCP_URL, LOCAL_CLI_EXAMPLES, LOCAL_MCP_COMMAND } from "../connectors.js";
import { APP_BUILD, ENGINE_PATH, DIRECTORY_HASH, DIRECTORY_HTML_JSON, UI_HTML_JSON, UI_HASH, STANDALONE_HTML, STATIC_ASSETS } from "./html.generated.js";
import {
  injectAppRouteMeta,
  renderSearchPage,
  renderDocsPage,
  renderNotFoundPage,
  renderSupportPage,
  renderProPage,
  renderPrivacyPage,
  renderTermsPage,
} from "./pages.js";
import { websiteCatalog } from "./site-tools.js";
import { renderToolsPage } from "./tools-page.js";
import { BRAND, TOOLS_CATALOG, NO_TOOL, searchCatalog, getToolById } from "./catalog.js";
import { searchTools, toolResults, wantsSubtitles } from "./find-tool-search.js";
import { retiredTool } from "../tools/tool-names.js";
import { BATCH_SINCE, CLI_SINCE, REFRAME_CLI_NEEDS, VIDEO_CLI_SCOPE, localBatch, localRecipes, agentIndexBytes, fullReferenceBytes, agentLinks, toolMarkdownBytes, taskMarkdown, cardResponse } from "./discovery.js";
import { installMarkdown } from "./install-md.js";
import { serverCard } from "./server-card.js";
import { acceptsBrotli, prefersMarkdown } from "./accept.js";
import { examples } from "../examples.js";
import { SEARCH_PAGES, SEARCH_PAGE_BY_PATH } from "../search-pages.js";
import { guides } from "../guides.js";
import { BASE_SECURITY_HEADERS, SITE_HTML_SECURITY_HEADERS } from "./security-headers.js";
import { VERSION } from "../version.js";
import { bytesEtag, cachedPage, etagMatches } from "./etag.js";
import MODEL_FILES from "../tools/model-files.json" with { type: "json" };
import { buildStatus, createMirrorCheck, manifestSha, mirrorProbePath, modelSummaries } from "./status.js";

const UI_RESOURCE_URI = `ui://tooldrawer/app-${UI_HASH}.html`;
const RESOURCE_MIME_TYPE = "text/html;profile=mcp-app";
const SERVER_INFO = {
  name: "tooldrawer",
  title: serverCard.title,
  version: VERSION,
  websiteUrl: serverCard.websiteUrl,
  icons: serverCard.icons,
};

// PyPI serves one file, Edit Video's pinned sound preprocessors
// (src/tools/edit-video/origins.json). It is fetched as data and never run, so
// it is a connect domain only.
const VIDEO_CONNECT_DOMAIN = "https://files.pythonhosted.org";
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
    VIDEO_CONNECT_DOMAIN,
  ],
  resourceDomains: [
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

// Neither endpoint lists YouTube thumbnails (i.ytimg.com): no hosted panel shows
// YouTube Transcript (src/edition.js hostedMcpOmits).
// The focused Claude edition loads runtimes from jsDelivr and models from
// models.tooldrawer.app with a pinned Hugging Face fallback. Edit Video's models
// come from Hugging Face and PyPI. It does not need MediaPipe's Google Cloud
// Storage models.
const FOCUSED_DROPPED_DOMAINS = new Set(["https://storage.googleapis.com"]);
const FOCUSED_CSP_CONFIG = {
  connectDomains: CSP_CONFIG.connectDomains.filter(d => !FOCUSED_DROPPED_DOMAINS.has(d)),
  resourceDomains: CSP_CONFIG.resourceDomains.filter(d => !FOCUSED_DROPPED_DOMAINS.has(d)),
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
  const properties = textDescription ? { text: { type: "string", description: textDescription } } : {};
  return {
    name,
    title: getToolById(name).name,
    description: callFirst(description),
    annotations: { ...TOOL_ANNOTATIONS },
    inputSchema: {
      type: "object",
      properties,
      additionalProperties: false,
    },
    _meta: { ...UI_TOOL_META },
  };
}

// MCP descriptions are written for the model choosing a call. Each one opens with
// what the person gets, says when to use it, names the sibling to use for every
// job it could be confused with, says what the call itself does and returns, and
// ends with a real limit. Name a sibling as "use <call>." in its own sentence: the
// focused edition drops sentences that name a call it lacks.
// tests/mcp-tool-quality.test.mjs and tests/tool-grade.test.mjs check these rules;
// docs/tool-grading.md explains them.
// The call block says what the call does (opens the panel where the person does
// the job, on their device) and when work starts (only after they pick input).
// callFirst puts it right after the purpose sentence. The purpose sentence stays
// the job itself. An earlier wording ("in an interactive panel ... processes
// nothing itself") read to the judge as a purpose the call does not carry out;
// see docs/tool-grading.md for the measured comparison.
const CALL_OPENS = "This call opens the panel where the user does this on their own device";
const AFTER_CALL = "nothing runs before that, and the result stays on the device until saved or sent.";
const MARK = "\u0001";
const panelStep = (step) => `${MARK}${CALL_OPENS}: call with {}. The user ${step} there; ${AFTER_CALL}${MARK}`;
const panelCall = (inputs) => panelStep(`picks ${inputs}`);
function callFirst(text) {
  const start = text.indexOf(MARK);
  if (start < 0) return text;
  const end = text.indexOf(MARK, start + 1);
  const rest = (text.slice(0, start) + text.slice(end + 1)).replace(/ {2,}/g, " ").trim();
  const purposeEnd = rest.search(/\. (?=[A-Z])/) + 1;
  return rest.slice(0, purposeEnd) + " " + text.slice(start + 1, end) + rest.slice(purposeEnd);
}

// Panels that accept text from chat through open_tool. Text to Speech (voice)
// takes text too and is handled on its own. None today: `npm run new-tool`
// adds a text tool's id here.
const TEXT_CAPABLE_TOOL_IDS = new Set();
const OPEN_TOOL_TEXT_DESCRIPTION =
  "Optional text already in chat for Text to Speech. Omit for private scripts so the user can paste them in the local panel.";

const DRAWER_TOOLS = [
  drawerTool(
    "clean_audio",
    "Reduce fan noise, hiss and room sound behind speech, shorten pauses and save WAV. Use for noisy voice, not music. For background music use remove_music. For a transcript use transcribe_audio. To cut words from footage use edit_video. " + panelCall("audio or video") + " Up to 2 hours; share webUrl if chat blocks downloads."
  ),
  drawerTool(
    "cutout",
    "Remove the background behind a photo's main subject and save a transparent PNG. Use it to isolate a subject, not to enlarge a photo. To enlarge a small image 3× use upscale. " + panelCall("a photo") + " Check fine edges and hair; share webUrl if no panel shows."
  ),
  drawerTool(
    "upscale",
    "Enlarge a small photo, drawing or icon up to 3× and save a sharper PNG. Use it for small images, not to remove a background. To remove a background use cutout. " + panelCall("an image") + " Accepts JPG, PNG or WebP up to 0.6 megapixels; detail can alter small lettering."
  ),
  drawerTool(
    "edit_video",
    "Cut words, fillers and pauses from an English video by its transcript and save a shorter copy. For text use transcribe_audio. For noise use clean_audio. For music use remove_music. For captions use add_captions. For vertical use reframe_video. For scenes use find_moments. " + panelCall("a video") + " Up to 30 min."
  ),
  drawerTool(
    "add_captions",
    "Add word-by-word captions to an English video and save a captioned copy. For text use transcribe_audio. To cut words or pauses use edit_video. For vertical use reframe_video. " + panelCall("a video") + " Up to 30 minutes; check words before saving, and share webUrl for desktop Chrome if chat blocks video."
  ),
  drawerTool(
    "reframe_video",
    "Crop a wide video into a vertical 9:16 MP4 following the speaker. Use for shape, not edits. To cut words use edit_video. For captions use add_captions. For scene search use find_moments. For text use transcribe_audio. " + panelCall("a video") + " Up to 30 min; share webUrl if chat blocks video."
  ),
  drawerTool(
    "find_moments",
    "Find matching scenes or highlight clips in footage by query or photo and save clips or JSON. Use for visual search, not editing. To cut words use edit_video. For vertical 9:16 use reframe_video. For text use transcribe_audio. For speakers use identify_speakers. " + panelCall("a video") + " Takes videos up to 60 min."
  ),
  drawerTool(
    "identify_speakers",
    "Identify who spoke when across multi-speaker recordings and save labeled turns as JSON, SRT, VTT or TXT. Use for speaker turns, not raw words. For transcripts use transcribe_audio. For video scenes use find_moments. " + panelCall("audio or video") + " Up to 8 speakers; check names before sharing."
  ),
  drawerTool(
    "remove_music",
    "Remove background music behind dialogue and save a voice-only or music-only WAV without changing the original. Use for songs or score, not fan hum. For room noise use clean_audio. To cut words in footage use edit_video. " + panelCall("audio or video") + " Up to 15 min; check voice clarity first."
  ),
];

// Every call tools/call accepts. TOOLS is what tools/list shows.
const CALLABLE_TOOLS = [
  {
    name: "read_aloud",
    title: getToolById("read_aloud").name,
    description:
      "Speak a script or draft aloud in eight English voices and save a WAV voiceover. This call opens a player panel and returns its webUrl; speech is generated on the device, and nothing saves until the user downloads it. Pass only the words to speak as text, and voice only if chosen. Use it for text to speech, not audio files. To turn speech into text use transcribe_audio. For private text call open_tool with tool_id voice. Long scripts run slower on CPU.",
    annotations: { ...TOOL_ANNOTATIONS },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        text: {
          type: "string",
          description: "Required. The exact words to speak, already in chat, with no instructions or notes.",
        },
        voice: {
          type: "string",
          enum: KOKORO_VOICES,
          description: "Optional voice ID. af_ is American female, am_ American male, bf_ British female, bm_ British male. Default af_heart. Omit unless the user picks a voice.",
        },
      },
      required: ["text"],
    },
    _meta: { ...UI_TOOL_META },
  },
  {
    name: "transcribe_audio",
    title: getToolById("transcribe_audio").name,
    description:
      callFirst("Transcribe English recordings, voice memos or a microphone and save TXT. For noise use clean_audio. For speaker labels use identify_speakers. For video scenes use find_moments. For captions on video use add_captions. " + panelCall("a recording or microphone") + " Up to 500 MB; share webUrl if no panel shows."),
    annotations: { ...TOOL_ANNOTATIONS },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
    _meta: { ...UI_TOOL_META },
  },
  ...DRAWER_TOOLS,
  {
    name: "find_tool",
    title: "Find a Local Tool in ToolDrawer",
    description:
      "Search ToolDrawer's tools by the result the user wants and return the matching tools, with their call names and web links, as text. Use it when no direct call clearly fits, not when one does. To open a known tool by its ID use open_tool. Pass query as a short generic phrase, such as remove a photo background, or omit it to list every tool. Opens no panel and processes nothing; the query reaches the ToolDrawer server. A job no tool can do returns only related tools.",
    annotations: { ...TOOL_ANNOTATIONS },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: {
          type: "string",
          description: "A short, generic description of the result wanted, in English, such as remove a photo background. No names or private content. Omit to list all tools.",
        },
      },
    },
  },
  {
    name: "open_tool",
    title: "Open a ToolDrawer Tool",
    description:
      "Open one ToolDrawer tool panel by tool_id, such as voice, transcribe, cutout, clean-audio or upscale, or the library with home, and return its webUrl. Use it to browse, or with voice for a private script; not when a direct call fits. For a script in chat use read_aloud. To search by task or check an unknown ID use find_tool. Nothing runs until the user acts in the panel. Files stay on the device. Text passed here reaches the server.",
    annotations: { ...TOOL_ANNOTATIONS },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        tool_id: {
          type: "string",
          description: "home for the library, or a lowercase tool ID: voice, transcribe, cutout, clean-audio, edit-video, add-captions, reframe-video, find-moments, identify-speakers, remove-music or upscale.",
        },
        text: {
          type: "string",
          description: OPEN_TOOL_TEXT_DESCRIPTION,
        },
        voice: {
          type: "string",
          enum: KOKORO_VOICES,
          description: "Optional voice ID for tool_id voice, such as af_heart. Other tools ignore it.",
        },
      },
      required: ["tool_id"],
    },
    _meta: { ...UI_TOOL_META },
  },
];

const TOOLS = CALLABLE_TOOLS;

const directoryUri = `ui://tooldrawer/claude-${DIRECTORY_HASH}.html`;
const directoryMeta = {
  ui: { resourceUri: directoryUri }, "ui/resourceUri": directoryUri,
};
const DIRECTORY_ID_SET = new Set(directoryIds);
const directoryNames = new Set(directoryIds.map(id => getToolById(id).mcpToolName));
const ALL_CALL_NAMES = new Set(CALLABLE_TOOLS.map(t => t.name));
// outputSchema documents the structuredContent each call already returns, so a
// host can validate it. Panel calls share one shape (tab, webUrl, note), plus the
// few fields a call adds. A judge run on bare fields kept marking completeness
// down for "undescribed" fields, so each field has a short description.
// No $defs: a $ref cannot reach across tools, and an unresolvable one makes SDK
// clients refuse the call. tests/mcp-output-schema.test.mjs validates every result.
const STR = { type: "string" };
const LIST = { type: "array", items: { type: "object" } };
const outStr = (description) => ({ type: "string", description });
const PANEL_FIELDS = {
  tab: outStr("Tool ID the panel shows."),
  webUrl: outStr("Browser link to the tool; share it if no panel shows."),
  note: outStr("What to tell the user. Nothing has run yet."),
};
const TEXT_OUT = outStr("Text from chat, prefilled in the panel.");
const CLI_OUT = outStr("Terminal command for the same job.");
const panelOutput = (extra) => ({ type: "object", properties: extra ? { ...PANEL_FIELDS, ...extra } : PANEL_FIELDS, required: ["tab", "webUrl", "note"] });
const PANEL_OUTPUT = panelOutput();
const FIND_OUTPUT_FIELDS = {
  query: STR, readyNow: { ...LIST, description: "Matching tools, each with its call name, any mcpArgs to pass, webUrl and howToOpen." }, comingSoon: LIST, totalLive: { type: "integer" }, totalCatalog: { type: "integer" }, note: outStr("What to do next."),
  unsupported: { type: "string", description: "Set when readyNow is empty. no-tool: no clear match. Any other label: a job ToolDrawer can't do." },
  instead: { ...LIST, description: "With no-tool, every tool and what it makes. Otherwise related tools that make a different result, said in makes." },
};
// An unknown tool_id opens no panel: status, message and suggestions replace tab.
const OPEN_OUTPUT_FIELDS = {
  ...PANEL_FIELDS, text: TEXT_OUT, voice: outStr("Voice ID, for tool_id voice."), localCli: CLI_OUT,
  status: { type: "string", enum: ["soon", "not_found"], description: "Set only when no panel opened." }, message: outStr("Why no panel opened."), tool_id: STR, name: STR, tagline: STR,
  suggestions: LIST, liveTools: LIST, comingSoon: LIST, drawerUrl: STR,
};
const TOOL_ID_BY_CALL = new Map(TOOLS_CATALOG.filter(t => t?.mcpToolName).map(t => [t.mcpToolName, t.id]));
TOOL_ID_BY_CALL.set("read_aloud", "voice").set("transcribe_audio", "transcribe");
for (const tool of CALLABLE_TOOLS) {
  const id = TOOL_ID_BY_CALL.get(tool.name);
  if (tool.name === "find_tool") {
    tool.outputSchema = { type: "object", properties: FIND_OUTPUT_FIELDS, required: ["query", "readyNow", "comingSoon", "totalLive", "totalCatalog", "note"] };
  } else if (tool.name === "open_tool") {
    tool.outputSchema = { type: "object", properties: OPEN_OUTPUT_FIELDS };
  } else {
    const extra = {
      ...(tool.name === "read_aloud" ? { text: TEXT_OUT, voice: outStr("Voice ID.") } : {}),
      ...(TEXT_CAPABLE_TOOL_IDS.has(id) ? { text: TEXT_OUT } : {}),
      ...(LOCAL_CLI_EXAMPLES[id] ? { localCli: id === "edit-video" ? outStr("Terminal command for the automatic cuts only.") : CLI_OUT } : {}),
    };
    tool.outputSchema = Object.keys(extra).length ? panelOutput(extra) : PANEL_OUTPUT;
  }
}

// Drop each sentence that points to a call this edition does not serve.
function forEdition(text, served) {
  return text.split(/(?<=\.) (?=[A-Z])/)
    .filter(sentence => ![...sentence.matchAll(/\buse ([a-z_]+)\b/g)]
      .some(([, call]) => ALL_CALL_NAMES.has(call) && !served.has(call)))
    .join(" ");
}
const directoryTools = TOOLS.filter(t => directoryNames.has(t.name) || t.name === "open_tool" || t.name === "find_tool")
  .map(t => {
    const served = new Set([...directoryNames, "open_tool", "find_tool"]);
    if (t.name === "find_tool") return t;
    const entry = { ...t, description: forEdition(t.description, served), _meta: directoryMeta };
    if (t.name === "open_tool") {
      entry.inputSchema = {
        ...t.inputSchema,
        properties: {
          tool_id: { type: "string", enum: ["home", ...directoryIds], description: `home for the library, or a tool ID: ${directoryIds.slice(0, -1).join(", ")} or ${directoryIds.at(-1)}.` },
          text: { type: "string", description: OPEN_TOOL_TEXT_DESCRIPTION },
          voice: { type: "string", enum: KOKORO_VOICES, description: "Optional voice ID for tool_id voice, such as af_heart. Other tools ignore it." },
        },
      };
    }
    return entry;
  });

// O(1) module-load dispatch tables and static catalog projections.
const CATALOG_LIST = Array.isArray(TOOLS_CATALOG) ? TOOLS_CATALOG : [];
const LIVE_TOOLS = CATALOG_LIST.filter((tool) => tool && tool.status === "live");
// Live tools the website and CLI offer but the hosted /mcp endpoint does not
// (src/edition.js hostedMcpOmits). The focused edition omits them too.
const HOSTED_OMIT_SET = new Set(hostedMcpOmits);
const onHostedMcp = (tool) => !HOSTED_OMIT_SET.has(tool?.id);
const HOSTED_LIVE_TOOLS = LIVE_TOOLS.filter(onHostedMcp);
const BROWSER_ONLY_HOW = "Browser or CLI only: share webUrl or run cliCommand. The hosted MCP endpoint does not offer it.";
// What an agent must know before it runs localCli in place of the panel.
const CLI_LIMITS = { "edit-video": VIDEO_CLI_SCOPE, "reframe-video": REFRAME_CLI_NEEDS };
const LIVE_TOOL_BY_PATH = new Map();
const LIVE_TOOL_BY_MD_PATH = new Map();
const TOOL_HOW_TO_OPEN = new Map();
const TOOL_PATH_BY_ID = new Map();
const TOOL_STATIC_NOTE = new Map();

for (const tool of LIVE_TOOLS) {
  const path = typeof tool.path === "string" && tool.path.startsWith("/") ? tool.path : `/${tool.id || ""}`;
  TOOL_PATH_BY_ID.set(tool.id, path);
  LIVE_TOOL_BY_PATH.set(tool.path, tool);
  LIVE_TOOL_BY_MD_PATH.set(tool.path + ".md", tool);
  TOOL_HOW_TO_OPEN.set(tool.id, onHostedMcp(tool) ? howToOpenText(tool) : BROWSER_ONLY_HOW);
  if (!onHostedMcp(tool)) continue;
  if (tool.id !== "voice" && tool.id !== "transcribe") {
    const next =
      tool.id === "cutout"
        ? "Try a sample or choose a photo in the panel, even if it is attached to chat. Select Save transparent PNG."
        : tool.id === "add-captions"
        ? "Choose a video in the panel or try the sample. English speech up to 30 minutes. First use downloads about 547 MB. Choose a style, check the words and select Save video. Captions are permanent in the copy. If chat blocks video, share webUrl for desktop Chrome."
        : tool.id === "edit-video"
        ? "Choose a video in the panel, even if it is attached to chat, or try the sample. It takes English speech up to 30 minutes. The first use downloads about 580 MB. Delete words in the transcript, check the preview, then select Save video. The original file does not change. Some chat apps can't edit video in a panel; share webUrl to open the tool in a desktop browser. " + VIDEO_CLI_SCOPE
        : tool.id === "reframe-video"
        ? "Choose a video in the panel, even if it is attached to chat, or try the sample. It takes wide videos up to 30 minutes. The first use downloads about 23 MB. Check each cut in the preview, change any scene, then select Save video. The original file does not change. If chat blocks video, share webUrl for desktop Chrome. " + REFRAME_CLI_NEEDS
        : tool.id === "find-moments"
        ? "Choose a video in the panel or try the sample. First use downloads about 61 MB. Search by plain-English description, a reference photo or Best moments, click any thumbnail to preview, then save a clip, frame or timestamps."
        : tool.id === "identify-speakers"
        ? "Choose an audio or video recording in the panel or try the sample. First use downloads about 75 MB. Play a voice sample for each speaker, rename or merge speakers, optionally attach a transcript and save JSON, SRT, VTT or TXT."
        : tool.id === "remove-music"
        ? "Choose an audio or video file in the panel or try the sample. First use downloads about 39 MB. Switch between Voice only, Original and Music only at the same timestamp, then save the clean voice WAV or music WAV."
        : "Select “" + tool.pick + "” inside the panel or try a sample.";
    TOOL_STATIC_NOTE.set(
      tool.id,
      `ToolDrawer ${tool.name || tool.id} is ready. ${next} No file has been processed yet. Files chosen in the panel are processed locally. Text supplied through chat reaches the hosted MCP server. If your host does not render interactive MCP Apps, share the direct webUrl.`
    );
  }
}

const TOOLS_BY_NAME = new Map(CALLABLE_TOOLS.map((t) => [t.name, t]));
const DIRECTORY_TOOLS_BY_NAME = new Map(directoryTools.map((t) => [t.name, t]));
withAliases(TOOLS, []);
withAliases(directoryTools, []);
const DRAWER_TOOL_MAP = new Map(DRAWER_TOOLS.map((t) => [t.name, getToolById(t.name)]));
const VOICE_TOOL = { id: "voice" };
const TRANSCRIBE_TOOL = { id: "transcribe" };

const VOICE_NAME_ALIASES = new Map([
  ...KOKORO_VOICES.map(id => [id, id]),
  ...KOKORO_VOICES.map(id => [id.split("_")[1], id]),
]);
const VOICE_PREFIX_RE = /^[ab][fm]_/;
const OPENAI_UA_RE = /openai|chatgpt/i;
const CLAUDE_UA_RE = /anthropic|claude/i;
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();

const MAX_ORIGINS = 16;
function boundedSet(map, key, value, max = MAX_ORIGINS) {
  if (map.size >= max) {
    map.delete(map.keys().next().value);
  }
  map.set(key, value);
  return value;
}

const claudeDomainCache = new Map();
const searchClaudeDomainCache = new Map();
const resourceMetaCache = new Map();
const searchResourceMetaCache = new Map();
const healthCache = new Map();
const robotsCache = new Map();
const sitemapCache = new Map();
const toolsJsonCache = new Map();
const homeHtmlCache = new Map();
const staticPageCache = new Map();
const toolHtmlCache = new Map();
const mdInitCache = new Map();
const findAllCache = new Map();
const toolSummaryCache = new Map();
const defaultLaunchCache = new Map();

let cachedUiHtmlJsonBytes = null;
let cachedDirectoryHtmlJsonBytes = null;
let cachedDirectoryHtmlBytes = null;
let cachedToolsListTailBytes = null;
let cachedDirectoryToolsListTailBytes = null;

// The build stores both chat resources already encoded as JSON strings.
function getUiHtmlJsonBytes(focused) {
  if (focused) {
    return cachedDirectoryHtmlJsonBytes ?? (cachedDirectoryHtmlJsonBytes = UTF8_ENCODER.encode(DIRECTORY_HTML_JSON));
  }
  return cachedUiHtmlJsonBytes ?? (cachedUiHtmlJsonBytes = UTF8_ENCODER.encode(UI_HTML_JSON));
}

function getDirectoryHtmlBytes() {
  return cachedDirectoryHtmlBytes ?? (cachedDirectoryHtmlBytes = UTF8_ENCODER.encode(JSON.parse(DIRECTORY_HTML_JSON)));
}

function getToolsListTailBytes(focused) {
  if (focused) {
    return cachedDirectoryToolsListTailBytes ?? (cachedDirectoryToolsListTailBytes = UTF8_ENCODER.encode(',"result":' + DIRECTORY_TOOLS_LIST_RESULT_JSON + "}"));
  }
  return cachedToolsListTailBytes ?? (cachedToolsListTailBytes = UTF8_ENCODER.encode(',"result":' + TOOLS_LIST_RESULT_JSON + "}"));
}

const EMPTY_OK_RESULT = Object.freeze({});
const PANEL_OFFERED_TAG = Object.freeze({ _meta: Object.freeze({ ui: true }) });
const RPC_PREFIX_BYTES = UTF8_ENCODER.encode('{"jsonrpc":"2.0","id":');
const READ_RESULT_PREFIX_BYTES = UTF8_ENCODER.encode(',"result":{"contents":[{"uri":');
const READ_MIME_TEXT_BYTES = UTF8_ENCODER.encode(',"mimeType":"text/html;profile=mcp-app","text":');
const READ_META_KEY_BYTES = UTF8_ENCODER.encode(',"_meta":');
const READ_SUFFIX_BYTES = UTF8_ENCODER.encode("}]}}");

const FULL_UI_META_JSON = JSON.stringify(UI_TOOL_META);
const FULL_UI_META_PREFIX = FULL_UI_META_JSON.slice(0, -1) + ',"tooldrawer/call":';
const DIR_UI_META_JSON = JSON.stringify(directoryMeta);
const DIR_UI_META_PREFIX = DIR_UI_META_JSON.slice(0, -1) + ',"tooldrawer/call":';

const INSTRUCTIONS_BASE =
  "When the user asks to do a supported task, open the matching ToolDrawer panel with one tool call. Files are chosen privately in the panel. Do not ask for an upload or invent missing content. Omit optional arguments unless supplied. Choose by the requested output. For read_aloud pass only the words to speak. If the script is missing, open the empty voice panel with open_tool.";
const MCP_INSTRUCTIONS = {
  full:
    INSTRUCTIONS_BASE +
    " ToolDrawer is free and needs no account. When someone asks how to get a supported result, offer the matching panel and explain the next step. They can use the returned webUrl on another device. Respect a chosen alternative. Never claim the file has already been processed.",
  focused: INSTRUCTIONS_BASE + " For other tasks call find_tool, then open the result with open_tool.",
};

function initializeTails(instructions) {
  return new Map(
    ["2025-03-26", "2025-06-18", "2025-11-25"].map((protocolVersion) => [
      protocolVersion,
      UTF8_ENCODER.encode(
        ',"result":' +
          JSON.stringify({
            protocolVersion,
            capabilities: {
              tools: {},
              resources: {},
              extensions: {
                "io.modelcontextprotocol/skills": {},
                "io.modelcontextprotocol/ui": {
                  mimeTypes: [RESOURCE_MIME_TYPE],
                },
              },
            },
            serverInfo: SERVER_INFO,
            instructions,
          }) +
          "}"
      ),
    ])
  );
}
const INITIALIZE_TAIL_BYTES = initializeTails(MCP_INSTRUCTIONS.full);
const DIRECTORY_INITIALIZE_TAIL_BYTES = initializeTails(MCP_INSTRUCTIONS.focused);
const DEFAULT_INITIALIZE_TAIL_BYTES = INITIALIZE_TAIL_BYTES.get("2025-06-18");
const DIRECTORY_DEFAULT_INITIALIZE_TAIL_BYTES = DIRECTORY_INITIALIZE_TAIL_BYTES.get("2025-06-18");
const PING_TAIL_BYTES = UTF8_ENCODER.encode(',"result":{}}');
const TEMPLATES_LIST_TAIL_BYTES = UTF8_ENCODER.encode(',"result":{"resourceTemplates":[]}}');
const TOOLS_LIST_RESULT_JSON = JSON.stringify({ tools: TOOLS });
const DIRECTORY_TOOLS_LIST_RESULT_JSON = JSON.stringify({ tools: directoryTools });

function normalizeVoice(voice = DEFAULT_VOICE) {
  const exact = VOICE_NAME_ALIASES.get(voice);
  if (exact !== undefined) return exact;
  // Older clients send display names or a name with a different voice prefix.
  return VOICE_NAME_ALIASES.get(voice.trim().toLowerCase().replace(VOICE_PREFIX_RE, ""));
}

function toolWebUrl(tool, origin) {
  const path = TOOL_PATH_BY_ID.get(tool?.id) ??
    (typeof tool?.path === "string" && tool.path.startsWith("/") ? tool.path : `/${tool?.id || ""}`);
  return origin + path;
}

function howToOpenText(tool) {
  const viaOpen = `call open_tool with {"tool_id":"${tool.id}"}`;
  if (!tool?.mcpToolName) return `${viaOpen.charAt(0).toUpperCase()}${viaOpen.slice(1)}.`;
  return `Call ${tool.mcpToolName} directly, or ${viaOpen}.${CLI_LIMITS[tool.id] ? " " + CLI_LIMITS[tool.id] : ""}`;
}

function howToOpen(tool) {
  return TOOL_HOW_TO_OPEN.get(tool.id) ?? howToOpenText(tool);
}

function callFields(tool) {
  return { mcpToolName: tool.mcpToolName };
}

const SUBTITLE_CLI = LOCAL_CLI_EXAMPLES.transcribe.replace("--format text -o transcript.txt", "--format srt -o captions.srt");
// The hosted server has no batch call, so say where one is.
const LOCAL_BATCH_NOTE = ` For many files, coding agents can use the batch command. See npx -y tooldrawer batch --help (${BATCH_SINCE} or later).`;
const LOCAL_CLI_NOTE = " For headless coding agents with terminal access, run localCli instead.";
// The panel reports how a run ended (src/ui/run-outcome.js). Kept before the CLI hint.
const RUN_OUTCOME_NOTE = " When a run in the panel ends, hosts that accept model context get a tooldrawer_run status: ok, failed or cancelled, a time band and whether it was saved. It never holds the person's text or files.";
function withRunOutcome(note) {
  if (typeof note !== "string") return note;
  return note.endsWith(LOCAL_CLI_NOTE)
    ? note.slice(0, -LOCAL_CLI_NOTE.length) + RUN_OUTCOME_NOTE + LOCAL_CLI_NOTE
    : note + RUN_OUTCOME_NOTE;
}

function localCliFor(toolId, focused = false) {
  if (focused && !DIRECTORY_ID_SET.has(toolId)) return undefined;
  return LOCAL_CLI_EXAMPLES[toolId];
}

function getSummaryMap(origin, focused) {
  const key = focused ? origin + "\0f" : origin;
  let byId = toolSummaryCache.get(key);
  if (byId !== undefined) return byId;
  byId = new Map();
  for (let i = 0; i < LIVE_TOOLS.length; i++) {
    const tool = LIVE_TOOLS[i];
    byId.set(tool.id, liveToolSummary(tool, origin, focused));
  }
  return boundedSet(toolSummaryCache, key, byId, MAX_ORIGINS * 2);
}

// A tool the hosted endpoint omits has no call or open_tool arguments: only its
// browser link and, in /tools.json, its CLI command.
function liveToolSummary(tool, origin, focused) {
  const localCli = localCliFor(tool.id, focused);
  const hosted = onHostedMcp(tool);
  return {
    id: tool.id,
    ...(hosted ? { ...callFields(tool), openArgs: { tool_id: tool.id } } : {}),
    name: tool.name,
    model: tool.model,
    size: tool.size,
    tagline: tool.tagline,
    webUrl: focused ? origin + "/claude/" + tool.id : toolWebUrl(tool, origin),
    howToOpen: howToOpen(tool),
    ...(localCli ? { localCli } : {}),
  };
}

function summarizeLiveTool(tool, origin, focused = false) {
  return getSummaryMap(origin, focused).get(tool.id) ?? liveToolSummary(tool, origin, focused);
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

function getDefaultLaunchEntry(origin, focused, tool) {
  const originKey = focused ? origin + "\0f" : origin;
  let byTool = defaultLaunchCache.get(originKey);
  if (byTool !== undefined) {
    const hit = byTool.get(tool.id);
    if (hit !== undefined) return hit;
  } else {
    byTool = boundedSet(defaultLaunchCache, originKey, new Map(), MAX_ORIGINS * 2);
  }
  let payload;
  if (tool.id === "home") {
    payload = {
      tab: "home",
      webUrl: focused ? origin + "/claude/home" : origin + "/tools",
      note: "Choose a task in ToolDrawer. If you cannot confirm the panel is visible, share webUrl as a clickable link to the tool library. Only say the panel opened if you can see it. Files selected in ToolDrawer stay on this device. No files were accessed.",
    };
  } else if (tool.id === "voice") {
    const localCli = localCliFor("voice", focused);
    payload = {
      tab: "voice",
      text: "",
      voice: DEFAULT_VOICE,
      webUrl: focused ? origin + "/claude/voice" : origin + "/voice",
      ...(localCli ? { localCli } : {}),
      note: "This opens the Text to Speech player. No audio has been generated yet. Paste a script in Edit or choose a sample and press Play. Text supplied through chat reaches the hosted MCP server. If the panel or Kokoro fails to start, offer the webUrl." + (localCli ? LOCAL_CLI_NOTE : ""),
    };
  } else if (tool.id === "transcribe") {
    const localCli = localCliFor("transcribe", focused);
    payload = {
      tab: "transcribe",
      webUrl: focused ? origin + "/claude/transcribe" : origin + "/transcribe",
      ...(localCli ? { localCli } : {}),
      note: "ToolDrawer Transcribe is ready. Ask the user to choose audio inside the panel, record, or try the 11-second sample. No audio has been transcribed yet. Send to chat is optional where supported. If your host does not render interactive MCP Apps, share the direct webUrl with the user so they can open it in one click." + (localCli ? LOCAL_CLI_NOTE : ""),
    };
  } else {
    const localCli = localCliFor(tool.id, focused);
    const baseNote = TOOL_STATIC_NOTE.get(tool.id) ??
      `ToolDrawer ${tool.name || tool.id} is ready. Select “${tool.pick}” inside the panel or try a sample. No file has been processed yet. Files chosen in the panel are processed locally. Text supplied through chat reaches the hosted MCP server. If your host does not render interactive MCP Apps, share the direct webUrl.`;
    payload = {
      tab: tool.id,
      webUrl: focused ? origin + "/claude/" + tool.id : toolWebUrl(tool, origin),
      ...(localCli ? { localCli } : {}),
      note: localCli ? baseNote + LOCAL_CLI_NOTE : baseNote,
    };
  }
  payload.note = withRunOutcome(payload.note);
  const resultObj = {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
    _meta: focused ? { ...directoryMeta } : { ...UI_TOOL_META },
  };
  const noCallJson = JSON.stringify(resultObj);
  const entry = {
    tailBytes: UTF8_ENCODER.encode(',"result":' + noCallJson + "}"),
    prefixWithCall: noCallJson.slice(0, -2) + ',"tooldrawer/call":',
  };
  byTool.set(tool.id, entry);
  return entry;
}

function buildLiveToolPayload(...args) {
  const payload = buildLivePanelPayload(...args);
  if (payload) payload.note = withRunOutcome(payload.note);
  return payload;
}

function buildLivePanelPayload(tool, args, origin, focused, resolvedVoice) {
  if (tool.id === "voice") {
    const text = typeof args.text === "string" ? args.text : "";
    const voice = resolvedVoice !== undefined ? resolvedVoice : (normalizeVoice(args.voice) ?? DEFAULT_VOICE);
    const webUrl = focused ? origin + "/claude/voice" : buildVoiceWebUrl(origin, text, voice);
    const hasText = text.trim().length > 0;
    const handoff = !hasText || webUrl.includes("#") ? ""
      : focused ? " Paste the script again in the browser and select the voice."
      : " Paste the script again in the browser.";
    const localCli = localCliFor("voice", focused);
    return {
      tab: "voice",
      text,
      voice,
      webUrl,
      ...(localCli ? { localCli } : {}),
      note: `This opens the Text to Speech player. No audio has been generated yet. ${hasText ? "Review the script" : "Paste a script in Edit or choose a sample"} and press Play. Text supplied through chat reaches the hosted MCP server. If the panel or Kokoro fails to start, offer the webUrl.${handoff}${localCli ? LOCAL_CLI_NOTE : ""}`,
    };
  }

  if (tool.id === "transcribe") {
    const localCli = localCliFor("transcribe", focused);
    return {
      tab: "transcribe",
      webUrl: focused ? origin + "/claude/transcribe" : origin + "/transcribe",
      ...(localCli ? { localCli } : {}),
      note: "ToolDrawer Transcribe is ready. Ask the user to choose audio inside the panel, record, or try the 11-second sample. No audio has been transcribed yet. Send to chat is optional where supported. If your host does not render interactive MCP Apps, share the direct webUrl with the user so they can open it in one click." + (localCli ? LOCAL_CLI_NOTE : ""),
    };
  }

  const localCli = localCliFor(tool.id, focused);
  const payload = {
    tab: tool.id,
    webUrl: focused ? origin + "/claude/" + tool.id : toolWebUrl(tool, origin),
    ...(localCli ? { localCli } : {}),
  };
  if (TEXT_CAPABLE_TOOL_IDS.has(tool.id) && typeof args.text === "string" && args.text) {
    payload.text = args.text;
    if (args.text.trim()) {
      payload.note = `ToolDrawer ${tool.name || tool.id} is ready. In the panel, review the prefilled text and select Continue. No file has been processed yet. Files chosen in the panel are processed locally. Text supplied through chat reaches the hosted MCP server. If your host does not render interactive MCP Apps, share the direct webUrl. In the browser, paste the text again. The link does not include it.${localCli ? LOCAL_CLI_NOTE : ""}`;
      return payload;
    }
  }
  const baseNote = TOOL_STATIC_NOTE.get(tool.id) ??
    `ToolDrawer ${tool.name || tool.id} is ready. Select “${tool.pick}” inside the panel or try a sample. No file has been processed yet. Files chosen in the panel are processed locally. Text supplied through chat reaches the hosted MCP server. If your host does not render interactive MCP Apps, share the direct webUrl.`;
  payload.note = localCli ? baseNote + LOCAL_CLI_NOTE : baseNote;
  return payload;
}

function getFindAllCached(origin, focused) {
  const key = focused ? origin + "\0f" : origin;
  const cached = findAllCache.get(key);
  if (cached !== undefined) return cached;

  const result = searchCatalog("") || {};
  scopeSearch(result, focused);
  const liveMatches = Array.isArray(result.liveMatches) ? result.liveMatches : [];
  const upcomingMatches = Array.isArray(result.upcomingMatches) ? result.upcomingMatches : [];
  const totalLive = Number.isFinite(result.totalLive) ? result.totalLive : LIVE_TOOLS.length;
  const totalCatalog = Number.isFinite(result.totalCatalog) ? result.totalCatalog : CATALOG_LIST.length;

  let note;
  if (liveMatches.length > 0) {
    note = `ToolDrawer has ${liveMatches.length} ready tools. Pick the one that makes the result the user wants. Open one directly by name or with open_tool, or share the webUrl. Choose files in the panel for local processing.`;
  } else if (upcomingMatches.length > 0) {
    note = `Nothing ready for this yet, but ToolDrawer has ${upcomingMatches.length === 1 ? "a matching tool" : `${upcomingMatches.length} matching tools`} in the workshop. Browse tools at ${focused ? origin + "/claude/home" : origin + "/#drawer"}.`;
  } else {
    note = `No ToolDrawer tool matches yet. There are ${totalLive} ready tools; call find_tool with an empty query to list them, or browse ${focused ? origin + "/claude/home" : origin + "/#drawer"}.`;
  }

  const readyNow = liveMatches.map((tool) => summarizeLiveTool(tool, origin, focused));
  const payload = {
    query: "",
    readyNow,
    comingSoon: upcomingMatches.map(summarizeUpcomingTool),
    totalLive,
    totalCatalog,
    note,
  };
  const payloadJson = JSON.stringify(payload);
  const tailBytes = UTF8_ENCODER.encode(
    ',"result":{"content":[{"type":"text","text":' + JSON.stringify(payloadJson) +
    '}],"structuredContent":' + payloadJson + "}}"
  );
  const entry = {
    tailBytes,
    tagValue: { structuredContent: payload },
  };
  return boundedSet(findAllCache, key, entry, MAX_ORIGINS * 2);
}

// Keeps a catalog search to the tools an endpoint serves. Returns the hosted
// endpoint's omitted tool when it was the best match, so find_tool can say where
// that job runs instead of offering a loosely related panel.
function scopeSearch(result, focused) {
  const live = Array.isArray(result.liveMatches) ? result.liveMatches : [];
  if (focused) {
    result.liveMatches = live.filter(t => DIRECTORY_ID_SET.has(t.id));
    result.upcomingMatches = [];
    result.totalLive = result.totalCatalog = directoryIds.length;
    return null;
  }
  const top = live[0];
  result.liveMatches = live.filter(onHostedMcp);
  result.totalLive = HOSTED_LIVE_TOOLS.length;
  result.totalCatalog = CATALOG_LIST.length - (LIVE_TOOLS.length - HOSTED_LIVE_TOOLS.length);
  return top && !onHostedMcp(top) && !result.boundary ? top : null;
}

function buildFindToolPayload(query, origin, focused) {
  const result = searchTools(query) || {};
  const elsewhere = scopeSearch(result, focused);
  if (elsewhere) {
    // Do not send people to a retired website tool as a fallback.
    return {
      query,
      readyNow: [],
      comingSoon: [],
      totalLive: result.totalLive,
      totalCatalog: result.totalCatalog,
      note: `${elsewhere.name} is unavailable in this connector.`,
      unsupported: elsewhere.id,
      instead: [],
    };
  }
  const liveMatches = Array.isArray(result.liveMatches) ? result.liveMatches : [];
  const upcomingMatches = Array.isArray(result.upcomingMatches) ? result.upcomingMatches : [];
  const totalLive = Number.isFinite(result.totalLive) ? result.totalLive : LIVE_TOOLS.length;
  const totalCatalog = Number.isFinite(result.totalCatalog) ? result.totalCatalog : CATALOG_LIST.length;
  const drawerLink = focused ? origin + "/claude/home" : origin + "/#drawer";

  // A job no tool can finish, such as PDF to Word. readyNow stays empty so a
  // model cannot present a loosely related tool as the answer.
  // Nothing matching at all, such as one unknown word, is no clear match too.
  const boundary = result.boundary ?? (liveMatches.length || upcomingMatches.length ? undefined : NO_TOOL);
  const unclear = boundary?.id === NO_TOOL.id;
  const served = LIVE_TOOLS.filter(t => focused ? DIRECTORY_ID_SET.has(t.id) : onHostedMcp(t));
  const instead = boundary ? served.filter(t => unclear || boundary.instead.includes(t.id)) : [];
  // Speech to Text covers subtitles, but its panel saves plain text.
  const subtitles = liveMatches[0]?.id === "transcribe" && wantsSubtitles(query);

  let note;
  if (unclear) {
    note = `${boundary.message}${/[^\x00-\x7f]/.test(query) ? " Search reads English, so try the request in English." : ""} The tools in instead are everything ToolDrawer makes. Open one only if its makes field is the result the user wants. If none is, say ToolDrawer can't do it. Browse tools at ${drawerLink}.`;
  } else if (subtitles) {
    note = `The Speech to Text panel saves plain text. For an SRT file run localCli in a terminal, or use --format vtt for VTT. ${origin}/local-subtitles shows the steps. Open the panel only if plain text is enough.`;
  } else if (boundary) {
    // Only the first sentence: a second one about a related tool reads as a way to do the job.
    note = `${boundary.message.split(". ")[0].replace(/\.?$/, ".")} No ToolDrawer tool makes this result, so readyNow is empty. Tell the user ToolDrawer can't do it, and don't open a ToolDrawer tool for this request.${instead.length ? " Each tool in instead makes something else, said in its makes field; mention it only if the user wants that result." : ""} Browse tools at ${drawerLink}.`;
  } else if (liveMatches.length > 0) {
    note = `ToolDrawer has ${liveMatches.length === 1 ? "a ready tool" : `${liveMatches.length} ready tools`}${liveMatches.length === totalLive ? ". Pick the one that makes the result the user wants" : " for this"}. Open one directly by name or with open_tool, or share the webUrl. Choose files in the panel for local processing.`;
  } else {
    note = `Nothing ready for this yet, but ToolDrawer has ${upcomingMatches.length === 1 ? "a matching tool" : `${upcomingMatches.length} matching tools`} in the workshop. Browse tools at ${drawerLink}.`;
  }

  if (liveMatches[0]?.id === "transcribe" && /\bspeakers?\b/i.test(query)) {
    note = "Speech to Text makes an English transcript without speaker labels. " + note;
  }
  if (!boundary && /\b(?:batch|folders?|director(?:y|ies)|many files|multiple files)\b/i.test(query) &&
      liveMatches.some(tool => LOCAL_CLI_EXAMPLES[tool.id])) note += LOCAL_BATCH_NOTE;

  const payload = {
    query,
    readyNow: liveMatches.map((tool, i) => {
      const summary = summarizeLiveTool(tool, origin, focused);
      return subtitles && i === 0 ? { ...summary, localCli: SUBTITLE_CLI } : summary;
    }),
    comingSoon: upcomingMatches.map(summarizeUpcomingTool),
    totalLive,
    totalCatalog,
    note,
  };
  if (boundary) {
    payload.unsupported = boundary.id;
    // No webUrl or howToOpen: these tools don't do the job, so nothing here invites opening one.
    payload.instead = instead.map((tool) => ({ id: tool.id, name: tool.name, mcpToolName: tool.mcpToolName, makes: toolResults[tool.id] }));
  }
  return payload;
}

// The local server and saved prompts use other names for the same tools. Say
// which call works here. Never repeats the caller's text.
function unknownCallMessage(name) {
  if (name === localBatch.call.name) return `Unknown tool. ${name} is on the local server only, in tooldrawer ${BATCH_SINCE} or later. To process many files in a terminal, run ${localBatch.cliCommand}`;
  const tool = getToolById(name);
  if (!tool) return `Unknown tool. ${retiredTool(name)?.message ?? "Call tools/list for the tool names."}`;
  const localCli = LOCAL_CLI_EXAMPLES[tool.id];
  const file = tool.id === "voice" ? "" : " It takes no file path: the user picks the file in its panel." + (localCli ? ` To process a local file in a terminal, run ${localCli}` : "");
  return `Unknown tool. On this server the call is ${tool.mcpToolName}.${file}`;
}

function buildOpenToolPayload(args, origin, focused, resolvedTool) {
  const toolId = typeof args.tool_id === "string" ? args.tool_id.trim() : "";
  const tool = resolvedTool !== undefined ? resolvedTool : getToolById(toolId);

  if (tool && tool.status === "live") {
    return { withUi: true, payload: buildLiveToolPayload(tool, args, origin, focused) };
  }

  const liveTools = HOSTED_LIVE_TOOLS.map((t) => summarizeLiveTool(t, origin, false));
  const drawerUrl = `${origin}/#drawer`;

  if (tool && tool.status === "soon") {
    return {
      withUi: false,
      payload: {
        status: "soon",
        tool_id: tool.id,
        name: tool.name,
        tagline: tool.tagline,
        message: `${tool.name || tool.id} is still in the ToolDrawer workshop and is not live yet. Offer the user one of the ready tools below instead, or point them to ${drawerUrl} to see what is coming.`,
        liveTools,
        drawerUrl,
      },
    };
  }

  const retired = retiredTool(toolId);
  if (retired) {
    return {
      withUi: false,
      payload: {
        status: "not_found",
        tool_id: toolId,
        message: `${retired.message} ${retired.nearest ? "Open it only if that result is what the user wants." : "No other ToolDrawer tool makes this result, so tell the user it is not available."}`,
        suggestions: retired.nearest ? [summarizeLiveTool(getToolById(retired.nearest), origin, false)] : [],
        comingSoon: [],
        drawerUrl,
      },
    };
  }

  const search = searchCatalog(toolId) || {};
  const liveMatches = Array.isArray(search.liveMatches) ? search.liveMatches.filter(onHostedMcp) : [];
  const upcomingMatches = Array.isArray(search.upcomingMatches) ? search.upcomingMatches : [];
  return {
    withUi: false,
    payload: {
      status: "not_found",
      tool_id: toolId,
      message: toolId
        ? `ToolDrawer has no tool with id "${toolId}". Call open_tool again with one of the suggested tool_id values, or call find_tool to search.`
        : "open_tool needs a tool_id. Pick one of the suggested tool_id values, or call find_tool to search.",
      suggestions: (liveMatches.length > 0 ? liveMatches.map((t) => summarizeLiveTool(t, origin, false)) : liveTools),
      comingSoon: upcomingMatches.map(summarizeUpcomingTool),
      drawerUrl,
    },
  };
}

async function computeClaudeDomain(mcpUrl) {
  const hasQuery = mcpUrl.includes("?");
  const cache = hasQuery ? searchClaudeDomainCache : claudeDomainCache;
  const cached = cache.get(mcpUrl);
  if (cached !== undefined) return cached;
  const digest = await crypto.subtle.digest("SHA-256", UTF8_ENCODER.encode(mcpUrl));
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < 16; i++) {
    const b = bytes[i];
    hex += (b < 16 ? "0" : "") + b.toString(16);
  }
  return boundedSet(cache, mcpUrl, `${hex}.claudemcpcontent.com`, hasQuery ? MAX_ORIGINS : MAX_ORIGINS * 2);
}

function resourceHost(request) {
  const ua = request.headers.get("user-agent");
  if (!ua) return null;
  const openai = OPENAI_UA_RE.test(ua);
  const claude = CLAUDE_UA_RE.test(ua);
  if (openai === claude) return null;
  return openai ? "openai" : "claude";
}

async function buildUiMeta(origin, pathname, host, search = "") {
  // Claude hashes the exact registered connector URL (including query params
  // such as ?td_probe=audit&td_qa_run=...) to compute and validate ui.domain.
  const mcpUrl = origin + pathname + (host === "claude" ? search : "");
  const csp = pathname === "/mcp/claude" ? FOCUSED_CSP_CONFIG : CSP_CONFIG;
  const meta = {
    prefersBorder: true,
    csp: {
      ...(pathname === "/mcp" && { frameDomains: ["https://tooldrawer.app"] }),
      connectDomains: [...new Set([...csp.connectDomains, "https://tooldrawer.app", origin])],
      resourceDomains: [...new Set([...csp.resourceDomains, "https://tooldrawer.app", origin])],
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

function concatBytes(chunks) {
  let total = 0;
  for (let i = 0; i < chunks.length; i++) total += chunks[i].byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], offset);
    offset += chunks[i].byteLength;
  }
  return out;
}

async function getResourceEntry(origin, pathname, host, focused, search = "") {
  const effectiveSearch = host === "claude" ? search : "";
  const cache = effectiveSearch ? searchResourceMetaCache : resourceMetaCache;
  const key = origin + "\0" + pathname + "\0" + effectiveSearch + "\0" + (host || "");
  const cached = cache.get(key);
  if (cached !== undefined) return cached;

  const resourceMeta = buildResourceMeta(await buildUiMeta(origin, pathname, host, effectiveSearch), host === "openai");
  const metaJson = JSON.stringify(resourceMeta);
  const metaBytes = UTF8_ENCODER.encode(metaJson);
  const uri = focused ? directoryUri : UI_RESOURCE_URI;
  const listResultJson = JSON.stringify({
    resources: [
      {
        uri,
        name: "ToolDrawer Interactive App",
        description: focused
          ? "ToolDrawer local audio, image and video tools."
          : "ToolDrawer's local on-device MCP App (Text to Speech, Speech to Text, Background Remover, Clean Up Audio, Remove Fillers & Pauses, Add Captions, Reframe Video and Image Upscaler).",
        mimeType: RESOURCE_MIME_TYPE,
        _meta: resourceMeta,
      },
    ],
  });
  const entry = {
    metaBytes,
    listTailBytes: UTF8_ENCODER.encode(',"result":' + listResultJson + "}"),
    canonicalUri: uri,
    canonicalReadTailBytes: null,
    legacyReadTailBytes: null,
  };
  return boundedSet(cache, key, entry, effectiveSearch ? MAX_ORIGINS : MAX_ORIGINS * 3);
}

// The current panel URI and the shapes earlier builds published
// (ui://tooldrawer/app-<hash>.html, ui://pocketgpu/app.html and
// ui://pocketgpu/app-<hash>.html). A host that cached an older URI gets the
// current HTML. Anything else is not a resource of this server.
const LEGACY_UI_URI_RE = /^ui:\/\/(?:tooldrawer|pocketgpu)\/app(?:-[A-Za-z0-9]{1,64})?\.html$/;

// The focused edition only serves its own panel. A host that cached tools/list
// before a deploy rereads an older claude-<hash> URI and gets the current panel.
const FOCUSED_UI_URI_RE = /^ui:\/\/tooldrawer\/claude-[0-9a-f]{1,64}\.html$/;

function isSupportedUiUri(uri) {
  return typeof uri === "string" && LEGACY_UI_URI_RE.test(uri);
}

const CORS_HEADER_OBJ = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, POST, DELETE, OPTIONS",
  "access-control-allow-headers":
    "content-type, accept, if-none-match, authorization, mcp-session-id, mcp-protocol-version, mcp-method, mcp-name",
  "access-control-expose-headers": "mcp-session-id",
};

const CORS_HEADERS = new Headers(CORS_HEADER_OBJ);
const CORS_202_INIT = Object.freeze({ status: 202, headers: CORS_HEADERS });
const CORS_204_INIT = Object.freeze({ status: 204, headers: CORS_HEADERS });
const CORS_404_INIT = Object.freeze({ status: 404, headers: CORS_HEADERS });
const METHOD_NOT_ALLOWED_MCP_INIT = Object.freeze({
  status: 405,
  headers: new Headers({ allow: "POST, OPTIONS", ...CORS_HEADER_OBJ }),
});
const JSON_CORS_INIT = Object.freeze({
  status: 200,
  headers: new Headers({ "content-type": "application/json", ...CORS_HEADER_OBJ }),
});
const JSON_RPC_OK_INIT = Object.freeze({
  status: 200,
  headers: new Headers({
    "content-type": "application/json",
    "cache-control": "no-store",
    ...CORS_HEADER_OBJ,
  }),
});
const CHALLENGE_HEADERS = new Headers({
  "content-type": "text/plain; charset=utf-8",
  "cache-control": "no-store",
});
const CHALLENGE_200_INIT = Object.freeze({ status: 200, headers: CHALLENGE_HEADERS });
const CHALLENGE_404_INIT = Object.freeze({ status: 404, headers: CHALLENGE_HEADERS });
const GLAMA_CLAIM_HEADERS = new Headers({
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
});

// Glama shows the exact claim JSON for a remote connector. Serve it only when it parses.
function glamaClaimBody(env) {
  const raw = typeof env?.GLAMA_CONNECTOR_CLAIM === "string" ? env.GLAMA_CONNECTOR_CLAIM.trim() : "";
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? JSON.stringify(parsed) : null;
  } catch {
    return null;
  }
}
const HOME_TOOL = Object.freeze({ id: "home" });

function stringifyRpcId(id) {
  return typeof id === "number" && Number.isFinite(id) ? String(id) : JSON.stringify(id);
}

function jsonRpcOkTail(id, tailBytes, tagValue = EMPTY_OK_RESULT) {
  const idStr = stringifyRpcId(id);
  const idLen = idStr.length;
  const prefixLen = RPC_PREFIX_BYTES.byteLength;
  let ascii = true;
  for (let i = 0; i < idLen; i++) {
    if (idStr.charCodeAt(i) >= 128) {
      ascii = false;
      break;
    }
  }
  let out;
  if (ascii) {
    out = new Uint8Array(prefixLen + idLen + tailBytes.byteLength);
    out.set(RPC_PREFIX_BYTES, 0);
    for (let i = 0; i < idLen; i++) out[prefixLen + i] = idStr.charCodeAt(i);
    out.set(tailBytes, prefixLen + idLen);
  } else {
    const idBytes = UTF8_ENCODER.encode(idStr);
    out = new Uint8Array(prefixLen + idBytes.byteLength + tailBytes.byteLength);
    out.set(RPC_PREFIX_BYTES, 0);
    out.set(idBytes, prefixLen);
    out.set(tailBytes, prefixLen + idBytes.byteLength);
  }
  return tagReply(new Response(out, JSON_RPC_OK_INIT), tagValue);
}

function jsonRpcOkRaw(id, resultJson, tagValue = EMPTY_OK_RESULT) {
  return tagReply(
    new Response('{"jsonrpc":"2.0","id":' + stringifyRpcId(id) + ',"result":' + resultJson + '}', JSON_RPC_OK_INIT),
    tagValue
  );
}

function launchMeta(ref) {
  return JSON.stringify(ref.id) + (ref.ticket ? ',"tooldrawer/report":' + JSON.stringify(ref.ticket) : "");
}

function jsonRpcOkPayload(id, payload, withUi, focused, callId) {
  const payloadJson = JSON.stringify(payload);
  const idStr = stringifyRpcId(id);
  if (withUi) {
    const metaJson = focused
      ? (callId ? DIR_UI_META_PREFIX + launchMeta(callId) + "}" : DIR_UI_META_JSON)
      : (callId ? FULL_UI_META_PREFIX + launchMeta(callId) + "}" : FULL_UI_META_JSON);
    const body =
      '{"jsonrpc":"2.0","id":' + idStr +
      ',"result":{"content":[{"type":"text","text":' + JSON.stringify(payloadJson) +
      '}],"structuredContent":' + payloadJson +
      ',"_meta":' + metaJson + "}}";
    return noteToolResult(tagReply(new Response(body, JSON_RPC_OK_INIT), PANEL_OFFERED_TAG), TOOL_RESULT_PANEL);
  }
  const body =
    '{"jsonrpc":"2.0","id":' + idStr +
    ',"result":{"content":[{"type":"text","text":' + JSON.stringify(payloadJson) +
    '}],"structuredContent":' + payloadJson + "}}";
  return noteToolResult(tagReply(new Response(body, JSON_RPC_OK_INIT), { structuredContent: payload }), TOOL_RESULT_DATA);
}

function jsonRpcError(id, code, message, reason) {
  return tagReply(new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }), JSON_CORS_INIT), null, code, reason);
}

function invalidRequest() {
  return jsonRpcError(null, -32600, "Invalid Request");
}

// A read_aloud or audiobook draft rides in one tools/call. Model output limits
// keep a real draft far below this, even with every character escaped.
const MCP_MAX_BODY_BYTES = 2 * 1024 * 1024;
const MCP_MAX_BATCH = 50;
const MCP_TOO_LARGE_INIT = Object.freeze({
  status: 413,
  headers: new Headers({ "content-type": "application/json", ...CORS_HEADER_OBJ }),
});

function tooLarge() {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } }), MCP_TOO_LARGE_INIT);
}

// Read at most limit bytes. Returns null once the body runs past it, so a
// chunked upload without a length cannot fill memory before the check.
async function readCapped(request, limit) {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(size);
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

// Exceptions inside an MCP call that the RPC metrics already recorded.
const observedRpcErrors = new WeakSet();

function replyCachedLaunch(id, origin, focused, tool, callId) {
  const entry = getDefaultLaunchEntry(origin, focused, tool);
  if (!callId) {
    return noteToolResult(jsonRpcOkTail(id, entry.tailBytes, PANEL_OFFERED_TAG), TOOL_RESULT_PANEL);
  }
  return noteToolResult(jsonRpcOkRaw(id, entry.prefixWithCall + launchMeta(callId) + "}}", PANEL_OFFERED_TAG), TOOL_RESULT_PANEL);
}

async function handleRpc(msg, origin, pathname, getHostHint, callId, search = "") {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return invalidRequest();
  const { id, method, params } = msg;
  // Only a missing id marks a notification. A null id is a malformed request.
  if (id === undefined) {
    return new Response(null, CORS_202_INIT);
  }
  if ((typeof id !== "string" && typeof id !== "number") || msg.jsonrpc !== "2.0" || typeof method !== "string") {
    return invalidRequest();
  }

  const focused = pathname === "/mcp/claude";

  switch (method) {
    case "initialize": {
      const pv = params?.protocolVersion;
      const tails = focused ? DIRECTORY_INITIALIZE_TAIL_BYTES : INITIALIZE_TAIL_BYTES;
      const tailBytes = (pv && tails.get(pv)) || (focused ? DIRECTORY_DEFAULT_INITIALIZE_TAIL_BYTES : DEFAULT_INITIALIZE_TAIL_BYTES);
      return jsonRpcOkTail(id, tailBytes);
    }

    case "ping":
      return jsonRpcOkTail(id, PING_TAIL_BYTES);

    case "tools/list":
      return jsonRpcOkTail(id, getToolsListTailBytes(focused));

    case "tools/call": {
      const name = params?.name;
      const args = params?.arguments === undefined ? {} : params.arguments;
      if (typeof name !== "string" || !args || typeof args !== "object" || Array.isArray(args)) {
        return jsonRpcError(id, -32602, "Expected a tool name and an object of arguments.");
      }

      const toolMap = focused ? DIRECTORY_TOOLS_BY_NAME : TOOLS_BY_NAME;
      const schema = toolMap.get(name)?.inputSchema;
      if (!schema) return jsonRpcError(id, -32602, unknownCallMessage(name));
      const required = schema.required;
      if (required) {
        for (let i = 0; i < required.length; i++) {
          const key = required[i];
          if (!Object.hasOwn(args, key)) {
            // Without a script, the empty voice panel is the way forward.
            if (name === "read_aloud" && toolMap.has("open_tool"))
              return jsonRpcError(id, -32602, "read_aloud requires text. Pass the words to speak, or call open_tool with tool_id voice to open an empty Text to Speech panel.");
            return jsonRpcError(id, -32602, `${name} requires ${key}.`);
          }
        }
      }
      const props = schema.properties;
      let argCount = 0;
      for (const key in args) {
        if (!Object.hasOwn(args, key)) continue;
        if (!Object.hasOwn(props, key)) {
          // Earlier tool lists declared these. The panel never read hint, so ignore it.
          if (key === "hint" && (name === "transcribe_audio" || name === "open_tool")) continue;
          if (key === "youtube_url" && name === "transcribe_audio")
            return jsonRpcError(id, -32602, "transcribe_audio takes no arguments. Choose a recording in the panel.", "unsupported_key");
          return jsonRpcError(id, -32602, `${name} received an unsupported argument. Choose files in the local panel.`);
        }
        argCount++;
        if (typeof args[key] !== "string") return jsonRpcError(id, -32602, `${key} must be a string.`);
      }

      const drawerToolEntry = DRAWER_TOOL_MAP.get(name);
      if (drawerToolEntry) {
        if (argCount === 0 || !args.text) {
          return replyCachedLaunch(id, origin, focused, drawerToolEntry, callId);
        }
        return jsonRpcOkPayload(id, buildLiveToolPayload(drawerToolEntry, args, origin, focused), true, focused, callId);
      }

      if (name === "read_aloud") {
        // Only the direct call declares a voice enum. open_tool retains its default fallback.
        let resolvedVoice = DEFAULT_VOICE;
        if (args.voice !== undefined) {
          resolvedVoice = normalizeVoice(args.voice);
          if (!resolvedVoice) {
            return jsonRpcError(id, -32602, "Choose a supported Kokoro voice or omit voice for the default.");
          }
        }
        return jsonRpcOkPayload(id, buildLiveToolPayload(VOICE_TOOL, args, origin, focused, resolvedVoice), true, focused, callId);
      }

      // transcribe_audio declares no inputs, so any argument was rejected above.
      if (name === "transcribe_audio") return replyCachedLaunch(id, origin, focused, TRANSCRIBE_TOOL, callId);

      if (name === "find_tool") {
        const query = typeof args.query === "string" ? args.query.trim() : "";
        if (!query) {
          const cached = getFindAllCached(origin, focused);
          return noteToolResult(jsonRpcOkTail(id, cached.tailBytes, cached.tagValue), TOOL_RESULT_DATA);
        }
        return jsonRpcOkPayload(id, buildFindToolPayload(query, origin, focused), false, focused, callId);
      }

      if (name === "open_tool") {
        const normalizedId = args.tool_id.trim().toLowerCase();
        if (normalizedId === "home") {
          if (argCount !== 1) return jsonRpcError(id, -32602, "Home accepts only tool_id.", "unsupported_key");
          return replyCachedLaunch(id, origin, focused, HOME_TOOL, callId);
        }
        const tool = getToolById(normalizedId);
        if (focused && !DIRECTORY_ID_SET.has(tool?.id)) return jsonRpcError(id, -32602, retiredTool(normalizedId)?.message ?? "Tool unavailable in this edition.", tool ? "unavailable" : "unknown_tool");
        if (tool && !onHostedMcp(tool))
          return jsonRpcError(id, -32602, `${tool.name} is unavailable in this connector.`, "unavailable");
        const direct = tool?.mcpToolName ? toolMap.get(tool.mcpToolName) : undefined;
        if (direct && argCount > 1) {
          const directProps = direct.inputSchema.properties;
          for (const key in args) {
            if (Object.hasOwn(args, key) && key !== "tool_id" && !Object.hasOwn(directProps, key)) {
              return jsonRpcError(id, -32602, "Unsupported argument for this tool. Use its declared inputs or choose a file in the panel.", "unsupported_key");
            }
          }
        }
        if (tool && tool.status === "live" && argCount === 1) {
          return replyCachedLaunch(id, origin, focused, tool, callId);
        }
        const { withUi, payload } = buildOpenToolPayload(args, origin, focused, tool);
        return jsonRpcOkPayload(id, payload, withUi, focused, callId);
      }

      return jsonRpcError(id, -32602, `Unknown tool: ${name}`);
    }

    case "resources/templates/list":
      return jsonRpcOkTail(id, TEMPLATES_LIST_TAIL_BYTES);

    case "skills/list":
      return jsonRpcOkRaw(id, JSON.stringify(skillList));

    case "skills/get": {
      const entry = skillByUri.get(params?.uri);
      if (!entry) return jsonRpcError(id, -32602, "Unknown skill.");
      return jsonRpcOkRaw(id, JSON.stringify({ resultType: "complete", skill: entry.skill }));
    }

    case "resources/list": {
      const host = focused ? "claude" : getHostHint();
      const entry = await getResourceEntry(origin, pathname, host, focused, search);
      return jsonRpcOkTail(id, entry.listTailBytes);
    }

    case "resources/read": {
      const uri = params?.uri;
      const entrySkill = skillByUri.get(uri);
      if (entrySkill) return jsonRpcOkRaw(id, JSON.stringify({ contents: [entrySkill.content] }));
      if (focused ? typeof uri !== "string" || !FOCUSED_UI_URI_RE.test(uri) : !isSupportedUiUri(uri)) {
        return jsonRpcError(id, -32602, "Unknown resource.");
      }
      const host = focused ? "claude" : getHostHint();
      const entry = await getResourceEntry(origin, pathname, host, focused, search);
      if (uri === entry.canonicalUri) {
        if (entry.canonicalReadTailBytes === null) {
          entry.canonicalReadTailBytes = concatBytes([
            READ_RESULT_PREFIX_BYTES,
            UTF8_ENCODER.encode(JSON.stringify(uri)),
            READ_MIME_TEXT_BYTES,
            getUiHtmlJsonBytes(focused),
            READ_META_KEY_BYTES,
            entry.metaBytes,
            READ_SUFFIX_BYTES,
          ]);
        }
        return jsonRpcOkTail(id, entry.canonicalReadTailBytes);
      }
      // An older URI echoes back as requested. Build the HTML and meta part once.
      if (!entry.legacyReadTailBytes) {
        entry.legacyReadTailBytes = concatBytes([
          READ_MIME_TEXT_BYTES,
          getUiHtmlJsonBytes(focused),
          READ_META_KEY_BYTES,
          entry.metaBytes,
          READ_SUFFIX_BYTES,
        ]);
      }
      return jsonRpcOkTail(id, concatBytes([
        READ_RESULT_PREFIX_BYTES,
        UTF8_ENCODER.encode(JSON.stringify(uri)),
        entry.legacyReadTailBytes,
      ]));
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

const SEARCH_PAGE_PATHS = SEARCH_PAGES.map(page => page.path);
const WEBSITE_TOOL_IDS = new Set(websiteCatalog.map(t => t.id));
const INDEXED_SEARCH_PAGE_PATHS = SEARCH_PAGES.filter(page => WEBSITE_TOOL_IDS.has(page.tool)).map(page => page.path);
// Search engines see the website tools and their task landing pages.
// Bookmarks, the machine catalog and chat panels still use the complete route table.
const sitemapPaths = ["/", ...websiteCatalog.map(t => t.path), ...INDEXED_SEARCH_PAGE_PATHS, "/install", "/support", "/local-model-benchmarks.html", "/local-models.html"];
const publicPaths = ["/", "/tools", ...LIVE_TOOLS.map(tool => tool.path), ...SEARCH_PAGE_PATHS, "/docs", "/install", "/privacy", "/terms"];
const PUBLIC_PATH_SET = new Set([...publicPaths, "/support", "/pro"]);
const CLAUDE_ROUTE_SET = new Set(["home", ...directoryIds].map(id => "/claude/" + id));
const HEALTH_BRAND = typeof BRAND?.name === "string" ? BRAND.name : "ToolDrawer";
const HEALTH_SLOGAN = brandSlogan();
const HEALTH_TOOLS = TOOLS.map((t) => t.name);
const HEALTH_LIVE_IDS = LIVE_TOOLS.map((t) => t.id);
const HEALTH_TOTAL = CATALOG_LIST.length;
const HEALTH_ROUTES = [
  ...publicPaths, "/robots.txt", "/sitemap.xml", "/tools.json", "/llms.txt", "/llms-full.txt",
  "/.well-known/ai-catalog.json", "/mcp/server-card", "/.well-known/agent-skills/index.json",
  "/health", "/mcp", "/mcp/claude", "/support", "/api/status",
];
const ROBOTS_RULES = [
  "Googlebot",
  "Bingbot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "Claude-SearchBot",
  "Claude-User",
  "PerplexityBot",
  "Perplexity-User",
  "Applebot",
  "*",
]
  .map(agent => "User-agent: " + agent)
  .join("\n");

const DISCOVERY_TEXT_INIT = Object.freeze({
  headers: new Headers({
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "public, max-age=300",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  }),
});
const DISCOVERY_XML_INIT = Object.freeze({
  headers: new Headers({
    "content-type": "application/xml; charset=utf-8",
    "cache-control": "public, max-age=300",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  }),
});
const DISCOVERY_JSON_INIT = Object.freeze({
  headers: new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "public, max-age=300",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  }),
});

const HTML_CACHE_300_INIT = Object.freeze({
  status: 200,
  headers: new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "public, max-age=300",
    ...SITE_HTML_SECURITY_HEADERS,
  }),
});
const HTML_404_INIT = Object.freeze({
  status: 404,
  headers: new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    vary: "Accept",
    ...SITE_HTML_SECURITY_HEADERS,
  }),
});
const INSTALL_HTML_INIT = Object.freeze({
  status: 200,
  headers: new Headers({
    ...Object.fromEntries(HTML_CACHE_300_INIT.headers),
    link: '</install.md>; rel="alternate"; type="text/markdown"',
    vary: "Accept",
  }),
});
function unlisted(init) {
  const headers = new Headers(init.headers);
  headers.set("x-robots-tag", "noindex");
  return { ...init, headers };
}
const UNLISTED_HTML_INIT = unlisted(HTML_CACHE_300_INIT);
const HOME_HTML_INIT = Object.freeze({
  status: 200,
  headers: new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "public, max-age=300",
    vary: "Accept",
    link: agentLinks("/"),
    ...SITE_HTML_SECURITY_HEADERS,
  }),
});
// Tool pages and the Claude directory pages change only with a deploy. Each
// response carries an ETag, so a returning browser gets an empty 304 instead of
// the page. It must revalidate every time: a page kept past a deploy would load
// hashed chunks the new deploy no longer serves. COOP and COEP are response
// headers, stored and revalidated with the page, so they need no no-store.
const BUILD_HTML_CACHE = "no-cache";
const CLAUDE_HTML_INIT = Object.freeze({
  status: 200,
  headers: new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": BUILD_HTML_CACHE,
    "x-robots-tag": "noindex",
    ...SITE_HTML_SECURITY_HEADERS,
  }),
});
const DIRECTORY_ETAG = 'W/"' + DIRECTORY_HASH + '"';
const TOOL_HTML_INITS = new Map();
// Both tool and task pages mount the same application.
for (const path of [...LIVE_TOOLS.map(tool => tool.path), ...SEARCH_PAGE_PATHS]) {
  TOOL_HTML_INITS.set(path, Object.freeze({
    status: 200,
    headers: new Headers({
      "content-type": "text/html; charset=utf-8",
      "cache-control": BUILD_HTML_CACHE,
      vary: "Accept",
      link: agentLinks(path),
      ...(!sitemapPaths.includes(path) && { "x-robots-tag": "noindex" }),
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-embedder-policy": "require-corp",
      ...SITE_HTML_SECURITY_HEADERS,
    }),
  }));
}

function siteInit(site, init) {
  if (site === "https://tooldrawer.app") return init;
  const headers = new Headers(init.headers);
  headers.set("link", headers.get("link").replace("<https://tooldrawer.app/", "<" + site + "/"));
  return { ...init, headers };
}

const VOICE_ENGINE_BYTES = UTF8_ENCODER.encode(
  `<!doctype html><title>ToolDrawer local speech</title><script type="module" src="${ENGINE_PATH}"></script>`
);
const VOICE_ENGINE_INIT = Object.freeze({
  status: 200,
  headers: new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    ...BASE_SECURITY_HEADERS,
    "content-security-policy":
      "default-src 'none'; base-uri 'none'; form-action 'none'; worker-src blob:; " +
      "script-src 'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net https://fastly.jsdelivr.net; " +
      "connect-src https://tooldrawer.app " + CSP_CONFIG.connectDomains.filter(d => d !== VIDEO_CONNECT_DOMAIN).join(" "),
  }),
});

// Hashed chunks are plain static files (public/_headers). Versioned scripts and
// styles are files too, under public/static/<version>/, read through ASSETS:
// the exact ?v= is cached for good, a bare address for five minutes with an ETag,
// and any other version answers with today's file, which must not be cached
// under that address.
const STATIC_IMMUTABLE = "public, max-age=31536000, immutable";
const STATIC_BARE = "public, max-age=300";
// Each file has a .br copy from the build. no-transform keeps the edge from
// packing it again.
const staticInit = (type, cacheControl, etag) => {
  const plain = {
    "content-type": type === "css" ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8",
    "cache-control": cacheControl,
    vary: "Accept-Encoding",
    ...(etag ? { etag } : {}),
  };
  return Object.freeze({
    plain: Object.freeze({ headers: new Headers(plain) }),
    brotli: Object.freeze({
      encodeBody: "manual",
      headers: new Headers({ ...plain, "content-encoding": "br", "cache-control": cacheControl + ", no-transform" }),
    }),
  });
};
const STATIC_ASSET_MAP = new Map();
for (const [assetPath, { version, file, type }] of Object.entries(STATIC_ASSETS || {})) {
  const etag = '"' + version + '"';
  STATIC_ASSET_MAP.set(assetPath, {
    version,
    exactQuery: "?v=" + version,
    file,
    etag,
    immutableInit: staticInit(type, STATIC_IMMUTABLE, etag),
    bareInit: staticInit(type, STATIC_BARE, etag),
    staleInit: staticInit(type, "no-store"),
  });
}

async function staticAssetResponse(asset, url, request, env, isHead) {
  const search = url.search;
  const v = search.length === 0 ? null : search === asset.exactQuery ? asset.version : url.searchParams.get("v");
  const init = v === asset.version ? asset.immutableInit : v === null ? asset.bareInit : asset.staleInit;
  if (init !== asset.staleInit && etagMatches(request.headers.get("if-none-match"), asset.etag)) {
    return new Response(null, { status: 304, headers: init.plain.headers });
  }
  const read = path => env?.ASSETS?.fetch(new Request(new URL(path, url), { method: isHead ? "HEAD" : "GET" }));
  // Cloudflare rewrites accept-encoding and keeps the browser's own in cf.
  if (acceptsBrotli(request.cf?.clientAcceptEncoding ?? request.headers.get("accept-encoding"))) {
    const packed = await read(asset.file + ".br");
    if (packed?.ok) return new Response(isHead ? null : packed.body, init.brotli);
  }
  const file = await read(asset.file);
  if (!file?.ok) return new Response("Not Found", CORS_404_INIT);
  return new Response(isHead ? null : file.body, init.plain);
}

const TASK_PAGES_BY_TOOL = Map.groupBy(SEARCH_PAGES, page => page.tool);

function toolDirectory(origin) {
  return {
    name: BRAND.name,
    mcpUrl: HOSTED_MCP_URL,
    localCli: {
      package: "tooldrawer",
      mcpCommand: LOCAL_MCP_COMMAND,
      batch: localBatch,
    },
    docs: origin + "/docs",
    usage: "Call mcpToolName with inputSchema arguments, plus mcpArgs when listed, or call open_tool with openArgs to open a blank panel. Use webUrl if panels are unavailable. For headless coding agents with terminal access, run cliCommand or start the local stdio MCP server with localCli.mcpCommand. Use localRecipe.call as example tools/call params only on that local server. Substitute the input and a new output path, then verify the result with localRecipe.check. cliMinVersion is the first tooldrawer version with that command. For many files or several steps, use localCli.batch on this computer. The hosted server has no batch call. Chat arguments reach the server. Files chosen in the panel are processed locally. Only the user can share results.",
    tools: LIVE_TOOLS.map(tool => {
      const cliCommand = LOCAL_CLI_EXAMPLES[tool.id];
      return {
        ...summarizeLiveTool(tool, origin),
        ...(tool.id === "upscale" ? { tagline: "Enlarge a small image up to 4× on the web or 3× in chat and on the command line." } : {}),
        ...(cliCommand ? { cliCommand } : {}),
        ...(CLI_SINCE[tool.id] ? { cliMinVersion: CLI_SINCE[tool.id] } : {}),
        ...(localRecipes[tool.id] ? { localRecipe: localRecipes[tool.id] } : {}),
        description: [guides[tool.id].description, guides[tool.id].agentNote].filter(Boolean).join(" "),
        input: guides[tool.id].input,
        output: guides[tool.id].output,
        limitation: guides[tool.id].limit,
        example: examples[tool.id],
        guideUrl: origin + tool.path + ".md",
        ...(TASK_PAGES_BY_TOOL.has(tool.id) ? {
          taskPages: TASK_PAGES_BY_TOOL.get(tool.id).map(page => ({ url: origin + page.path, guideUrl: origin + page.path + ".md", title: page.h1 })),
        } : {}),
        examplePrompt: tool.examplePrompt,
        ...(onHostedMcp(tool) ? { inputSchema: TOOLS_BY_NAME.get(tool.mcpToolName).inputSchema } : { hostedMcp: false }),
      };
    }),
  };
}

function getRobotsTxtBytes(site) {
  const cached = robotsCache.get(site);
  if (cached !== undefined) return cached;
  return boundedSet(
    robotsCache,
    site,
    UTF8_ENCODER.encode(`${ROBOTS_RULES}\nAllow: /\n\nSitemap: ${site}/sitemap.xml\n`)
  );
}

function getSitemapXmlBytes(site) {
  const cached = sitemapCache.get(site);
  if (cached !== undefined) return cached;
  let urls = "";
  for (let i = 0; i < sitemapPaths.length; i++) {
    if (i > 0) urls += "\n";
    urls += `  <url><loc>${site}${sitemapPaths[i]}</loc></url>`;
  }
  return boundedSet(
    sitemapCache,
    site,
    UTF8_ENCODER.encode(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`
    )
  );
}

function getToolsJsonBytes(site) {
  const cached = toolsJsonCache.get(site);
  if (cached !== undefined) return cached;
  return boundedSet(toolsJsonCache, site, UTF8_ENCODER.encode(JSON.stringify(toolDirectory(site))));
}

function getHomeHtmlBytes(site) {
  return homeHtmlCache.get(site) ?? boundedSet(homeHtmlCache, site, UTF8_ENCODER.encode(homepage(site)));
}

function getStaticPageHtmlBytes(site, pathname, renderFn) {
  const key = site + "\0" + pathname;
  const cached = staticPageCache.get(key);
  if (cached !== undefined) return cached;
  return boundedSet(staticPageCache, key, UTF8_ENCODER.encode(stylePage(renderFn(site), pathname)), MAX_ORIGINS * 5);
}

function getToolHtmlBytes(site, pathname) {
  let byPath = toolHtmlCache.get(site);
  if (byPath !== undefined) {
    const cached = byPath.get(pathname);
    if (cached !== undefined) return cached;
  } else {
    byPath = boundedSet(toolHtmlCache, site, new Map());
  }
  const bytes = UTF8_ENCODER.encode(injectAppRouteMeta(STANDALONE_HTML, pathname, site));
  byPath.set(pathname, bytes);
  return bytes;
}

function getSearchHtmlBytes(site, pathname) {
  let byPath = toolHtmlCache.get(site);
  if (byPath !== undefined) {
    const cached = byPath.get(pathname);
    if (cached !== undefined) return cached;
  } else {
    byPath = boundedSet(toolHtmlCache, site, new Map());
  }
  const bytes = UTF8_ENCODER.encode(renderSearchPage(STANDALONE_HTML, pathname, site));
  byPath.set(pathname, bytes);
  return bytes;
}

function getMdInit(site, path, isDotMd) {
  let byPath = mdInitCache.get(site);
  if (byPath === undefined) {
    byPath = boundedSet(mdInitCache, site, new Map());
  }
  let pair = byPath.get(path);
  if (pair === undefined) {
    const canonical = `<${site}${path}>; rel="canonical"`;
    pair = {
      dotMd: Object.freeze({
        headers: new Headers({
          "content-type": "text/markdown; charset=utf-8",
          "cache-control": "public, max-age=300",
          "access-control-allow-origin": "*",
          "x-content-type-options": "nosniff",
          link: canonical,
          "x-robots-tag": "noindex",
        }),
      }),
      accept: Object.freeze({
        headers: new Headers({
          "content-type": "text/markdown; charset=utf-8",
          "cache-control": "no-store",
          "access-control-allow-origin": "*",
          "x-content-type-options": "nosniff",
          link: canonical,
          vary: "Accept",
        }),
      }),
    };
    byPath.set(path, pair);
  }
  return isDotMd ? pair.dotMd : pair.accept;
}

async function getHealthJsonBytes(origin, release) {
  const key = origin + "\0" + release;
  const cached = healthCache.get(key);
  if (cached !== undefined) return cached;
  const mcpUrl = origin + "/mcp";
  const bytes = UTF8_ENCODER.encode(
    JSON.stringify({
      ok: true,
      app_build: APP_BUILD,
      release,
      name: SERVER_INFO.name,
      version: SERVER_INFO.version,
      brand: HEALTH_BRAND,
      slogan: HEALTH_SLOGAN,
      mcpUrl,
      claudeDomain: await computeClaudeDomain(mcpUrl),
      tools: HEALTH_TOOLS,
      catalog: {
        live: HEALTH_LIVE_IDS,
        total: HEALTH_TOTAL,
      },
      routes: HEALTH_ROUTES,
    })
  );
  return boundedSet(healthCache, key, bytes);
}

const STATUS_HEADERS = {
  "content-type": "application/json",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  ...CORS_HEADER_OBJ,
};
const STATUS_MODELS = modelSummaries(MODEL_FILES);
let statusManifestSha;
const statusMirror = createMirrorCheck({ fetch: (...args) => fetch(...args), path: mirrorProbePath(MODEL_FILES) });

// Live facts for agents: release, tool counts, pinned models and reporting
// switches. `?check=mirror` adds one shared, cached HEAD to the model mirror,
// rate limited per address like the collector.
async function statusResponse(request, url, env, isHead) {
  let mirror;
  if (url.searchParams.get("check") === "mirror") {
    const limiter = env?.EVENT_IP_LIMIT || env?.EVENT_LIMIT;
    const ip = request.headers.get("CF-Connecting-IP") || "local";
    if (limiter && !(await limiter.limit({ key: "status|" + ip })).success) {
      return new Response(isHead ? null : JSON.stringify({ ok: false, error: { code: "rate_limited" } }),
        { status: 429, headers: STATUS_HEADERS });
    }
    mirror = await statusMirror();
  }
  statusManifestSha ??= manifestSha(MODEL_FILES);
  const body = buildStatus({
    release: env?.RELEASE_SHA || "local",
    appBuild: APP_BUILD,
    version: SERVER_INFO.version,
    editions: [{ path: "/mcp", tools: TOOLS.length }, { path: "/mcp/claude", tools: directoryTools.length }],
    live: HEALTH_LIVE_IDS.length,
    total: HEALTH_TOTAL,
    models: STATUS_MODELS,
    manifestSha: await statusManifestSha,
    env,
    mirror,
  });
  return new Response(isHead ? null : JSON.stringify(body), { status: body.ok ? 200 : 503, headers: STATUS_HEADERS });
}

// Probe-scoped env for reporting outside route(), which scopes its own: the
// probe header, or the audit query a native host's QA connector sends to MCP.
function reportingEnv(request, env) {
  let probe = request.headers.get("X-ToolDrawer-Probe");
  if (probe !== "smoke" && probe !== "audit") {
    const url = new URL(request.url);
    probe = (url.pathname === "/mcp" || url.pathname === "/mcp/claude") && url.searchParams.get("td_probe") === "audit"
      ? "audit" : undefined;
  }
  if (!probe) return env;
  // An audit probe may name its QA run (X-ToolDrawer-QA-Run, or td_qa_run on a native connector's MCP URL).
  const url = new URL(request.url);
  const run = request.headers.get("X-ToolDrawer-QA-Run") ?? url.searchParams.get("td_qa_run");
  return Object.assign(Object.create(env || null), { PROBE: probe }, probe === "audit" && validQaRun(run) ? { PROBE_RUN: run } : {});
}

const worker = {
  // Record a bounded category for an exception on any route, then let it
  // propagate exactly as before. A returned 5xx is recorded too, except on
  // YouTube, which reports its own unexpected failures and treats a blocked
  // lookup as a known outcome. MCP call failures already recorded by the RPC
  // metrics or mcp-analytics are not counted twice. Reporting never changes
  // the response.
  async fetch(request, env, ctx) {
    let response;
    try {
      response = await route(request, env, ctx);
    } catch (err) {
      try {
        const kind = serverRoute(new URL(request.url).pathname);
        const recorded = kind === "mcp" && !!err && typeof err === "object" && observedRpcErrors.has(err);
        observeServerError(reportingEnv(request, env), ctx, kind, err, 500, "thrown", recorded);
      } catch {
        /* Reporting must never replace the original failure. */
      }
      throw err;
    }
    try {
      if (response.status >= 500) {
        const kind = serverRoute(new URL(request.url).pathname);
        if (kind !== "youtube") observeServerResponse(reportingEnv(request, env), ctx, kind, response.status);
      }
      if (pipelineCountsPending()) flushPipelineCounts(reportingEnv(request, env), ctx);
      if (upstreamWaitsPending()) flushUpstreamTiming(reportingEnv(request, env));
    } catch {
      /* Reporting must never change the response. */
    }
    return response;
  },
};

async function route(request, env, ctx) {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method;
    if (url.hostname === "www.tooldrawer.app" || (url.hostname === "tooldrawer.app" && url.protocol === "http:")) {
      url.protocol = "https:";
      url.hostname = "tooldrawer.app";
      // Browsers follow a redirect for page loads. A preflight cannot follow
      // one and a POST to /mcp would be lost, so serve those in place.
      if (method === "GET" || method === "HEAD") return Response.redirect(url.toString(), 308);
    }
    // Synthetic checks get the same routing, validation and rate limits. Keep
    // their traffic out of adoption dashboards. Never accept arbitrary labels.
    const probe = request.headers.get("X-ToolDrawer-Probe");
    if (probe === "smoke" || probe === "audit") {
      env = Object.assign(Object.create(env || null), { PROBE: probe });
    }
    // A QA runner may name its run (src/telemetry/qa-run.js). Kept only on audit
    // traffic and only in the strict format; anything else is ignored here.
    const qaRun = request.headers.get("X-ToolDrawer-QA-Run");
    if (probe === "audit" && validQaRun(qaRun)) env.PROBE_RUN = qaRun;

    // Only these four short homepage samples are routed through the Worker.
    if ((method === "GET" || method === "HEAD") &&
        /^\/examples\/(?:speech\/v1\/af_heart-radio|podcast|original|clean)\.mp3$/.test(pathname))
      return timeUpstream(env, "sample", "assets", () => sample(request, env));

    if (pathname === "/api/local-events") return localEvents(request, env, ctx);
    if (pathname === "/api/panel-events") return collect(request, env, ctx, true);
    if (pathname === "/api/events") return collect(request, env, ctx);
    if (method === "OPTIONS") {
      return new Response(null, CORS_204_INIT);
    }

    if (pathname === "/mcp" || pathname === "/mcp/claude") {
      if (method === "POST") {
        // Native hosts may only support configuring a connector URL. Scope
        // this opt-in to MCP, with the explicit smoke/audit header taking priority.
        if (!env?.PROBE && url.searchParams.get("td_probe") === "audit")
          env = Object.assign(Object.create(env || null), { PROBE: "audit" });
        // The same connector URL may name its QA run with ?td_qa_run=.
        if (env?.PROBE === "audit" && !env.PROBE_RUN && validQaRun(url.searchParams.get("td_qa_run")))
          env = Object.assign(Object.create(env), { PROBE_RUN: url.searchParams.get("td_qa_run") });
        const origin = url.origin;
        let cachedHostHint;
        const getHostHint = () => (cachedHostHint === undefined ? (cachedHostHint = resourceHost(request)) : cachedHostHint);
        const metricsOn = env?.MCP_METRICS === "on" && env.PROBE !== "smoke";
        const declared = request.headers.get("content-length");
        if (declared !== null && !(Number(declared) <= MCP_MAX_BODY_BYTES)) return tooLarge();
        let body;
        try {
          const raw = await readCapped(request, MCP_MAX_BODY_BYTES);
          if (raw === null) return tooLarge();
          body = JSON.parse(UTF8_DECODER.decode(raw));
        } catch {
          const response = jsonRpcError(null, -32700, "Parse error");
          if (metricsOn) observeRpc(env, request, { method: "parse_error" }, response, 0, getHostHint());
          return response;
        }
        // JSON-RPC needs an object or a batch array; a bare null, number or string is an invalid request.
        const invalid = m => m === null || typeof m !== "object";
        if (invalid(body)) {
          const response = jsonRpcError(null, -32600, "Invalid Request");
          if (metricsOn) observeRpc(env, request, { method: "invalid_request" }, response, 0, getHostHint());
          return response;
        }
        const focused = pathname === "/mcp/claude";
        const analytics = env?.MCP_POSTHOG === "on"
          ? await mcpAnalytics(env, ctx, request, body, focused ? directoryTools : TOOLS, SERVER_INFO, getHostHint())
          : undefined;
        async function measured(message, batch = false) {
          if (invalid(message)) return jsonRpcError(null, -32600, "Invalid Request");
          const start = metricsOn || analytics ? Date.now() : 0;
          const callId = analytics && crypto.randomUUID();
          let response;
          let thrown;
          try {
            const ref = callId && {id:callId};
            if (ref && message?.method === "tools/call" && env.APP_METRICS === "on") {
              try {
                ref.ticket = await issueTicket(env.MCP_SESSION_KEY, Date.now(), analytics.family, {
                  audit: env.PROBE === "audit", parts: url.searchParams.get("td_parts") === "1",
                  early: url.searchParams.get("td_early") === "1", run: env.PROBE_RUN,
                });
              }
              catch { /* Reporting must never prevent a launch. */ }
            }
            // A local audit build may plant a fault here (src/worker/dev-fault.js); never set in production.
            response = env?.[DEV_FAULT]?.(message) ?? await handleRpc(message, origin, pathname, getHostHint, ref, url.search);
            return response;
          } catch (err) {
            thrown = err;
            if ((metricsOn || analytics) && err && typeof err === "object") observedRpcErrors.add(err);
            throw err;
          } finally {
            if (metricsOn || analytics) {
              const elapsed = Date.now() - start;
              if (metricsOn) observeRpc(env, request, message, response, elapsed, getHostHint(), batch);
              analytics?.record(message, response, elapsed, callId, thrown);
            }
          }
        }
        try {
          if (!Array.isArray(body)) return await measured(body);
          if (body.length === 0 || body.length > MCP_MAX_BATCH) return invalidRequest();
          const chunks = [];
          let totalBytes = 2; // '[' and ']'
          for (let i = 0; i < body.length; i++) {
            const r = await measured(body[i], true);
            if (r.status === 200) {
              const chunk = new Uint8Array(await r.arrayBuffer());
              if (chunks.length > 0) totalBytes += 1; // ','
              totalBytes += chunk.byteLength;
              chunks.push(chunk);
            }
          }
          // A batch of notifications alone gets no body.
          if (chunks.length === 0) return new Response(null, CORS_202_INIT);
          const out = new Uint8Array(totalBytes);
          out[0] = 91; // '['
          let pos = 1;
          for (let i = 0; i < chunks.length; i++) {
            if (i > 0) out[pos++] = 44; // ','
            out.set(chunks[i], pos);
            pos += chunks[i].byteLength;
          }
          out[pos] = 93; // ']'
          return new Response(out, JSON_CORS_INIT);
        } finally {
          analytics?.flush();
        }
      }
      if (method === "GET") {
        return new Response("Method Not Allowed (use POST /mcp)", METHOD_NOT_ALLOWED_MCP_INIT);
      }
      if (method === "DELETE") {
        return new Response(null, CORS_204_INIT);
      }
      return new Response("Not Found", CORS_404_INIT);
    }

    if (method === "GET" || method === "HEAD") {
      const isHead = method === "HEAD";

      // Versioned site scripts and styles. Hashed chunks never reach the Worker.
      const asset = STATIC_ASSET_MAP.get(pathname);
      if (asset !== undefined) return staticAssetResponse(asset, url, request, env, isHead);

      if (pathname.startsWith(VIDEO_RUNTIME_PATH))
        return videoRuntime(url, request, APP_BUILD, req => env?.ASSETS && timeUpstream(env, "asset", "assets", () => env.ASSETS.fetch(req)));

      const site = url.hostname.endsWith(".workers.dev") ? "https://tooldrawer.app" : url.origin;

      switch (pathname) {
        case "/":
          if (prefersMarkdown(request.headers.get("accept"))) {
            if (env?.MCP_METRICS === "on") observeDiscovery(env, "/", method, resourceHost(request), "home");
            return new Response(isHead ? null : agentIndexBytes(site), getMdInit(site, "/", false));
          }
          {
            const bytes = getHomeHtmlBytes(site);
            return cachedPage(request, isHead, bytes, await bytesEtag(bytes), siteInit(site, HOME_HTML_INIT));
          }

        // The retired chat comparison. Its links came for the setup steps.
        case "/compare-apps":
          return Response.redirect(url.origin + "/install", 308);

        // The benchmark page is a static file, so only its .html address has content.
        case "/local-model-benchmarks":
          return Response.redirect(url.origin + "/local-model-benchmarks.html", 308);

        case "/health": {
          const payload = await getHealthJsonBytes(url.origin, env?.RELEASE_SHA || "local");
          return new Response(isHead ? null : payload, JSON_CORS_INIT);
        }

        case "/api/status":
          return statusResponse(request, url, env, isHead);

        case "/robots.txt": {
          if (env?.MCP_METRICS === "on") observeDiscovery(env, pathname, method, resourceHost(request));
          const bytes = getRobotsTxtBytes(site);
          return cachedPage(request, isHead, bytes, await bytesEtag(bytes), DISCOVERY_TEXT_INIT);
        }

        case "/sitemap.xml": {
          if (env?.MCP_METRICS === "on") observeDiscovery(env, pathname, method, resourceHost(request));
          const bytes = getSitemapXmlBytes(site);
          return cachedPage(request, isHead, bytes, await bytesEtag(bytes), DISCOVERY_XML_INIT);
        }

        case "/tools.json": {
          if (env?.MCP_METRICS === "on") observeDiscovery(env, pathname, method, resourceHost(request));
          const bytes = getToolsJsonBytes(site);
          return cachedPage(request, isHead, bytes, await bytesEtag(bytes), DISCOVERY_JSON_INIT);
        }

        case "/llms.txt": {
          if (env?.MCP_METRICS === "on") observeDiscovery(env, pathname, method, resourceHost(request));
          const bytes = agentIndexBytes(site);
          return cachedPage(request, isHead, bytes, await bytesEtag(bytes), DISCOVERY_TEXT_INIT);
        }

        case "/llms-full.txt": {
          if (env?.MCP_METRICS === "on") observeDiscovery(env, pathname, method, resourceHost(request));
          const bytes = fullReferenceBytes(site);
          return cachedPage(request, isHead, bytes, await bytesEtag(bytes), DISCOVERY_TEXT_INIT);
        }

        case "/.well-known/ai-catalog.json":
          if (env?.MCP_METRICS === "on") observeDiscovery(env, pathname, method, resourceHost(request));
          return cardResponse(request, true);

        case "/mcp/server-card":
          if (env?.MCP_METRICS === "on") observeDiscovery(env, pathname, method, resourceHost(request));
          return cardResponse(request, false);

        case "/voice/32c7d09e86ad.bin": {
          // Already compressed. Let the browser decode before verifying SRI.
          const asset = new Request(new URL("/voice/32c7d09e86ad.br", request.url), { method });
          const patch = env?.ASSETS && await timeUpstream(env, "asset", "assets", () => env.ASSETS.fetch(asset));
          if (!patch?.ok) return new Response(null, CORS_404_INIT);
          return new Response(isHead ? null : patch.body, {
            encodeBody: "manual",
            headers: {
              "content-type": "application/octet-stream",
              "content-encoding": "br",
              "cache-control": "public, max-age=31536000, immutable, no-transform",
              "access-control-allow-origin": "*",
              "cross-origin-resource-policy": "cross-origin",
            },
          });
        }

        case "/voice-engine.html":
          return new Response(isHead ? null : VOICE_ENGINE_BYTES, VOICE_ENGINE_INIT);

        case "/tools":
          return new Response(isHead ? null : getStaticPageHtmlBytes(site, "/tools", renderToolsPage), UNLISTED_HTML_INIT);

        case "/install.md":
          return new Response(isHead ? null : installMarkdown(site), getMdInit(site, "/install", true));

        case "/install": {
          if (prefersMarkdown(request.headers.get("accept")))
            return new Response(isHead ? null : installMarkdown(site), getMdInit(site, "/install", false));
          const page = await timeUpstream(env, "page", "assets", () => env.ASSETS.fetch(new Request(new URL("/install.html", request.url))));
          if (!page.ok) return new Response(null, CORS_404_INIT);
          const bytes = UTF8_ENCODER.encode((await page.text()).replace('href="https://tooldrawer.app/install"', 'href="' + site + '/install"'));
          return cachedPage(request, isHead, bytes, await bytesEtag(bytes), INSTALL_HTML_INIT);
        }

        case "/docs":
          return new Response(isHead ? null : getStaticPageHtmlBytes(site, "/docs", renderDocsPage), UNLISTED_HTML_INIT);

        case "/pro":
          return new Response(isHead ? null : getStaticPageHtmlBytes(site, "/pro", renderProPage), UNLISTED_HTML_INIT);

        case "/.well-known/glama.json": {
          const body = glamaClaimBody(env);
          if (body === null) return new Response(isHead ? null : "Not Found", CHALLENGE_404_INIT);
          return new Response(isHead ? null : body, { status: 200, headers: GLAMA_CLAIM_HEADERS });
        }

        case "/support": {
          const bytes = getStaticPageHtmlBytes(site, "/support", renderSupportPage);
          return cachedPage(request, isHead, bytes, await bytesEtag(bytes), HTML_CACHE_300_INIT);
        }

        case "/privacy":
          return new Response(isHead ? null : getStaticPageHtmlBytes(site, "/privacy", renderPrivacyPage), UNLISTED_HTML_INIT);

        case "/terms":
          return new Response(isHead ? null : getStaticPageHtmlBytes(site, "/terms", renderTermsPage), UNLISTED_HTML_INIT);

        case "/.well-known/openai-apps-challenge": {
          const token =
            typeof env?.OPENAI_APPS_CHALLENGE === "string"
              ? env.OPENAI_APPS_CHALLENGE.trim()
              : "";
          if (!token) {
            return new Response(isHead ? null : "Not Found", CHALLENGE_404_INIT);
          }
          return new Response(isHead ? null : token, CHALLENGE_200_INIT);
        }
      }

      const isDotMd = pathname.endsWith(".md");
      const task = SEARCH_PAGE_BY_PATH.get(isDotMd ? pathname.slice(0, -3) : pathname);
      if (task) {
        if (isDotMd || prefersMarkdown(request.headers.get("accept"))) {
          return new Response(isHead ? null : taskMarkdown(task, site), getMdInit(site, task.path, isDotMd));
        }
        const page = getSearchHtmlBytes(site, pathname);
        return cachedPage(request, isHead, page, await bytesEtag(page), siteInit(site, TOOL_HTML_INITS.get(pathname)));
      }

      const tool = LIVE_TOOL_BY_PATH.get(pathname);
      if (tool !== undefined) {
        if (prefersMarkdown(request.headers.get("accept"))) {
          if (env?.MCP_METRICS === "on") observeDiscovery(env, pathname, method, resourceHost(request), tool.id);
          return new Response(isHead ? null : toolMarkdownBytes(tool, site), getMdInit(site, pathname, false));
        }
        const page = getToolHtmlBytes(site, pathname);
        return cachedPage(request, isHead, page, await bytesEtag(page), siteInit(site, TOOL_HTML_INITS.get(pathname)));
      }

      const mdTool = LIVE_TOOL_BY_MD_PATH.get(pathname);
      if (mdTool !== undefined) {
        if (env?.MCP_METRICS === "on") observeDiscovery(env, mdTool.path, method, resourceHost(request), mdTool.id);
        return new Response(isHead ? null : toolMarkdownBytes(mdTool, site), getMdInit(site, mdTool.path, true));
      }

      if (CLAUDE_ROUTE_SET.has(pathname)) {
        return cachedPage(request, isHead, isHead ? null : getDirectoryHtmlBytes(), DIRECTORY_ETAG, CLAUDE_HTML_INIT);
      }

      if (pathname.startsWith("/.well-known/agent-skills/")) {
        if (env?.MCP_METRICS === "on") observeDiscovery(env, pathname, method, resourceHost(request));
        if (env?.ASSETS) {
          const assetRes = await timeUpstream(env, "discovery", "assets", () => env.ASSETS.fetch(request));
          const headers = new Headers(assetRes.headers);
          headers.set("Access-Control-Allow-Origin", "*");
          headers.set("X-Content-Type-Options", "nosniff");
          return new Response(assetRes.body, { status: assetRes.status, headers });
        }
      }

      if (pathname.length > 1 && pathname.charCodeAt(pathname.length - 1) === 47 && PUBLIC_PATH_SET.has(pathname.slice(0, -1))) {
        url.pathname = pathname.slice(0, -1);
        return Response.redirect(url.href, 308);
      }

      // Only a browser asks for text/html by name. Agents and scripts keep the short reply.
      if (/text\/html/i.test(request.headers.get("accept") || ""))
        return new Response(isHead ? null : renderNotFoundPage(pathname), HTML_404_INIT);
    }

    return new Response("Not Found", CORS_404_INIT);
}

export default worker;
