// The hosted MCP server at /mcp and /mcp/claude: the tool list agents read, the answer to every call
// and the panel as a resource. The website and every other route are in index.js.
import { skillList, skillByUri } from "../../packages/tooldrawer/src/skills.mjs";
import { issueTicket } from "./panel-ticket.js";
import { DEV_FAULT } from "./dev-fault.js";
import { mcpAnalytics, noteToolResult, TOOL_RESULT_DATA, TOOL_RESULT_PANEL } from "./mcp-analytics.js";
import { auditRun, observeRpc, tagReply } from "./observability.js";
import { buildVoiceWebUrl } from "../voice-url.js";
import { drawerDiagnostic } from "../telemetry/vocab.js";
import { handoffQuery } from "../telemetry/qa-run.js";
import { MAX_DIRECT_LIST_TOOLS, directoryIds } from "../edition.js";
import { LOCAL_CLI_EXAMPLES } from "../connectors.js";
import { DIRECTORY_HASH, DIRECTORY_HTML_JSON, UI_HTML_JSON, UI_HASH } from "./html.generated.js";
import { TOOLS_CATALOG, NO_TOOL, searchCatalog, getToolById, wantsCaptionedVideo } from "./catalog.js";
import { searchTools, toolResults, wantsSubtitles } from "./find-tool-search.js";
import { imageBetaNote } from "./flux-handoff.js";
import { searchFilenames } from "../tools/search-filenames.js";
import { retiredTool } from "../tools/tool-names.js";
import { KOKORO_VOICES } from "../tools/kokoro-voices.js";
import { BATCH_SINCE, CLI_SINCE, REFRAME_CLI_NEEDS, VIDEO_CLI_SCOPE, localBatch } from "./discovery.js";
import { serverCard } from "./server-card.js";
import { VERSION } from "../version.js";
import { contentLengthExceeds, isJsonContentType, readCapped } from "./accept.js";
import { CATALOG_LIST, LIVE_TOOLS, PROTOCOLS, DEFAULT_PROTOCOL, UTF8_ENCODER, MAX_ORIGINS, boundedSet, resourceHost, CORS_HEADER_OBJ, CORS_202_INIT, CORS_204_INIT, CORS_404_INIT, JSON_CORS_INIT } from "./shared.js";
import { DOWNLOAD_SIZE } from "../tools/drawers.js";
import {
  MAX_CLEAN_AUDIO_HOURS, MAX_FILE_MB, MAX_REMOVE_MUSIC_MINUTES, MAX_SPEAKERS,
  MAX_UPSCALE_PIXELS, MAX_UPSCALE_SIDE, MAX_VIDEO_MINUTES,
} from "../tools/limits.js";

const UI_RESOURCE_URI = `ui://tooldrawer/app-${UI_HASH}.html`;
const RESOURCE_MIME_TYPE = "text/html;profile=mcp-app";
export const SERVER_INFO = {
  name: "tooldrawer",
  title: serverCard.title,
  version: VERSION,
  websiteUrl: serverCard.websiteUrl,
  icons: serverCard.icons,
};

// PyPI serves one file, Edit Video's pinned sound preprocessors
// (src/tools/edit-video/origins.json). It is fetched as data and never run, so
// it is a connect domain only.
export const VIDEO_CONNECT_DOMAIN = "https://files.pythonhosted.org";
export const CSP_CONFIG = {
  connectDomains: [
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

const VOICE_IDS = KOKORO_VOICES.map(voice => voice.id);
const DEFAULT_VOICE = VOICE_IDS[0];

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
const WEB_IMAGE = "JPG, PNG, WebP or HEIC";
const WEB_VIDEO = "MP4, MOV or WebM";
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
const SCRIPT_NOTICE = "Text passed here reaches the server. The webUrl may include that text.";

const DRAWER_TOOLS = [
  drawerTool(
    "clean_audio",
    "Reduce fan noise, hiss and room sound behind speech, shorten pauses and save WAV. Use for noisy voice, not music. For music use remove_music. For text use transcribe_audio. To speak text use read_aloud. To cut words use edit_video. " + panelCall("audio or video") + ` Up to ${MAX_CLEAN_AUDIO_HOURS} hours; share webUrl if chat blocks downloads.`
  ),
  drawerTool(
    "cutout",
    "Remove the background behind a photo's main subject and save a transparent PNG. Use it to isolate a subject, not to enlarge a photo. To enlarge a small image 4× use upscale. " + panelCall("a photo") + ` Accepts ${WEB_IMAGE}. Check fine edges and hair; share webUrl if no panel shows.`
  ),
  drawerTool(
    "upscale",
    "Enlarge a small photo, drawing or icon up to 4× and save a sharper JPG or PNG. Use it for small images, not to remove a background. To remove a background use cutout. " + panelCall("an image") + ` Accepts ${WEB_IMAGE} up to ${MAX_UPSCALE_SIDE.toLocaleString("en-US")} px per side (up to ${MAX_UPSCALE_PIXELS / 1e6} megapixels on a phone or tablet); detail can alter small lettering.`
  ),
  drawerTool(
    "edit_video",
    "Cut words, fillers and pauses from an English video by its transcript and save a short file. For text use transcribe_audio. For noise use clean_audio. For music use remove_music. For captions use add_captions. For vertical use reframe_video. For scenes use find_moments. " + panelCall("a video") + ` ${WEB_VIDEO} up to ${MAX_VIDEO_MINUTES} min.`
  ),
  drawerTool(
    "add_captions",
    "Add word-by-word captions to an English video and save a captioned copy. For text use transcribe_audio. To cut words or pauses use edit_video. For vertical use reframe_video. " + panelCall("a video") + ` ${WEB_VIDEO} up to ${MAX_VIDEO_MINUTES} minutes; check words before saving, and share webUrl for desktop Chrome if chat blocks video.`
  ),
  drawerTool(
    "reframe_video",
    "Crop a wide video into a vertical 9:16 MP4 following the speaker. Use for shape, not edits. To cut words use edit_video. For captions use add_captions. For scene search use find_moments. For text use transcribe_audio. " + panelCall("a video") + ` ${WEB_VIDEO} up to ${MAX_VIDEO_MINUTES} min; share webUrl if chat blocks video.`
  ),
  drawerTool(
    "find_moments",
    "Find matching scenes or highlight clips in footage by query or photo and save clips or JSON. Use for visual search, not editing. To cut words use edit_video. For vertical 9:16 use reframe_video. For text use transcribe_audio. For speakers use identify_speakers. " + panelCall("a video") + ` ${WEB_VIDEO} up to ${MAX_VIDEO_MINUTES} min.`
  ),
  drawerTool(
    "identify_speakers",
    "Identify who spoke when across multi-speaker recordings and save labeled turns as JSON, SRT, VTT or TXT. Use for speaker turns, not raw words. For transcripts use transcribe_audio. For video scenes use find_moments. " + panelCall("audio or video") + ` Up to ${MAX_FILE_MB} MB and ${MAX_SPEAKERS} speakers; check names before sharing.`
  ),
  drawerTool(
    "remove_music",
    "Remove background music behind dialogue and save a voice-only or music-only WAV without changing the original. Use for songs or score, not fan hum. For room noise use clean_audio. To cut words in footage use edit_video. " + panelCall("audio or video") + ` Up to ${MAX_REMOVE_MUSIC_MINUTES} min; check voice clarity first.`
  ),
];

// Every call tools/call accepts. TOOLS is what tools/list shows.
const CALLABLE_TOOLS = [
  {
    name: "read_aloud",
    title: getToolById("read_aloud").name,
    description:
      `Speak a script or draft aloud in ${VOICE_IDS.length} English voices and save a WAV voiceover. This call opens a player panel and returns its webUrl. Speech is generated on the device and saved only on download. Pass only words already in chat as text. Omit voice unless chosen. ${SCRIPT_NOTICE} For private scripts use open_tool with tool_id voice and omit text. For speech to text use transcribe_audio. Long scripts run slower on CPU.`,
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
          enum: VOICE_IDS,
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
      callFirst("Transcribe English recordings, voice memos or a microphone and save TXT. For noise use clean_audio. For speaker labels use identify_speakers. For video scenes use find_moments. For captions on video use add_captions. " + panelCall("a recording or microphone") + ` Up to ${MAX_FILE_MB} MB; share webUrl if no panel shows.`),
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
      "Search all ToolDrawer tools by the result the user wants and return matching tool IDs, call names and web links as text. Use it to discover tools not listed directly or when no direct call fits, not when one clearly fits. To open any matched tool by tool_id use open_tool. Pass query as a short generic phrase, such as remove a photo background, or omit it to browse. Opens no panel and processes nothing; the query reaches the ToolDrawer server. Unsupported jobs return only related tools.",
    annotations: { ...TOOL_ANNOTATIONS },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: {
          type: "string",
          description: "A short, generic description of the result wanted, in English, such as remove a photo background. No names or private content. Omit to browse featured tools.",
        },
      },
    },
  },
  {
    name: "open_tool",
    title: "Open a ToolDrawer Tool",
    description:
      `Open a ToolDrawer panel by tool_id or the library with home and return its webUrl. Use an ID from find_tool when no direct call fits. For private scripts pass tool_id voice and omit text so the user can paste locally. For a script in chat use read_aloud. To check an unknown ID use find_tool. Nothing runs until the user acts in the panel. Files stay on the device. ${SCRIPT_NOTICE}`,
    annotations: { ...TOOL_ANNOTATIONS },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        tool_id: {
          type: "string",
          description: "home for the library, or a lowercase tool ID from find_tool, such as voice, transcribe, cutout or clean-audio.",
        },
        text: {
          type: "string",
          description: OPEN_TOOL_TEXT_DESCRIPTION,
        },
        voice: {
          type: "string",
          enum: VOICE_IDS,
          description: "Optional voice ID, such as af_heart. Only for tool_id voice.",
        },
      },
      required: ["tool_id"],
    },
    _meta: { ...UI_TOOL_META },
  },
];

// Keep tools/list compact and within the 3-15 call band as the catalog grows.
// Direct calls remain callable in TOOLS_BY_NAME for every tool; long-tail tools
// are discovered via find_tool and launched via open_tool.
export { MAX_DIRECT_LIST_TOOLS };
const MAX_FULL_BROWSE = 15;
const MAX_SEARCH_RESULTS = 8;
const MAX_INSTEAD_ITEMS = 12;
const MAX_SUGGESTIONS = 8;
const META_NAMES = new Set(["find_tool", "open_tool"]);
const OPEN_TOOL_ID_DESCRIPTION = "home for the library, or a lowercase tool ID from find_tool.";
const FULL_QUERY_EXAMPLE = "remove a photo background";
const DIRECTORY_QUERY_EXAMPLE = "transcribe a voice memo";

const directoryUri = `ui://tooldrawer/claude-${DIRECTORY_HASH}.html`;
const directoryMeta = {
  ui: { resourceUri: directoryUri }, "ui/resourceUri": directoryUri,
};
const DIRECTORY_ID_SET = new Set(directoryIds);
// Scope follows the edition, not the shorter list of directly advertised calls.
const DIRECTORY_SCOPE = LIVE_TOOLS.some(t => !DIRECTORY_ID_SET.has(t.id))
  ? Object.fromEntries(directoryIds.map(id => [id, true]))
  : undefined;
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
  query: STR, readyNow: { ...LIST, description: "Matching tools, each with its call name, webUrl and howToOpen." }, comingSoon: LIST, totalLive: { type: "integer" }, totalCatalog: { type: "integer" }, note: outStr("What to do next."),
  unsupported: { type: "string", description: "Set when readyNow is empty. no-tool: no clear match. Any other label: a job ToolDrawer can't do." },
  instead: { ...LIST, description: "With no-tool, every tool and what it makes. Otherwise related tools that make a different result, said in makes." },
};
// An unknown tool_id opens no panel: status, message and suggestions replace tab.
const OPEN_OUTPUT_FIELDS = {
  ...PANEL_FIELDS, text: TEXT_OUT, voice: outStr("Voice ID, for tool_id voice."), localCli: CLI_OUT,
  status: { type: "string", enum: ["not_found"], description: "Set only when no panel opened." }, message: outStr("Why no panel opened."),
  suggestions: LIST, comingSoon: LIST, drawerUrl: STR,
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
      ...(LOCAL_CLI_EXAMPLES[id] ? { localCli: id === "edit-video" ? outStr("Terminal command for the automatic cuts. Choosing words to cut needs the panel or website: no published command-line version does it yet.") : CLI_OUT } : {}),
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

function selectListedTools(callable, limit) {
  const direct = callable.filter(t => !META_NAMES.has(t.name));
  const meta = callable.filter(t => META_NAMES.has(t.name));
  const selected = [...direct.slice(0, limit), ...meta];
  const served = new Set(selected.map(t => t.name));
  return selected.map(t => ({ ...t, description: forEdition(t.description, served) }));
}

export const TOOLS = selectListedTools(CALLABLE_TOOLS, MAX_DIRECT_LIST_TOOLS);
// Every call with its description, listed or not. Descriptions are graded from this,
// because a tool past the cap still answers by name.
export const ALL_TOOLS = selectListedTools(CALLABLE_TOOLS, Infinity);
const LISTED_FULL_NAMES = new Set(TOOLS.map(t => t.name));

function withDirectoryQuery(tool) {
  const swap = text => text.replaceAll(FULL_QUERY_EXAMPLE, DIRECTORY_QUERY_EXAMPLE);
  return {
    ...tool,
    description: swap(tool.description),
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        query: {
          ...tool.inputSchema.properties.query,
          description: swap(tool.inputSchema.properties.query.description),
        },
      },
    },
  };
}

const DIRECTORY_CALLABLE_TOOLS = CALLABLE_TOOLS
  .filter(t => directoryNames.has(t.name) || META_NAMES.has(t.name))
  .map(t => {
    if (t.name === "find_tool") return withDirectoryQuery(t);
    const entry = { ...t, _meta: directoryMeta };
    if (t.name === "open_tool") {
      entry.inputSchema = {
        ...t.inputSchema,
        properties: {
          tool_id: {
            type: "string",
            ...(directoryIds.length <= MAX_DIRECT_LIST_TOOLS ? { enum: ["home", ...directoryIds] } : {}),
            description: DIRECTORY_SCOPE ? "home for the library, or a tool ID from find_tool." : OPEN_TOOL_ID_DESCRIPTION,
          },
          text: { type: "string", description: OPEN_TOOL_TEXT_DESCRIPTION },
          voice: { type: "string", enum: VOICE_IDS, description: "Optional voice ID, such as af_heart. Only for tool_id voice." },
        },
      };
      if (!DIRECTORY_ID_SET.has("voice")) {
        delete entry.inputSchema.properties.voice;
        if (!directoryIds.some(id => TEXT_CAPABLE_TOOL_IDS.has(id))) delete entry.inputSchema.properties.text;
      }
      if (!entry.inputSchema.properties.voice || !entry.inputSchema.properties.text) {
        const properties = { ...OPEN_OUTPUT_FIELDS };
        if (!entry.inputSchema.properties.voice) delete properties.voice;
        if (!entry.inputSchema.properties.text) delete properties.text;
        entry.outputSchema = { ...t.outputSchema, properties };
      }
      if (DIRECTORY_SCOPE) {
        entry.description = "Open a ToolDrawer panel and return its webUrl. Pass a tool_id from find_tool. To browse the library, pass only tool_id set to home. To search by task use find_tool. For a script in chat use read_aloud. Nothing runs until the user acts in the panel. Files stay on the device." +
          (entry.inputSchema.properties.text ? " Text passed here reaches the server." : "");
      }
    }
    return entry;
  });

export const directoryTools = selectListedTools(DIRECTORY_CALLABLE_TOOLS, MAX_DIRECT_LIST_TOOLS);
const LISTED_DIR_NAMES = new Set(directoryTools.map(t => t.name));

// What an agent must know before it picks the panel or localCli.
const CLI_LIMITS = {
  "edit-video": `${VIDEO_CLI_SCOPE} The command needs tooldrawer ${CLI_SINCE["edit-video"]} or later and Google Chrome, normally on a Mac or Windows computer.`,
  "reframe-video": REFRAME_CLI_NEEDS,
};
const cliLimits = tool => CLI_LIMITS[tool.id] ? " " + CLI_LIMITS[tool.id] : "";

// O(1) module-load dispatch tables and static catalog projections.
const TOOL_HOW_TO_OPEN = new Map();
const TOOL_HOW_TO_OPEN_DIR = new Map();
const TOOL_PATH_BY_ID = new Map();
export const TOOL_STATIC_NOTE = new Map();

for (const tool of LIVE_TOOLS) {
  const path = typeof tool.path === "string" && tool.path.startsWith("/") ? tool.path : `/${tool.id || ""}`;
  TOOL_PATH_BY_ID.set(tool.id, path);
  TOOL_HOW_TO_OPEN.set(tool.id, howToOpenText(tool, LISTED_FULL_NAMES.has(tool.mcpToolName)));
  TOOL_HOW_TO_OPEN_DIR.set(tool.id, howToOpenText(tool, LISTED_DIR_NAMES.has(tool.mcpToolName)));
  if (tool.id === "transcribe") {
    TOOL_STATIC_NOTE.set("transcribe", "ToolDrawer Transcribe is ready. Ask the user to choose audio inside the panel, record, or try the 11-second sample. No audio has been transcribed yet. Send to chat is optional where supported. If your host does not render interactive MCP Apps, share the direct webUrl with the user so they can open it in one click.");
  } else if (tool.id !== "voice") { // Its note depends on the script: see panelPayload().
    const next =
      tool.id === "cutout"
        ? "Try a sample or choose a photo in the panel, even if it is attached to chat. Select Save transparent PNG."
        : tool.id === "add-captions"
        ? `Choose a video in the panel or try the sample. English speech up to ${MAX_VIDEO_MINUTES} minutes. First use downloads about ${DOWNLOAD_SIZE["add-captions"]}. Choose a style, check the words and select Save video. Captions are permanent in the copy. If chat blocks video, share webUrl for desktop Chrome.`
        : tool.id === "edit-video"
        ? `Choose a video in the panel, even if it is attached to chat, or try the sample. It takes English speech up to ${MAX_VIDEO_MINUTES} minutes. The first use downloads about ${DOWNLOAD_SIZE["edit-video"]}. Delete words in the transcript, check the preview, then select Save video. The original file does not change. Some chat apps can't edit video in a panel; share webUrl to open the tool in a desktop browser.`
        : tool.id === "reframe-video"
        ? `Choose a video in the panel, even if it is attached to chat, or try the sample. It takes wide videos up to ${MAX_VIDEO_MINUTES} minutes. The first use downloads about ${DOWNLOAD_SIZE["reframe-video"]}. Check each cut in the preview, change any scene, then select Save video. The original file does not change. If chat blocks video, share webUrl for desktop Chrome.`
        : tool.id === "find-moments"
        ? `Choose a video in the panel or try the sample. First use downloads about ${DOWNLOAD_SIZE["find-moments"]}. Search by visual description, drop a reference photo or browse Best moments, then jump to timestamps or save a clip. If chat blocks video, share webUrl.`
        : tool.id === "identify-speakers"
        ? `Choose an audio or video recording in the panel or try the sample. Up to ${MAX_FILE_MB} MB and ${MAX_SPEAKERS} speakers. First use downloads about ${DOWNLOAD_SIZE["identify-speakers"]}. Review the speaker timeline, rename or merge speakers, optionally attach a transcript, and save JSON, SRT, VTT or TXT.`
        : tool.id === "remove-music"
        ? `Choose audio or video in the panel or try the sample. First use downloads about ${DOWNLOAD_SIZE["remove-music"]}. Switch between Voice only, Original and Music only while playing, then save Voice only or Music only WAV.`
        : tool.id === "upscale"
        ? "Select “" + tool.pick + "” inside the panel or try a sample. It enlarges up to 4×."
        : "Select “" + tool.pick + "” inside the panel or try a sample.";
    TOOL_STATIC_NOTE.set(
      tool.id,
      `ToolDrawer ${tool.name || tool.id} is ready. ${next}${cliLimits(tool)} No file has been processed yet. Files chosen in the panel are processed locally. Text supplied through chat reaches the hosted MCP server. If your host does not render interactive MCP Apps, share the direct webUrl.`
    );
  }
}

export const TOOLS_BY_NAME = new Map(CALLABLE_TOOLS.map((t) => [t.name, t]));
const DIRECTORY_TOOLS_BY_NAME = new Map(DIRECTORY_CALLABLE_TOOLS.map((t) => [t.name, t]));
const DRAWER_TOOL_MAP = new Map(DRAWER_TOOLS.map((t) => [t.name, getToolById(t.name)]));
const VOICE_TOOL = getToolById("voice");
const TRANSCRIBE_TOOL = getToolById("transcribe");

const VOICE_NAME_ALIASES = new Map([
  ...VOICE_IDS.map(id => [id, id]),
  ...VOICE_IDS.map(id => [id.split("_")[1], id]),
]);
const VOICE_PREFIX_RE = /^[ab][fm]_/;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

const claudeDomainCache = new Map();
const searchClaudeDomainCache = new Map();
const resourceMetaCache = new Map();
const searchResourceMetaCache = new Map();
const findAllCache = new Map();
const toolSummaryCache = new Map();
const defaultLaunchCache = new Map();

let cachedUiHtmlJsonBytes = null;
let cachedDirectoryHtmlJsonBytes = null;
let cachedToolsListTailBytes = null;
let cachedDirectoryToolsListTailBytes = null;

// The build stores both chat resources already encoded as JSON strings.
function getUiHtmlJsonBytes(focused) {
  if (focused) {
    return cachedDirectoryHtmlJsonBytes ?? (cachedDirectoryHtmlJsonBytes = UTF8_ENCODER.encode(DIRECTORY_HTML_JSON));
  }
  return cachedUiHtmlJsonBytes ?? (cachedUiHtmlJsonBytes = UTF8_ENCODER.encode(UI_HTML_JSON));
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

const instructionsBase = voice =>
  "When the user asks to do a supported task, open the matching ToolDrawer panel with one tool call. Files are chosen privately in the panel. Do not ask for an upload or invent missing content. Omit optional arguments unless supplied. Choose by the requested output." +
  (voice ? " For read_aloud pass only the words to speak. If the script is missing, open the empty voice panel with open_tool." : "") +
  " Never claim the file has already been processed.";
const MCP_INSTRUCTIONS = {
  full:
    instructionsBase(true) +
    " For other tasks call find_tool, then open the result with open_tool. ToolDrawer is free and needs no account. When someone asks how to get a supported result, offer the matching panel and explain the next step. They can use the returned webUrl on another device. Respect a chosen alternative.",
  focused: instructionsBase(DIRECTORY_ID_SET.has("voice")) + " For other tasks call find_tool, then open the result with open_tool.",
};

function initializeTails(instructions) {
  return new Map(
    PROTOCOLS.map((protocolVersion) => [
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
const DEFAULT_INITIALIZE_TAIL_BYTES = INITIALIZE_TAIL_BYTES.get(DEFAULT_PROTOCOL);
const DIRECTORY_DEFAULT_INITIALIZE_TAIL_BYTES = DIRECTORY_INITIALIZE_TAIL_BYTES.get(DEFAULT_PROTOCOL);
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

function howToOpenText(tool, directListed = true) {
  const viaOpen = `call open_tool with {"tool_id":"${tool.id}"}`;
  if (!tool?.mcpToolName || !directListed) return `${viaOpen.charAt(0).toUpperCase()}${viaOpen.slice(1)}.${cliLimits(tool)}`;
  return `Call ${tool.mcpToolName} directly, or ${viaOpen}.${cliLimits(tool)}`;
}

function howToOpen(tool, focused = false) {
  const table = focused ? TOOL_HOW_TO_OPEN_DIR : TOOL_HOW_TO_OPEN;
  const listed = focused ? LISTED_DIR_NAMES : LISTED_FULL_NAMES;
  return table.get(tool.id) ?? howToOpenText(tool, listed.has(tool?.mcpToolName));
}

const SUBTITLE_CLI = LOCAL_CLI_EXAMPLES.transcribe.replace("--format text -o transcript.txt", "--format srt -o captions.srt");
// The hosted server has no batch call, so say where one is.
const LOCAL_BATCH_NOTE = ` For many files, coding agents can use the batch command. See npx -y tooldrawer batch --help (${BATCH_SINCE} or later).`;
const LOCAL_CLI_NOTE = " For headless coding agents with terminal access, run localCli instead.";
// The panel reports how a run ended (src/ui/run-outcome.js). Kept before the CLI hint.
const RUN_OUTCOME_NOTE = " When a run in the panel ends, hosts that accept model context get a tooldrawer_run status: ok, failed or cancelled, a time band and whether it was saved. It never holds the person's text or files.";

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

function liveToolSummary(tool, origin, focused) {
  const localCli = localCliFor(tool.id, focused);
  return {
    id: tool.id,
    mcpToolName: tool.mcpToolName,
    openArgs: { tool_id: tool.id },
    name: tool.name,
    model: tool.model,
    size: tool.size,
    tagline: tool.tagline,
    webUrl: focused ? origin + "/claude/" + tool.id : toolWebUrl(tool, origin),
    howToOpen: howToOpen(tool, focused),
    ...(localCli ? { localCli } : {}),
  };
}

export function summarizeLiveTool(tool, origin, focused = false) {
  return getSummaryMap(origin, focused).get(tool.id) ?? liveToolSummary(tool, origin, focused);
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
  const payload = tool.id !== "home" ? panelPayload(tool, {}, origin, focused) : {
    tab: "home",
    webUrl: focused ? origin + "/claude/home" : origin + "/tools",
    note: "Choose a task in ToolDrawer. If you cannot confirm the panel is visible, share webUrl as a clickable link to the tool library. Only say the panel opened if you can see it. Files selected in ToolDrawer stay on this device. No files were accessed." + RUN_OUTCOME_NOTE,
  };
  const resultObj = {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
    _meta: focused ? { ...directoryMeta } : { ...UI_TOOL_META },
  };
  const noCallJson = JSON.stringify(resultObj);
  const entry = {
    payload,
    tailBytes: UTF8_ENCODER.encode(',"result":' + noCallJson + "}"),
    prefixWithCall: noCallJson.slice(0, -2) + ',"tooldrawer/call":',
  };
  byTool.set(tool.id, entry);
  return entry;
}

// What the call that opens a tool's panel answers.
function panelPayload(tool, args, origin, focused, audit = "") {
  const { id } = tool;
  const text = typeof args.text === "string" ? args.text : "";
  const hasText = text.trim().length > 0;
  const cli = localCliFor(id, focused);
  const localCli = cli ? { localCli: cli } : {};
  const end = RUN_OUTCOME_NOTE + (cli ? LOCAL_CLI_NOTE : "");
  if (id === "voice") {
    const voice = normalizeVoice(args.voice);
    const webUrl = focused ? origin + "/claude/voice" + audit : buildVoiceWebUrl(origin, text, voice, { audit });
    const handoff = !hasText || webUrl.includes("#") ? ""
      : focused ? " Paste the script again in the browser and select the voice."
      : " Paste the script again in the browser.";
    const note = `This opens the Text to Speech player. No audio has been generated yet. ${hasText ? "Review the script" : "Type or paste a script in the box or choose an example"} and press Play. Text supplied through chat reaches the hosted MCP server. If the panel or Kokoro fails to start, offer the webUrl.${handoff}`;
    // Name a voice only when the call did. A card already open keeps the one picked there.
    return { tab: id, text, ...(args.voice === undefined ? {} : { voice }), webUrl, ...localCli, note: note + end };
  }
  const payload = { tab: id, webUrl: (focused ? origin + "/claude/" + id : toolWebUrl(tool, origin)) + audit, ...localCli };
  let note = TOOL_STATIC_NOTE.get(id);
  if (text && TEXT_CAPABLE_TOOL_IDS.has(id)) {
    payload.text = text;
    if (hasText) note = `ToolDrawer ${tool.name} is ready. In the panel, review the prefilled text and select Continue. No file has been processed yet. Files chosen in the panel are processed locally. Text supplied through chat reaches the hosted MCP server. If your host does not render interactive MCP Apps, share the direct webUrl. In the browser, paste the text again. The link does not include it.`;
  }
  payload.note = note + end;
  return payload;
}

function categoryBreakdown(tools) {
  const counts = new Map();
  for (const t of tools) {
    const cat = t.category || "Other";
    counts.set(cat, (counts.get(cat) ?? 0) + 1);
  }
  return [...counts.entries()].map(([cat, n]) => `${cat}: ${n}`).join(", ");
}

function featuredBrowseSlice(liveMatches, focused) {
  const listed = focused ? LISTED_DIR_NAMES : LISTED_FULL_NAMES;
  const preferred = liveMatches.filter(t => listed.has(t.mcpToolName));
  return (preferred.length ? preferred : liveMatches).slice(0, MAX_DIRECT_LIST_TOOLS);
}

function openGuidance(tools, focused) {
  const listed = focused ? LISTED_DIR_NAMES : LISTED_FULL_NAMES;
  const directCount = tools.filter(t => listed.has(t.mcpToolName)).length;
  if (directCount === tools.length) return "Open one directly by name or with open_tool, or share the webUrl.";
  if (directCount === 0) return "Open one with open_tool, or share the webUrl.";
  return "Open a listed tool directly by name or any match with open_tool (see each tool's howToOpen), or share the webUrl.";
}

function getFindAllCached(origin, focused) {
  const key = focused ? origin + "\0f" : origin;
  const cached = findAllCache.get(key);
  if (cached !== undefined) return cached;

  const result = searchCatalog("", focused ? DIRECTORY_SCOPE : undefined);
  const liveMatches = Array.isArray(result.liveMatches) ? result.liveMatches : [];
  const totalLive = Number.isFinite(result.totalLive) ? result.totalLive : LIVE_TOOLS.length;
  const totalCatalog = Number.isFinite(result.totalCatalog) ? result.totalCatalog : CATALOG_LIST.length;

  const truncated = liveMatches.length > MAX_FULL_BROWSE;
  const shown = truncated ? featuredBrowseSlice(liveMatches, focused) : liveMatches;
  const readyCount = liveMatches.length;
  const readyPhrase = readyCount === 1 ? "1 ready tool" : `${readyCount} ready tools`;
  const note = truncated
    ? `ToolDrawer has ${totalLive} ready tools (${categoryBreakdown(liveMatches)}). Showing ${shown.length} featured tools. Pass a short task query to find_tool to search all ${totalLive} tools, then open any result with open_tool. Choose files in the panel for local processing.`
    : `ToolDrawer has ${readyPhrase}. Pick the one that makes the result the user wants. ${openGuidance(shown, focused)} Choose files in the panel for local processing.`;

  const readyNow = shown.map((tool) => summarizeLiveTool(tool, origin, focused));
  const payload = {
    query: "",
    readyNow,
    comingSoon: [],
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

// A runner-up can just describe the input ("transcribe this narration").
// Check at most two steps independently, keeping each step's input context.
function requestedSteps(query) {
  const steps = query.slice(0, 512).split(/\b(?:and(?: then)?|then|also|plus)\b|[;&+]/i, 2);
  return steps.map(step => {
    if (steps.length > 1) {
      // "I have a transcript and want it read aloud" asks for one job.
      const clause = step.trim();
      return /^(?:(?:i|we) have|(?:my|our|the) .+? has)\b/i.test(clause) ? "" : clause;
    }
    // Keep the output in "turn X into Y", or the action before an input
    // description. In "make X with Y larger" the last word is the result.
    const output = step.split(/\binto\b/i).at(-1).trim();
    const [action, source] = output.split(/\b(of|from|with)\b/i, 2);
    if (/^make\b/i.test(action) && source?.toLowerCase() === "with") return action + output.split(/\s+/).at(-1);
    return action.trim();
  });
}

function findInEdition(input, query, focused) {
  if (!focused || !DIRECTORY_SCOPE) return searchTools(input);
  const scoped = searchTools(input, DIRECTORY_SCOPE);
  if (scoped.boundary || !scoped.liveMatches.length) return scoped;
  const full = searchTools(input);
  const first = full.liveMatches[0];
  // A browse request has no winner, even when the first listing is absent.
  if (full.liveMatches.length === full.totalLive) return scoped;

  const steps = first && !getToolById(query) ? requestedSteps(query) : [];
  const firstAvailable = first && DIRECTORY_ID_SET.has(first.id);
  if (firstAvailable && steps.length < 2) return scoped;
  // "And" can join two objects of one action. Unless the user names a
  // sequence, check that the whole request supports both readings.
  // An explicit transcript can hide the separate request for words on the video.
  const separateCaptions = first?.id === "transcribe" && !DIRECTORY_ID_SET.has("add-captions") && steps.some(wantsCaptionedVideo);
  const requireBoth = firstAvailable && !separateCaptions && !/\bthen\b/i.test(query);
  if (requireBoth && full.liveMatches.every(t => DIRECTORY_ID_SET.has(t.id))) return scoped;

  const winners = new Set();
  for (const step of steps) {
    if (!step || step === query) continue;
    const match = searchTools(step);
    const winner = match.liveMatches[0];
    if (!winner || match.liveMatches.length === match.totalLive) continue;
    // Words on screen alone are not a request for a separate text file.
    if (winner.id === "transcribe" && first.id === "add-captions" && wantsCaptionedVideo(query) &&
        !full.liveMatches.some(t => t.id === "transcribe")) continue;
    if (requireBoth && !full.liveMatches.some(t => t.id === winner.id)) continue;
    winners.add(winner.id);
  }
  // A complete first step can hide a missing second one. Do not promote
  // incidental matches just because the other requested tool is missing.
  if (firstAvailable && (winners.size < 2 || [...winners].every(id => DIRECTORY_ID_SET.has(id)))) return scoped;
  const liveMatches = scoped.liveMatches.filter(t => winners.has(t.id));
  if (!liveMatches.length) return { ...scoped, liveMatches, boundary: full.boundary ?? NO_TOOL };
  return { ...scoped, liveMatches, partial: true };
}

function buildFindToolPayload(input, origin, focused, audit) {
  // Interpret steps and hints inside the same masked window used by the ranker.
  const query = searchFilenames(input.slice(0, 512), input.length > 512);
  const result = findInEdition(input, query, focused);
  const liveMatches = Array.isArray(result.liveMatches) ? result.liveMatches : [];
  const totalLive = Number.isFinite(result.totalLive) ? result.totalLive : LIVE_TOOLS.length;
  const totalCatalog = Number.isFinite(result.totalCatalog) ? result.totalCatalog : CATALOG_LIST.length;
  const drawerLink = focused ? origin + "/claude/home" + audit : origin + "/" + audit + "#drawer";

  // A job no tool can finish, such as PDF to Word. readyNow stays empty so a
  // model cannot present a loosely related tool as the answer.
  // Nothing matching at all, such as one unknown word, is no clear match too.
  const boundary = result.boundary ?? (liveMatches.length ? undefined : NO_TOOL);
  const unclear = boundary?.id === NO_TOOL.id;
  const served = LIVE_TOOLS.filter(t => !focused || DIRECTORY_ID_SET.has(t.id));
  const rawInstead = boundary ? served.filter(t => unclear || boundary.instead.includes(t.id)) : [];
  const instead = rawInstead.length > MAX_INSTEAD_ITEMS
    ? featuredBrowseSlice(rawInstead, focused).slice(0, MAX_INSTEAD_ITEMS)
    : rawInstead;
  const browseAll = !boundary && liveMatches.length === totalLive && liveMatches.length > MAX_FULL_BROWSE;
  const shownMatches = browseAll
    ? featuredBrowseSlice(liveMatches, focused)
    : (!boundary && liveMatches.length < totalLive && liveMatches.length > MAX_SEARCH_RESULTS)
      ? liveMatches.slice(0, MAX_SEARCH_RESULTS)
      : liveMatches;
  // Speech to Text covers subtitles, but its panel saves plain text.
  const subtitles = ["transcribe", "add-captions"].includes(shownMatches[0]?.id) && wantsSubtitles(query) && shownMatches.find(t => t.id === "transcribe");
  const truncatedNote = shownMatches.length < liveMatches.length
    ? ` Showing the top ${shownMatches.length} of ${liveMatches.length} matches.`
    : "";

  let note;
  if (unclear) {
    const scopeNote = rawInstead.length > instead.length
      ? ` Showing ${instead.length} of ${totalLive} tools in instead; try a more specific English phrase to search the full catalog.`
      : focused && DIRECTORY_SCOPE
        ? " The tools in instead are all the tools available in this directory."
        : " The tools in instead are everything ToolDrawer makes.";
    note = `${boundary.message}${/[^\x00-\x7f]/.test(query) ? " Search reads English, so try the request in English." : ""}${scopeNote} Open one only if its makes field is the result the user wants. If none is, say ToolDrawer can't do it. Browse tools at ${drawerLink}.`;
  } else if (subtitles) {
    const listed = focused ? LISTED_DIR_NAMES : LISTED_FULL_NAMES;
    const addCaptionsOpen = listed.has("add_captions")
      ? "open add_captions"
      : 'call open_tool with {"tool_id":"add-captions"}';
    const captionLead = shownMatches.some(t => t.id === "add-captions")
      ? `For words shown on the video ${addCaptionsOpen}. `
      : "";
    const multiMatch = shownMatches.length > 1;
    const cliTarget = multiMatch ? "localCli on Speech to Text (transcribe)" : "localCli";
    const panelTarget = multiMatch ? "the Speech to Text panel" : "the panel";
    note = `${captionLead}The Speech to Text panel saves plain text. For an SRT file run ${cliTarget} in a terminal, or use --format vtt for VTT. ${origin}/local-subtitles${audit} shows the steps. Open ${panelTarget} only if plain text is enough.${truncatedNote}`;
  } else if (boundary?.id === "import-subtitles") {
    note = "The hosted panels can't burn an existing SRT or VTT file into a video. Don't open a panel for this request.";
    if (!focused) note += " If a local add_captions tool is available, check its wordsPath input for SRT or VTT support. The subtitles must match the video's timeline.";
  } else if (boundary) {
    // Only the first sentence: a second one about a related tool reads as a way to do the job.
    note = `${boundary.message.split(". ")[0].replace(/\.?$/, ".")} No ToolDrawer tool makes this result, so readyNow is empty. Tell the user ToolDrawer can't do it, and don't open a ToolDrawer tool for this request.${instead.length ? " Each tool in instead makes something else, said in its makes field; mention it only if the user wants that result." : ""} Browse tools at ${drawerLink}.`;
  } else if (browseAll) {
    note = `ToolDrawer has ${totalLive} ready tools (${categoryBreakdown(liveMatches)}). Showing ${shownMatches.length} featured tools. Pass a short task query to find_tool to search all ${totalLive} tools, then open any result with open_tool. Choose files in the panel for local processing.`;
  } else {
    note = `ToolDrawer has ${liveMatches.length === 1 ? "a ready tool" : `${liveMatches.length} ready tools`}${liveMatches.length === totalLive ? ". Pick the one that makes the result the user wants" : " for this"}.${truncatedNote} ${openGuidance(shownMatches, focused)} Choose files in the panel for local processing.`;
  }

  if (result.partial) note = "These matches may cover only part of the request. " + note;
  if (shownMatches[0]?.id === "transcribe" && /\bspeakers?\b/i.test(query)) {
    note = "Speech to Text makes an English transcript without speaker labels. " + note;
  }
  if (!boundary && /\b(?:batch|folders?|director(?:y|ies)|many files|multiple files)\b/i.test(query) &&
      shownMatches.some(tool => LOCAL_CLI_EXAMPLES[tool.id])) note += LOCAL_BATCH_NOTE;

  const payload = {
    query: result.query,
    readyNow: shownMatches.map((tool) => {
      const summary = summarizeLiveTool(tool, origin, focused);
      return tool === subtitles ? { ...summary, localCli: SUBTITLE_CLI } : summary;
    }),
    comingSoon: [],
    totalLive,
    totalCatalog,
    note,
  };
  if (boundary) {
    payload.unsupported = boundary.id;
    // No webUrl or howToOpen: these tools don't do the job, so nothing here invites opening one.
    payload.instead = instead.map((tool) => ({ id: tool.id, name: tool.name, mcpToolName: tool.mcpToolName, makes: toolResults[tool.id] ?? tool.tagline }));
  }
  return payload;
}

// The local server and saved prompts use other names for the same tools. Say
// which call works here. Never repeats the caller's text.
function unknownCallMessage(name, focused) {
  const tool = getToolById(name);
  if (focused && DIRECTORY_SCOPE && (!tool || !DIRECTORY_ID_SET.has(tool.id)))
    return "Unknown tool. Call find_tool to search this directory.";
  if (name === localBatch.call.name) return `Unknown tool. ${name} is on the local server only, in tooldrawer ${BATCH_SINCE} or later. To process many files in a terminal, run ${localBatch.cliCommand}`;
  if (!tool) return `Unknown tool. ${retiredTool(name)?.message ?? "Call tools/list for the tool names."}`;
  return `Unknown tool. On this server the call is ${tool.mcpToolName}.${tool.id === "voice" ? "" : " " + fileHelp(tool)}`;
}

function fileHelp(tool) {
  const localCli = LOCAL_CLI_EXAMPLES[tool.id];
  return "It takes no file path: the user picks the file in its panel." + (localCli ? ` To process a local file in a terminal, run ${localCli}` : "");
}

const panelFileHelp = tool => `open_tool takes only tool_id for ${tool.id}. ${fileHelp(tool)}`;

// What a call does accept, for a caller that sent something else.
function argumentHelp(name, props) {
  const keys = Object.keys(props);
  return keys.length ? `${name} takes only these arguments: ${keys.join(", ")}.` : `${name} takes no arguments. ${fileHelp(getToolById(name))}`;
}
const VOICE_HELP = `voice must be one of ${VOICE_IDS.join(", ")}. Omit it for ${DEFAULT_VOICE}.`;

// open_tool with an ID this server does not serve. Names what to open instead, and never repeats the ID.
function unknownToolPayload(toolId, origin, focused, audit) {
  // Retirement notes can recommend a replacement outside this directory.
  if (focused && DIRECTORY_SCOPE && (getToolById(toolId) || retiredTool(toolId))) {
    return {
      status: "not_found",
      message: "This tool is unavailable here. Call find_tool to search this directory.",
      suggestions: [], comingSoon: [], drawerUrl: origin + "/claude/home" + audit,
    };
  }
  const retired = retiredTool(toolId);
  const near = retired ? LIVE_TOOLS.filter(t => t.id === retired.nearest) : searchCatalog(toolId).liveMatches;
  const scoped = (near.length || retired ? near : LIVE_TOOLS).filter(t => !focused || DIRECTORY_ID_SET.has(t.id));
  const suggestions = scoped.length > MAX_FULL_BROWSE ? featuredBrowseSlice(scoped, focused).slice(0, MAX_SUGGESTIONS) : scoped;
  return {
    status: "not_found",
    message: retired ? `${retired.message} ${retired.nearest ? "Open it only if that result is what the user wants." : "No other ToolDrawer tool makes this result, so tell the user it is not available."}`
      : `${toolId ? "This server has no tool with that ID" : "open_tool needs a tool_id"}. Call open_tool again with one of the suggested IDs, or call find_tool to search.`,
    suggestions: suggestions.map(t => ({ id: t.id, mcpToolName: t.mcpToolName })),
    comingSoon: [],
    drawerUrl: focused ? origin + "/claude/home" + audit : origin + "/" + audit + "#drawer",
  };
}

export async function computeClaudeDomain(mcpUrl) {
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

async function buildUiMeta(origin, pathname, host, focused, search = "") {
  // Claude hashes the exact registered connector URL (including query params
  // such as ?td_probe=audit&td_qa_run=...) to compute and validate ui.domain.
  const mcpUrl = origin + pathname + (host === "claude" ? search : "");
  const meta = {
    prefersBorder: true,
    csp: {
      ...(!focused && { frameDomains: ["https://tooldrawer.app"] }),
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

const fullPanelTools = new Intl.ListFormat("en", { type: "disjunction" }).format(LIVE_TOOLS.map(tool => tool.name));

async function getResourceEntry(origin, pathname, host, focused, search = "") {
  const effectiveSearch = host === "claude" ? search : "";
  const cache = effectiveSearch ? searchResourceMetaCache : resourceMetaCache;
  const key = origin + "\0" + pathname + "\0" + effectiveSearch + "\0" + (host || "");
  const cached = cache.get(key);
  if (cached !== undefined) return cached;

  const resourceMeta = buildResourceMeta(await buildUiMeta(origin, pathname, host, focused, effectiveSearch), host === "openai");
  const metaJson = JSON.stringify(resourceMeta);
  const metaBytes = UTF8_ENCODER.encode(metaJson);
  const uri = focused ? directoryUri : UI_RESOURCE_URI;
  const listResultJson = JSON.stringify({
    resources: [
      {
        uri,
        name: "ToolDrawer Interactive App",
        description: focused
          ? "ToolDrawer Speech to Text. Choose a recording in the panel; processing stays on the device."
          : `Run ${fullPanelTools} on your device.`,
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

const METHOD_NOT_ALLOWED_MCP_INIT = Object.freeze({
  status: 405,
  headers: new Headers({ allow: "POST, OPTIONS", ...CORS_HEADER_OBJ }),
});
const JSON_RPC_OK_INIT = Object.freeze({
  status: 200,
  headers: new Headers({
    "content-type": "application/json",
    "cache-control": "no-store",
    ...CORS_HEADER_OBJ,
  }),
});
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

// A read_aloud draft rides in one tools/call. Model output limits keep a real
// draft far below this, even with every character escaped.
const MCP_MAX_BODY_BYTES = 2 * 1024 * 1024;
const MCP_MAX_BATCH = 50;
const MCP_TOO_LARGE_INIT = Object.freeze({
  status: 413,
  headers: new Headers({ "content-type": "application/json", ...CORS_HEADER_OBJ }),
});
const MCP_UNSUPPORTED_MEDIA_INIT = Object.freeze({
  status: 415,
  headers: new Headers({ "content-type": "application/json", ...CORS_HEADER_OBJ }),
});

function tooLarge() {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } }), MCP_TOO_LARGE_INIT);
}

function unsupportedMedia() {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Unsupported Media Type" } }), MCP_UNSUPPORTED_MEDIA_INIT);
}

function rpcMethodLabel(method) {
  return typeof method === "string" && method.length <= 80 && /^[\w./-]+$/.test(method) ? method : "unknown";
}

// Share only bounded fields with the outer Worker catch. A thrown object
// can be reused across requests or give a different answer on each read.
export const observedRpcErrors = new WeakMap();

function replyCachedLaunch(id, origin, focused, tool, callId, audit) {
  const entry = getDefaultLaunchEntry(origin, focused, tool);
  if (audit) {
    const payload = { ...entry.payload, webUrl: entry.payload.webUrl + audit };
    return jsonRpcOkPayload(id, payload, true, focused, callId);
  }
  if (!callId) {
    return noteToolResult(jsonRpcOkTail(id, entry.tailBytes, PANEL_OFFERED_TAG), TOOL_RESULT_PANEL);
  }
  return noteToolResult(jsonRpcOkRaw(id, entry.prefixWithCall + launchMeta(callId) + "}}", PANEL_OFFERED_TAG), TOOL_RESULT_PANEL);
}

async function handleRpc(msg, origin, pathname, focused, getHostHint, callId, search, imageBeta, env) {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return invalidRequest();
  const { id, method, params } = msg;
  if (msg.jsonrpc !== "2.0" || typeof method !== "string") return invalidRequest();
  const badParams = params !== undefined && (!params || typeof params !== "object" || Array.isArray(params));
  // Only a well-formed message without an id is a notification.
  if (id === undefined) return badParams ? invalidRequest() : new Response(null, CORS_202_INIT);
  // Large integers can round to a different request's id. Clients can send them as strings.
  if (typeof id !== "string" && !(typeof id === "number" && Math.abs(id) <= Number.MAX_SAFE_INTEGER)) return invalidRequest();
  if (badParams) return jsonRpcError(id, -32602, "Expected an object of parameters.");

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
      if (!schema) return jsonRpcError(id, -32602, unknownCallMessage(name, focused));
      const required = schema.required;
      if (required) {
        for (let i = 0; i < required.length; i++) {
          const key = required[i];
          if (!Object.hasOwn(args, key)) {
            // Without a script, the empty voice panel is the way forward.
            if (name === "read_aloud" && toolMap.has("open_tool"))
              return jsonRpcError(id, -32602, "read_aloud requires text. Pass the words to speak, or call open_tool with tool_id voice to open an empty Text to Speech panel.");
            if (name === "open_tool" && key === "tool_id") {
              const ids = focused ? directoryIds : LIVE_TOOLS.map((t) => t.id);
              if (ids.length <= MAX_FULL_BROWSE) {
                return jsonRpcError(id, -32602, `open_tool requires tool_id: home, ${ids.join(", ")}.`);
              }
            }
            return jsonRpcError(id, -32602, `${name} requires ${key}: ${schema.properties[key].description}`);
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
          if (name === "open_tool" && typeof args.tool_id === "string") {
            const tool = getToolById(args.tool_id.trim().toLowerCase());
            const direct = tool && toolMap.get(tool.mcpToolName);
            if (direct && !Object.keys(direct.inputSchema.properties).length)
              return jsonRpcError(id, -32602, panelFileHelp(tool), "unsupported_key");
          }
          return jsonRpcError(id, -32602, argumentHelp(name, props));
        }
        argCount++;
        if (typeof args[key] !== "string") return jsonRpcError(id, -32602, `${key} must be a string.`);
      }

      // A browser opened from a card cannot inherit request headers. Match the
      // ticket's validated run without changing the registered resource URL.
      const run = auditRun(env);
      const audit = env?.PROBE === "audit"
        ? "?td_probe=audit" + (run ? "&td_qa_run=" + run : "")
        : handoffQuery(search);
      const drawerToolEntry = DRAWER_TOOL_MAP.get(name);
      if (drawerToolEntry) {
        if (argCount === 0 || !args.text) {
          return replyCachedLaunch(id, origin, focused, drawerToolEntry, callId, audit);
        }
        return jsonRpcOkPayload(id, panelPayload(drawerToolEntry, args, origin, focused, audit), true, focused, callId);
      }

      if (name === "read_aloud") {
        if (!normalizeVoice(args.voice)) return jsonRpcError(id, -32602, VOICE_HELP);
        return jsonRpcOkPayload(id, panelPayload(VOICE_TOOL, args, origin, focused, audit), true, focused, callId);
      }

      // transcribe_audio declares no inputs, so any argument was rejected above.
      if (name === "transcribe_audio") return replyCachedLaunch(id, origin, focused, TRANSCRIBE_TOOL, callId, audit);

      if (name === "find_tool") {
        const input = typeof args.query === "string" ? args.query : "";
        // Preserve the original 512-character window and the ranker's truncation flag.
        const query = input.length > 512 ? input : input.trim();
        const cached = !query.slice(0, 512).trim() && getFindAllCached(origin, focused);
        if (cached && !audit) return noteToolResult(jsonRpcOkTail(id, cached.tailBytes, cached.tagValue), TOOL_RESULT_DATA);
        const note = !cached && imageBeta && imageBetaNote(query, origin, imageBeta.audit);
        if (note) {
          return jsonRpcOkPayload(id, {
            query: "generate image", readyNow: [], comingSoon: [], unsupported: NO_TOOL.id,
            totalLive: LIVE_TOOLS.length, totalCatalog: CATALOG_LIST.length, note,
          }, false, focused, callId);
        }
        const payload = cached ? cached.tagValue.structuredContent : buildFindToolPayload(query, origin, focused, audit);
        // Both browse and search reuse cached tool summaries across clients.
        const result = audit ? { ...payload, readyNow: payload.readyNow.map(t => ({ ...t, webUrl: t.webUrl + audit })) } : payload;
        return jsonRpcOkPayload(id, result, false, focused, callId);
      }

      if (name === "open_tool") {
        const normalizedId = args.tool_id.trim().toLowerCase();
        if (normalizedId === "home") {
          if (argCount !== 1) return jsonRpcError(id, -32602, "Home accepts only tool_id.", "unsupported_key");
          return replyCachedLaunch(id, origin, focused, HOME_TOOL, callId, audit);
        }
        const tool = getToolById(normalizedId);
        // An ID this server does not serve opens no panel.
        const direct = tool && toolMap.get(tool.mcpToolName);
        if (!direct) return jsonRpcOkPayload(id, unknownToolPayload(normalizedId, origin, focused, audit), false, focused, callId);
        if (argCount === 1) return replyCachedLaunch(id, origin, focused, tool, callId, audit);
        const inputs = direct.inputSchema.properties;
        if (Object.keys(props).some((key) => key !== "tool_id" && Object.hasOwn(args, key) && !Object.hasOwn(inputs, key)))
          return jsonRpcError(id, -32602, panelFileHelp(tool), "unsupported_key");
        if (!normalizeVoice(args.voice)) return jsonRpcError(id, -32602, VOICE_HELP);
        return jsonRpcOkPayload(id, panelPayload(tool, args, origin, focused, audit), true, focused, callId);
      }

      return jsonRpcError(id, -32602, `Unknown tool: ${name}`);
    }

    case "resources/templates/list":
      return jsonRpcOkTail(id, TEMPLATES_LIST_TAIL_BYTES);

    case "skills/list":
      return jsonRpcOkRaw(id, JSON.stringify(skillList));

    case "skills/get": {
      const entry = skillByUri.get(params?.uri);
      if (!entry) return jsonRpcError(id, -32602, "Unknown skill. Call skills/list for the URIs.");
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
        return jsonRpcError(id, -32602, "Unknown resource. Call resources/list for the current URI.");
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
      return jsonRpcError(id, -32601, `Method not found: ${rpcMethodLabel(method)}`);
  }
}

// Answers /mcp and /mcp/claude. asked is the path as the caller wrote it.
export async function mcpResponse(request, env, ctx, url, asked) {
  const { pathname } = url;
  const { method } = request;
  if (method === "POST") {
    const origin = url.origin;
    let cachedHostHint;
    const getHostHint = () => (cachedHostHint === undefined ? (cachedHostHint = resourceHost(request)) : cachedHostHint);
    const metricsOn = env?.MCP_METRICS === "on" && env.PROBE !== "smoke";
    if (!isJsonContentType(request.headers.get("content-type"))) return unsupportedMedia();
    if (contentLengthExceeds(request.headers.get("content-length"), MCP_MAX_BODY_BYTES)) return tooLarge();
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
    const batch = Array.isArray(body);
    if (batch && (body.length === 0 || body.length > MCP_MAX_BATCH)) {
      const response = invalidRequest();
      if (metricsOn) observeRpc(env, request, body, response, 0, getHostHint(), true);
      return response;
    }
    const focused = pathname === "/mcp/claude";
    const analytics = env?.MCP_POSTHOG === "on"
      ? await mcpAnalytics(env, ctx, request, body, focused ? directoryTools : TOOLS, SERVER_INFO, getHostHint())
      : undefined;
    const imageBeta = !focused && env?.FLUX_BETA === "1" ? { audit: env.PROBE === "audit" || url.searchParams.get("td_probe") === "audit" } : null;
    async function measured(message) {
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
        response = env?.[DEV_FAULT]?.(message) ?? await handleRpc(message, origin, asked, focused, getHostHint, ref, url.search, imageBeta, env);
        return response;
      } catch (err) {
        if (metricsOn || analytics) {
          thrown = drawerDiagnostic(err);
          observedRpcErrors.set(request, thrown);
        }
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
      if (!batch) return await measured(body);
      const chunks = [];
      let totalBytes = 2; // '[' and ']'
      for (let i = 0; i < body.length; i++) {
        const r = await measured(body[i]);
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
    return new Response(`Method Not Allowed (use POST ${pathname})`, METHOD_NOT_ALLOWED_MCP_INIT);
  }
  if (method === "DELETE") {
    return new Response(null, CORS_204_INIT);
  }
  return new Response("Not Found", CORS_404_INIT);
}
