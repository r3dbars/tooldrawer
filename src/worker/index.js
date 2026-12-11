import { UI_HTML, UI_HASH } from "./html.generated.js";

const UI_RESOURCE_URI = `ui://pocketgpu/app-${UI_HASH}.html`;
const LEGACY_UI_URI = "ui://pocketgpu/app.html";
const RESOURCE_MIME_TYPE = "text/html;profile=mcp-app";

const CSP_CONFIG = {
  connectDomains: [
    "https://huggingface.co",
    "https://*.huggingface.co",
    "https://*.hf.co",
    "https://*.xethub.hf.co",
    "https://cdn.jsdelivr.net",
    "https://unpkg.com",
  ],
  resourceDomains: [
    "https://cdn.jsdelivr.net",
    "https://unpkg.com",
    "https://huggingface.co",
    "https://*.huggingface.co",
    "https://*.hf.co",
    "https://*.xethub.hf.co",
  ],
};

const TOOLS = [
  {
    name: "read_aloud",
    title: "Read Aloud (Kokoro Voice)",
    description:
      "Opens Pocket GPU's local Kokoro-82M natural voice reader inside chat to read any draft, email, article, or text aloud 100% on the user's device with zero server upload or API cost.",
    inputSchema: {
      type: "object",
      properties: {
        text: {
          type: "string",
          description: "The text to read aloud using Kokoro voice.",
        },
        voice: {
          type: "string",
          enum: ["af_heart", "af_bella", "af_nova", "af_sky", "am_michael", "am_adam", "bf_emma", "bm_george"],
          description: "Optional voice ID (default: af_heart).",
        },
      },
      required: ["text"],
    },
    _meta: {
      ui: { resourceUri: UI_RESOURCE_URI },
      "ui/resourceUri": UI_RESOURCE_URI,
    },
  },
  {
    name: "transcribe_audio",
    title: "Transcribe Audio File (Local)",
    description:
      "Opens Pocket GPU's private on-device audio transcriber (Moonshine-Tiny) inside chat so the user can drop an MP3, M4A, WAV, or video clip and transcribe it 100% locally with zero file uploads.",
    inputSchema: {
      type: "object",
      properties: {
        hint: {
          type: "string",
          description: "Optional short note about what the user wants to do with the transcript.",
        },
      },
    },
    _meta: {
      ui: { resourceUri: UI_RESOURCE_URI },
      "ui/resourceUri": UI_RESOURCE_URI,
    },
  },
];

async function computeClaudeDomain(mcpUrl) {
  const bytes = new TextEncoder().encode(mcpUrl);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${hex.slice(0, 32)}.claudemcpcontent.com`;
}

async function buildUiMeta(request) {
  const origin = new URL(request.url).origin;
  const mcpUrl = new URL("/mcp", request.url).toString();
  const ua = (request.headers.get("user-agent") || "").toLowerCase();
  const isOpenAI = ua.includes("openai") || ua.includes("chatgpt");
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

  const uiMeta = await buildUiMeta(request);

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
        serverInfo: {
          name: "pocketgpu",
          version: "0.3.0",
        },
      });

    case "ping":
      return jsonRpcOk(id, {});

    case "tools/list":
      return jsonRpcOk(id, { tools: TOOLS });

    case "tools/call": {
      const name = params?.name;
      const args = params?.arguments || {};

      if (name === "read_aloud") {
        return jsonRpcOk(id, {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                tab: "voice",
                text: args.text || "",
                voice: args.voice || "af_heart",
                note: "Opened Pocket GPU Kokoro Voice Reader locally on the user's device.",
              }),
            },
          ],
          _meta: {
            ui: { resourceUri: UI_RESOURCE_URI },
            "ui/resourceUri": UI_RESOURCE_URI,
          },
        });
      }

      if (name === "transcribe_audio") {
        return jsonRpcOk(id, {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                tab: "transcribe",
                hint: args.hint || "",
                note: "Opened Pocket GPU local Audio Transcriber. Ask the user to drop an audio file into the box and click Send to Chat when finished.",
              }),
            },
          ],
          _meta: {
            ui: { resourceUri: UI_RESOURCE_URI },
            "ui/resourceUri": UI_RESOURCE_URI,
          },
        });
      }

      return jsonRpcError(id, -32602, `Unknown tool: ${name}`);
    }

    case "resources/list":
      return jsonRpcOk(id, {
        resources: [
          {
            uri: UI_RESOURCE_URI,
            name: "Pocket GPU Interactive App",
            description: "Local on-device Kokoro Voice & Audio Transcription MCP App.",
            mimeType: RESOURCE_MIME_TYPE,
            _meta: { ui: uiMeta },
          },
        ],
      });

    case "resources/read": {
      if (!params?.uri || !String(params.uri).startsWith("ui://pocketgpu/")) {
        return jsonRpcError(id, -32602, `Unknown resource: ${params?.uri}`);
      }
      return jsonRpcOk(id, {
        contents: [
          {
            uri: params.uri,
            mimeType: RESOURCE_MIME_TYPE,
            text: UI_HTML,
            _meta: { ui: uiMeta },
          },
        ],
      });
    }

    default:
      return jsonRpcError(id, -32601, `Method not found: ${method}`);
  }
}

function buildLlmsTxt(origin) {
  return `# Pocket GPU

> Free, open-source local AI tools that run 100% on your own device inside Claude, ChatGPT, or any modern browser. Zero uploads, zero sign-up, zero API keys.

## MCP Connector URL
- ${origin}/mcp

## Available Tools
- read_aloud: Natural voice reader powered by Kokoro-82M (~92 MB, cached once in browser).
- transcribe_audio: Private audio file transcriber powered by Moonshine-Tiny (~50 MB, cached once in browser). Supports MP3, M4A, WAV, OGG, WebM, MP4.

## Web App
- ${origin}/
`;
}

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (url.pathname === "/" && (request.method === "GET" || request.method === "HEAD")) {
      return new Response(request.method === "HEAD" ? null : UI_HTML, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
        },
      });
    }

    if (url.pathname === "/llms.txt" && request.method === "GET") {
      return new Response(buildLlmsTxt(url.origin), {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8", ...corsHeaders() },
      });
    }

    if (url.pathname === "/health") {
      const mcpUrl = new URL("/mcp", request.url).toString();
      return new Response(
        JSON.stringify({
          ok: true,
          name: "pocketgpu",
          mcpUrl,
          claudeDomain: await computeClaudeDomain(mcpUrl),
          tools: TOOLS.map((t) => t.name),
        }),
        { status: 200, headers: { "content-type": "application/json", ...corsHeaders() } }
      );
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
