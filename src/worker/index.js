import { UI_HTML, UI_HASH, STANDALONE_HTML } from "./html.generated.js";
import {
  injectAppRouteMeta,
  renderDocsPage,
  renderPrivacyPage,
  renderTermsPage,
} from "./pages.js";
import { renderLandingPage } from "./landing.js";
import { BRAND, TOOLS_CATALOG, searchCatalog, getToolById } from "./catalog.js";

const UI_RESOURCE_URI = `ui://tooldrawer/app-${UI_HASH}.html`;
const RESOURCE_MIME_TYPE = "text/html;profile=mcp-app";
const SERVER_INFO = {
  name: "tooldrawer",
  version: "0.4.0",
};

const CSP_CONFIG = {
  connectDomains: [
    "https://models.tooldrawer.app",
    "https://huggingface.co",
    "https://*.huggingface.co",
    "https://*.hf.co",
    "https://*.xethub.hf.co",
    "https://cdn.jsdelivr.net",
  ],
  resourceDomains: [
    "https://models.tooldrawer.app",
    "https://cdn.jsdelivr.net",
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
};

const KOKORO_VOICES = ["af_heart", "af_bella", "af_nova", "af_sky", "am_michael", "am_adam", "bf_emma", "bm_george"];
const DEFAULT_VOICE = "af_heart";

const TOOLS = [
  {
    name: "read_aloud",
    title: "Read Aloud (Kokoro Voice)",
    description:
      "Opens ToolDrawer's local Kokoro-82M natural voice reader inside chat to read any draft, email, article, or text aloud 100% on the user's device with zero server upload or API cost.",
    annotations: { ...TOOL_ANNOTATIONS },
    inputSchema: {
      type: "object",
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
    title: "Transcribe Audio File (Local)",
    description:
      "Opens ToolDrawer's private on-device audio transcriber (Moonshine-Tiny) inside chat so the user can drop an MP3, M4A, WAV, or video clip, or record from their microphone, and transcribe it 100% locally with zero file uploads.",
    annotations: { ...TOOL_ANNOTATIONS },
    inputSchema: {
      type: "object",
      properties: {
        hint: {
          type: "string",
          description: "Optional short note about what the user wants to do with the transcript.",
        },
      },
    },
    _meta: { ...UI_TOOL_META },
  },
  {
    name: "find_tool",
    title: "Find a Local Tool in ToolDrawer",
    description:
      "Searches ToolDrawer's catalog of free, zero-upload local AI tools so you can check whether ToolDrawer has a tool for what the user wants to do (for example reading text aloud, transcribing audio, removing backgrounds, OCR, or scrubbing private info). Call this whenever the user asks what ToolDrawer can do or whether it has a tool for a specific task.",
    annotations: { ...TOOL_ANNOTATIONS },
    inputSchema: {
      type: "object",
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
      "Opens any ready ToolDrawer local AI tool inside chat by tool_id (for example 'voice' or 'transcribe'). Runs 100% on the user's device with zero uploads.",
    annotations: { ...TOOL_ANNOTATIONS },
    inputSchema: {
      type: "object",
      properties: {
        tool_id: {
          type: "string",
          description: "Tool ID from find_tool (e.g. 'voice' or 'transcribe').",
        },
        text: {
          type: "string",
          description: "Optional text already in chat for Voice, Audiobook, or Redact. Pick private files in the local panel.",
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

const VOICE_NAME_ALIASES = {
  heart: "af_heart",
  bella: "af_bella",
  nova: "af_nova",
  sky: "af_sky",
  michael: "am_michael",
  adam: "am_adam",
  emma: "bf_emma",
  george: "bm_george",
};

function normalizeVoice(voice) {
  if (typeof voice !== "string") return DEFAULT_VOICE;
  const key = voice.trim().toLowerCase();
  if (!key) return DEFAULT_VOICE;
  if (KOKORO_VOICES.includes(key)) return key;
  const alias = VOICE_NAME_ALIASES[key] || VOICE_NAME_ALIASES[key.replace(/^[ab][fm]_/, "")];
  return alias || DEFAULT_VOICE;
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
    ...(withUi ? { _meta: { ...UI_TOOL_META } } : {}),
  };
}

function buildLiveToolResult(tool, args, origin) {
  if (tool.id === "voice") {
    const text = typeof args.text === "string" ? args.text : "";
    const voice = normalizeVoice(args.voice);
    return textResult(
      {
        tab: "voice",
        text,
        voice,
        webUrl: buildVoiceWebUrl(origin, text, voice),
        note: "Opened ToolDrawer Kokoro Voice Reader locally on the user's device. If your host does not render interactive MCP Apps, share the direct webUrl with the user so they can open it in one click.",
      },
      true
    );
  }

  if (tool.id === "transcribe") {
    return textResult(
      {
        tab: "transcribe",
        hint: typeof args.hint === "string" ? args.hint : "",
        webUrl: new URL("/transcribe", origin).toString(),
        note: "Opened ToolDrawer local Audio Transcriber. Ask the user to drop an audio file or record from their mic, then click Send to Chat when finished. If your host does not render interactive MCP Apps, share the direct webUrl with the user so they can open it in one click.",
      },
      true
    );
  }

  const payload = { tab: tool.id, webUrl: toolWebUrl(tool, origin) };
  if (typeof args.text === "string" && args.text) payload.text = args.text;
  if (typeof args.hint === "string" && args.hint) payload.hint = args.hint;
  payload.note = `Opened ToolDrawer ${tool.name || tool.id} locally on the user's device with zero uploads. If your host does not render interactive MCP Apps, share the direct webUrl with the user so they can open it in one click.`;
  return textResult(payload, true);
}

function buildFindToolResult(args, origin) {
  const query = typeof args.query === "string" ? args.query.trim() : "";
  const result = searchCatalog(query) || {};
  const liveMatches = Array.isArray(result.liveMatches) ? result.liveMatches : [];
  const upcomingMatches = Array.isArray(result.upcomingMatches) ? result.upcomingMatches : [];
  const totalLive = Number.isFinite(result.totalLive) ? result.totalLive : liveCatalogTools().length;
  const totalCatalog = Number.isFinite(result.totalCatalog) ? result.totalCatalog : catalogList().length;

  let note;
  if (liveMatches.length > 0) {
    note = `ToolDrawer has ${liveMatches.length === 1 ? "a ready tool" : `${liveMatches.length} ready tools`} for this. Open one with open_tool (or its flagship tool), or share the webUrl. Everything runs 100% on the user's device with zero uploads.`;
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

function isOpenAIRequest(request) {
  const ua = (request.headers.get("user-agent") || "").toLowerCase();
  return ua.includes("openai") || ua.includes("chatgpt");
}

async function buildUiMeta(request) {
  const origin = new URL(request.url).origin;
  const mcpUrl = new URL("/mcp", request.url).toString();
  const isOpenAI = isOpenAIRequest(request);
  const meta = {
    prefersBorder: true,
    csp: {
      connectDomains: [...CSP_CONFIG.connectDomains, origin],
      resourceDomains: [...CSP_CONFIG.resourceDomains, origin],
    },
    permissions: {
      microphone: {},
      clipboardWrite: {},
    },
  };
  if (!isOpenAI) {
    meta.domain = await computeClaudeDomain(mcpUrl);
  }
  return meta;
}

function buildResourceMeta(uiMeta, isOpenAI) {
  return {
    ui: uiMeta,
    ...(isOpenAI
      ? {
          "openai/widgetCSP": {
            connect_domains: uiMeta.csp.connectDomains,
            resource_domains: uiMeta.csp.resourceDomains,
          },
        }
      : {}),
  };
}

function buildVoiceWebUrl(origin, text, voice) {
  const target = new URL("/voice", origin);
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (trimmed && trimmed.length <= 1200) {
    target.searchParams.set("text", trimmed);
  }
  if (typeof voice === "string" && voice && voice !== "af_heart") {
    target.searchParams.set("voice", voice);
  }
  return target.toString();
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
    "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
    "access-control-allow-headers":
      "content-type, accept, authorization, mcp-session-id, mcp-protocol-version",
    "access-control-expose-headers": "mcp-session-id",
  };
}

function jsonRpcOk(id, result) {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...corsHeaders(),
    },
  });
}

function jsonRpcError(id, code, message) {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }), {
    status: 200,
    headers: { "content-type": "application/json", ...corsHeaders() },
  });
}

async function handleRpc(msg, request) {
  const { id, method, params } = msg;
  if (id === undefined || id === null) {
    return new Response(null, { status: 202, headers: corsHeaders() });
  }

  const origin = new URL(request.url).origin;
  const isOpenAI = isOpenAIRequest(request);
  const uiMeta = await buildUiMeta(request);
  const resourceMeta = buildResourceMeta(uiMeta, isOpenAI);

  switch (method) {
    case "initialize":
      return jsonRpcOk(id, {
        protocolVersion: params?.protocolVersion || "2025-06-18",
        capabilities: {
          tools: { listChanged: true },
          resources: { listChanged: true },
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
      return jsonRpcOk(id, { tools: TOOLS });

    case "tools/call": {
      const name = params?.name;
      const args = params?.arguments || {};

      if (name === "read_aloud") {
        return jsonRpcOk(id, buildLiveToolResult({ id: "voice" }, args, origin));
      }

      if (name === "transcribe_audio") {
        return jsonRpcOk(id, buildLiveToolResult({ id: "transcribe" }, args, origin));
      }

      if (name === "find_tool") {
        return jsonRpcOk(id, buildFindToolResult(args, origin));
      }

      if (name === "open_tool") {
        return jsonRpcOk(id, buildOpenToolResult(args, origin));
      }

      return jsonRpcError(id, -32602, `Unknown tool: ${name}`);
    }

    case "resources/list":
      return jsonRpcOk(id, {
        resources: [
          {
            uri: UI_RESOURCE_URI,
            name: "ToolDrawer Interactive App",
            description: "ToolDrawer's local on-device MCP App (Kokoro Voice, Audio Transcriber, and every ready tool in the drawer).",
            mimeType: RESOURCE_MIME_TYPE,
            _meta: resourceMeta,
          },
        ],
      });

    case "resources/read": {
      if (!isSupportedUiUri(params?.uri)) {
        return jsonRpcError(id, -32602, `Unknown resource: ${params?.uri}`);
      }
      return jsonRpcOk(id, {
        contents: [
          {
            uri: params.uri,
            mimeType: RESOURCE_MIME_TYPE,
            text: UI_HTML,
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

function buildLlmsTxt(origin) {
  const live = liveCatalogTools();
  const upcoming = catalogList().filter((tool) => tool && tool.status === "soon");
  const liveLines = live.length
    ? live
        .map(
          (tool) =>
            `- ${tool.id}: ${tool.fullName || tool.name}${tool.model ? ` (${tool.model}${tool.size ? `, ${tool.size}` : ""})` : ""}. ${tool.tagline || ""} ${toolWebUrl(tool, origin)}`.trimEnd()
        )
        .join("\n")
    : "- voice, transcribe";
  const upcomingLines = upcoming.length
    ? upcoming.map((tool) => `- ${tool.id}: ${tool.fullName || tool.name}. ${tool.tagline || ""}`.trimEnd()).join("\n")
    : "- More local tools are on the way.";

  return `# ToolDrawer

> ${brandSlogan()}

> Free, open-source local AI tools that run 100% on your own device inside Claude, ChatGPT, or any modern browser. Zero uploads, zero sign-up, zero API keys. Your AI chat is the brain; ToolDrawer gives it hands that work on your own hardware.

## MCP Connector URL
- ${origin}/mcp

## MCP Tools
- read_aloud: Natural voice reader powered by Kokoro-82M (~92 MB on CPU or 326 MB on WebGPU, cached once in browser). Read-only, 100% on-device.
- transcribe_audio: Private audio file and microphone transcriber powered by Moonshine-Tiny (~50 MB, cached once in browser). Supports MP3, M4A, WAV, OGG, WebM, MP4. Read-only, 100% on-device.
- find_tool: Searches the ToolDrawer catalog so an assistant can answer "Does ToolDrawer have a tool for X?". Returns ready tools and tools coming soon. Pure text, no UI.
- open_tool: Opens any ready ToolDrawer tool inside chat by tool_id (for example voice or transcribe), with a one-click webUrl fallback.

## Ready Now
${liveLines}

## Coming Soon
${upcomingLines}

## Web Routes
- Home: ${origin}/
- Kokoro Voice: ${origin}/voice
- Audio Transcriber: ${origin}/transcribe
- Documentation: ${origin}/docs
- Privacy Policy: ${origin}/privacy
- Terms of Use: ${origin}/terms
`;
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
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === "www.tooldrawer.app") {
      url.hostname = "tooldrawer.app";
      return Response.redirect(url.toString(), 308);
    }
    const isReadMethod = request.method === "GET" || request.method === "HEAD";

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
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

    if (url.pathname === "/" && isReadMethod) {
      return htmlResponse(request.method, renderLandingPage(url.origin), "public, max-age=300");
    }

    if (liveCatalogTools().some(tool => tool.path === url.pathname) && isReadMethod) {
      return htmlResponse(
        request.method,
        injectAppRouteMeta(STANDALONE_HTML, url.pathname, url.origin),
        "no-store",
        // Enable threaded WASM on the site. MCP HTML inherits host isolation.
        {
          "cross-origin-opener-policy": "same-origin",
          "cross-origin-embedder-policy": "require-corp",
        }
      );
    }

    if (url.pathname === "/docs" && isReadMethod) {
      return htmlResponse(request.method, renderDocsPage(url.origin), "public, max-age=300");
    }

    if (url.pathname === "/privacy" && isReadMethod) {
      return htmlResponse(request.method, renderPrivacyPage(url.origin), "public, max-age=300");
    }

    if (url.pathname === "/terms" && isReadMethod) {
      return htmlResponse(request.method, renderTermsPage(url.origin), "public, max-age=300");
    }

    if (url.pathname === "/llms.txt" && isReadMethod) {
      return new Response(request.method === "HEAD" ? null : buildLlmsTxt(url.origin), {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8", ...corsHeaders() },
      });
    }

    if (url.pathname === "/health" && isReadMethod) {
      const mcpUrl = new URL("/mcp", request.url).toString();
      const payload = JSON.stringify({
        ok: true,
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
        routes: ["/", "/voice", "/transcribe", "/docs", "/privacy", "/terms", "/llms.txt", "/health", "/mcp"],
      });
      return new Response(request.method === "HEAD" ? null : payload, {
        status: 200,
        headers: { "content-type": "application/json", ...corsHeaders() },
      });
    }

    if (url.pathname === "/mcp") {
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
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonRpcError(null, -32700, "Parse error");
        }
        if (Array.isArray(body)) {
          const results = [];
          for (const item of body) {
            const r = await handleRpc(item, request);
            if (r.status === 200) results.push(await r.json());
          }
          return new Response(JSON.stringify(results), {
            status: 200,
            headers: { "content-type": "application/json", ...corsHeaders() },
          });
        }
        return handleRpc(body, request);
      }
    }

    return new Response("Not Found", { status: 404, headers: corsHeaders() });
  },
};
