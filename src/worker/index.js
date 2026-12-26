import { imageGenerator } from "../tools/image-generator-meta.js";
// The Worker's entry: the website, the files agents read to find us, and the collector routes.
// mcp.js answers /mcp and /mcp/claude.
import { localEvents } from "./local-events.js";
import { validQaRun } from "../telemetry/qa-run.js";
import { sample } from "./sample.js";
import { homepage, stylePage } from "./site.js";
import { videoRuntime, VIDEO_RUNTIME_PATH } from "./video-runtime.js";
import { collect, flushPipelineCounts, flushUpstreamTiming, upstreamWaitsPending, observeDiscovery, observeServerError, observeServerResponse, pipelineCountsPending, serverRoute, timeUpstream } from "./observability.js";
import { directoryIds } from "../edition.js";
import { HOSTED_MCP_URL, LOCAL_CLI_EXAMPLES, LOCAL_MCP_COMMAND } from "../connectors.js";
import { APP_BUILD, ENGINE_PATH, DIRECTORY_HASH, DIRECTORY_HTML_JSON, STANDALONE_HTML, STATIC_ASSETS, VIDEO_LIBRARIES } from "./html.generated.js";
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
import { websiteFacts } from "../website.js";
import { websiteCatalog } from "./site-tools.js";
import { renderToolsPage } from "./tools-page.js";
import { BRAND } from "./catalog.js";
import { CLI_SINCE, localBatch, localRecipes, agentIndexBytes, fullReferenceBytes, agentLinks, toolMarkdownBytes, taskMarkdown, cardResponse } from "./discovery.js";
import { installMarkdown } from "./install-md.js";
import { connectingIp, limited, limitHeaders } from "./rate-limit.js";
import { acceptsBrotli, prefersMarkdown } from "./accept.js";
import { examples } from "../examples.js";
import { SEARCH_PAGES, SEARCH_PAGE_BY_PATH } from "../search-pages.js";
import { guides } from "../guides.js";
import { BASE_SECURITY_HEADERS, SITE_HTML_SECURITY_HEADERS } from "./security-headers.js";
import { bytesEtag, cachedPage, etagMatches } from "./etag.js";
import MODEL_FILES from "../tools/model-files.json" with { type: "json" };
import { buildStatus, createMirrorCheck, manifestSha, mirrorProbePath, modelSummaries } from "./status.js";
import { CATALOG_LIST, LIVE_TOOLS, UTF8_ENCODER, MAX_ORIGINS, boundedSet, resourceHost, CORS_HEADER_OBJ, CORS_204_INIT, CORS_404_INIT } from "./shared.js";
import { SERVER_INFO, VIDEO_CONNECT_DOMAIN, CSP_CONFIG, TOOLS, directoryTools, TOOLS_BY_NAME, summarizeLiveTool, computeClaudeDomain, observedRpcErrors, mcpResponse } from "./mcp.js";

const LIVE_TOOL_BY_PATH = new Map(LIVE_TOOLS.map(tool => [tool.path, tool]));
const LIVE_TOOL_BY_MD_PATH = new Map(LIVE_TOOLS.map(tool => [tool.path + ".md", tool]));

const healthCache = new Map();
const robotsCache = new Map();
const sitemapCache = new Map();
const toolsJsonCache = new Map();
const homeHtmlCache = new Map();
const staticPageCache = new Map();
const installHtmlProdCache = new Map();
const installHtmlTestCache = new WeakMap();
const staticAssetProdCache = new Map();
const staticAssetTestCache = new WeakMap();
const STATIC_BYTE_CACHE_MAX = 65536;
const STATIC_ASSET_TOO_LARGE = Symbol("too-large");
const toolHtmlCache = new Map();
const mdInitCache = new Map();

function assetReleaseKey(env) {
  const rel = typeof env?.RELEASE_SHA === "string" ? env.RELEASE_SHA.trim() : "";
  return rel && rel !== "local" ? rel : "";
}

function isWorkersRuntime() {
  return typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";
}

function isNativeAssetsBinding(assets) {
  const proto = assets && typeof assets === "object" ? Object.getPrototypeOf(assets) : null;
  return proto !== null && proto !== Object.prototype;
}

// Isolate cached asset bytes by deployment release in Cloudflare Workers (where
// env.ASSETS is a native Fetcher binding that may be wrapped per request) and by
// both binding identity and release in local/test environments. Workers-runtime
// unit tests should use plain object mocks ({ fetch }) or unique RELEASE_SHA
// values. Unhashed assets (such as /install.html) stay uncached in local
// `wrangler dev` so disk edits show up immediately without restarting the server.
function getAssetCacheBucket(env, assets, prodMap, testWeakMap, { create = false, unhashed = false } = {}) {
  if (!assets || typeof assets.fetch !== "function") return null;
  const release = assetReleaseKey(env);
  if (isWorkersRuntime()) {
    if (!release) {
      if (unhashed) return null;
    } else if (isNativeAssetsBinding(assets)) {
      return { map: prodMap, prefix: release + "\0" };
    }
  }
  let map = testWeakMap.get(assets);
  if (map === undefined) {
    if (!create) return null;
    map = new Map();
    testWeakMap.set(assets, map);
  }
  return { map, prefix: (release || "local") + "\0" };
}

// Overwriting an existing key at capacity must not evict an unrelated live entry.
function cacheSet(map, key, value, max = MAX_ORIGINS) {
  if (map.has(key)) {
    map.set(key, value);
    return value;
  }
  return boundedSet(map, key, value, max);
}

function discardBody(response) {
  try {
    response?.body?.cancel?.().catch?.(() => {});
  } catch {
    /* Body may already be locked or disturbed. */
  }
}

let cachedDirectoryHtmlBytes = null;

function getDirectoryHtmlBytes() {
  return cachedDirectoryHtmlBytes ?? (cachedDirectoryHtmlBytes = UTF8_ENCODER.encode(JSON.parse(DIRECTORY_HTML_JSON)));
}

const CHALLENGE_HEADERS = new Headers({
  "content-type": "text/plain; charset=utf-8",
  "cache-control": "no-store",
  ...BASE_SECURITY_HEADERS,
});
const CHALLENGE_200_INIT = Object.freeze({ status: 200, headers: CHALLENGE_HEADERS });
const CHALLENGE_404_INIT = Object.freeze({ status: 404, headers: CHALLENGE_HEADERS });
const GLAMA_CLAIM_HEADERS = new Headers({
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  ...BASE_SECURITY_HEADERS,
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

const SEARCH_PAGE_PATHS = SEARCH_PAGES.map(page => page.path);
const WEBSITE_TOOL_IDS = new Set(websiteCatalog.map(t => t.id));
const INDEXED_SEARCH_PAGE_PATHS = SEARCH_PAGES.filter(page => WEBSITE_TOOL_IDS.has(page.tool)).map(page => page.path);
// Search engines see the website tools and their task landing pages.
// Bookmarks, the machine catalog and chat panels still use the complete route table.
const sitemapPaths = ["/", ...websiteCatalog.map(t => t.path), ...INDEXED_SEARCH_PAGE_PATHS, "/install", "/support", "/local-model-benchmarks.html", "/local-models.html"];
const publicPaths = ["/", "/tools", ...LIVE_TOOLS.map(tool => tool.path), ...SEARCH_PAGE_PATHS, "/docs", "/install", "/privacy", "/terms"];
const PUBLIC_PATH_SET = new Set([...publicPaths, "/support", "/pro"]);
const CLAUDE_ROUTE_SET = new Set(["home", ...directoryIds].map(id => "/claude/" + id));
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
    ...BASE_SECURITY_HEADERS,
  }),
});
const DISCOVERY_XML_INIT = Object.freeze({
  headers: new Headers({
    "content-type": "application/xml; charset=utf-8",
    "cache-control": "public, max-age=300",
    "access-control-allow-origin": "*",
    ...BASE_SECURITY_HEADERS,
  }),
});
const DISCOVERY_JSON_INIT = Object.freeze({
  headers: new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "public, max-age=300",
    "access-control-allow-origin": "*",
    ...BASE_SECURITY_HEADERS,
  }),
});
// /health carries the live release and build ids: clients must revalidate on
// every check, while matching If-None-Match gets an empty 304.
const HEALTH_JSON_INIT = Object.freeze({
  status: 200,
  headers: new Headers({
    "content-type": "application/json",
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
    ...CORS_HEADER_OBJ,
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
  return Object.freeze({ ...init, headers });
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
for (const path of [imageGenerator.path, ...LIVE_TOOLS.map(tool => tool.path), ...SEARCH_PAGE_PATHS]) {
  TOOL_HTML_INITS.set(path, Object.freeze({
    status: 200,
    headers: new Headers({
      "content-type": "text/html; charset=utf-8",
      "cache-control": BUILD_HTML_CACHE,
      vary: "Accept",
      // The browser-only preview has no Markdown guide or agent catalog entry.
      link: path === imageGenerator.path ? `<https://tooldrawer.app${path}>; rel="canonical"` : agentLinks(path),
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
    "x-robots-tag": "noindex",
    "referrer-policy": "no-referrer",
    "permissions-policy": "camera=(), display-capture=(), geolocation=(), microphone=(), payment=(), usb=(), browsing-topics=()",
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
const staticTypes = { css: "text/css", js: "text/javascript", json: "application/json", svg: "image/svg+xml" };
const staticInit = (type, cacheControl, etag) => {
  const plain = {
    "content-type": staticTypes[type] + "; charset=utf-8",
    "cache-control": cacheControl,
    vary: "Accept-Encoding",
    ...BASE_SECURITY_HEADERS,
    "referrer-policy": "strict-origin-when-cross-origin",
    ...(etag ? { etag } : {}),
  };
  const packed = { ...plain, "cache-control": cacheControl + ", no-transform" };
  return Object.freeze({
    plain: Object.freeze({ headers: new Headers(plain) }),
    // Keep no-transform without relabeling a cached plain fallback as Brotli.
    brotli304: new Headers(packed),
    brotli: Object.freeze({
      encodeBody: "manual",
      headers: new Headers({ ...packed, "content-encoding": "br" }),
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

const hasFluxBeta = STATIC_ASSET_MAP.has("/flux/delivery.js");

async function readCachedStaticAsset(env, assets, path, url, isHead, optional = false) {
  const bucket = getAssetCacheBucket(env, assets, staticAssetProdCache, staticAssetTestCache);
  const cached = bucket ? bucket.map.get(bucket.prefix + path) : undefined;
  if (cached instanceof Uint8Array) return cached;
  if (isHead) {
    let headRes;
    try {
      headRes = await assets.fetch(new Request(new URL(path, url), { method: "HEAD" }));
    } catch (err) {
      if (optional) return null;
      throw err;
    }
    discardBody(headRes);
    return headRes?.status === 200 ? headRes : null;
  }
  let res;
  try {
    res = await assets.fetch(new Request(new URL(path, url), { method: "GET" }));
  } catch (err) {
    if (optional) return null;
    throw err;
  }
  // Internal asset fetches are unconditional and non-Range: refuse partial/empty
  // 2xx statuses (such as 204/206) so truncated bodies can never be sent as 200
  // with immutable/public Cache-Control headers.
  if (res?.status !== 200) {
    discardBody(res);
    return null;
  }
  if (cached === STATIC_ASSET_TOO_LARGE) return res;
  const rawLen = res.headers.get("content-length");
  const len = rawLen !== null && rawLen.trim() !== "" ? Number(rawLen) : NaN;
  if (Number.isFinite(len) && len > STATIC_BYTE_CACHE_MAX) {
    const target = getAssetCacheBucket(env, assets, staticAssetProdCache, staticAssetTestCache, { create: true });
    if (target) cacheSet(target.map, target.prefix + path, STATIC_ASSET_TOO_LARGE, 32);
    return res;
  }
  let bytes;
  try {
    bytes = new Uint8Array(await res.arrayBuffer());
  } catch (err) {
    discardBody(res);
    if (optional) return null;
    throw err;
  }
  const target = getAssetCacheBucket(env, assets, staticAssetProdCache, staticAssetTestCache, { create: true });
  if (target) {
    cacheSet(
      target.map,
      target.prefix + path,
      bytes.byteLength <= STATIC_BYTE_CACHE_MAX ? bytes : STATIC_ASSET_TOO_LARGE,
      32
    );
  }
  return bytes;
}

async function staticAssetResponse(asset, url, request, env, isHead) {
  const search = url.search;
  const v = search.length === 0 ? null : search === asset.exactQuery ? asset.version : url.searchParams.get("v");
  const init = v === asset.version ? asset.immutableInit : v === null ? asset.bareInit : asset.staleInit;
  // Cloudflare rewrites accept-encoding and keeps the browser's own in cf.
  const brotli = acceptsBrotli(request.cf?.clientAcceptEncoding ?? request.headers.get("accept-encoding"));
  if (init !== asset.staleInit && etagMatches(request.headers.get("if-none-match"), asset.etag)) {
    return new Response(null, { status: 304, headers: brotli ? init.brotli304 : init.plain.headers });
  }
  const assets = env?.ASSETS;
  if (!assets || typeof assets.fetch !== "function") return new Response(isHead ? null : "Not Found", CORS_404_INIT);
  if (brotli) {
    const packed = await readCachedStaticAsset(env, assets, asset.file + ".br", url, isHead, true);
    if (packed instanceof Uint8Array) return new Response(isHead ? null : packed, init.brotli);
    if (packed?.status === 200) return new Response(isHead ? null : packed.body, init.brotli);
  }
  const file = await readCachedStaticAsset(env, assets, asset.file, url, isHead, false);
  if (file instanceof Uint8Array) return new Response(isHead ? null : file, init.plain);
  if (file?.status !== 200) return new Response(isHead ? null : "Not Found", CORS_404_INIT);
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
    usage: "Call mcpToolName with inputSchema arguments, or call open_tool with openArgs to open a blank panel. Use webUrl if panels are unavailable. model, size and tagline describe the tool in chat and in the terminal; web gives them for the website where they differ. For headless coding agents with terminal access, run cliCommand or start the local stdio MCP server with localCli.mcpCommand. Use localRecipe.call as example tools/call params only on that local server. Substitute the input and a new output path, then verify the result with localRecipe.check. cliMinVersion is the first tooldrawer version with that command. For many files or several steps, use localCli.batch on this computer. The hosted server has no batch call. Chat arguments reach the server. Files chosen in the panel are processed locally. Only the user can share results.",
    tools: LIVE_TOOLS.map(tool => {
      const cliCommand = LOCAL_CLI_EXAMPLES[tool.id];
      return {
        ...summarizeLiveTool(tool, origin),
        ...(websiteFacts[tool.id] ? { web: websiteFacts[tool.id] } : {}),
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
        inputSchema: TOOLS_BY_NAME.get(tool.mcpToolName).inputSchema,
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

function getHomeHtmlBytes(site, beta) {
  const key = beta ? site + "\0beta" : site;
  return homeHtmlCache.get(key) ?? boundedSet(homeHtmlCache, key, UTF8_ENCODER.encode(homepage(site, beta)));
}

function getStaticPageHtmlBytes(site, pathname, renderFn, beta = false) {
  const key = site + "\0" + pathname + (beta ? "\0beta" : "");
  const cached = staticPageCache.get(key);
  if (cached !== undefined) return cached;
  return boundedSet(staticPageCache, key, UTF8_ENCODER.encode(stylePage(renderFn(site), pathname)), MAX_ORIGINS * 6);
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
          ...BASE_SECURITY_HEADERS,
          link: canonical,
          "x-robots-tag": "noindex",
        }),
      }),
      accept: Object.freeze({
        headers: new Headers({
          "content-type": "text/markdown; charset=utf-8",
          "cache-control": "no-store",
          "access-control-allow-origin": "*",
          ...BASE_SECURITY_HEADERS,
          link: canonical,
          vary: "Accept",
          ...(!sitemapPaths.includes(path) && { "x-robots-tag": "noindex" }),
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
      brand: BRAND.name,
      slogan: BRAND.slogan,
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
    const ip = connectingIp(request);
    const refused = await limited(env?.EVENT_IP_LIMIT || env?.EVENT_LIMIT, "status|" + ip);
    if (refused) {
      return new Response(isHead ? null : JSON.stringify({ ok: false, error: { code: refused === 429 ? "rate_limited" : "unavailable" } }),
        { status: refused, headers: limitHeaders(refused, STATUS_HEADERS) });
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

// Marks our own checks, which get the same routing, validation and rate limits but stay out of the
// adoption numbers. A connector or a link to a discovery document may only let us set the
// address, so GET, HEAD and MCP accept ?td_probe=audit too. An audit can also name its QA run
// (src/telemetry/qa-run.js) by header or with ?td_qa_run=. Any other label is ignored.
function reportingEnv(request, url, env) {
  let probe = request.headers.get("X-ToolDrawer-Probe");
  if (probe !== "smoke" && probe !== "audit") {
    const link = request.method === "GET" || request.method === "HEAD";
    if (!link && url.pathname !== "/mcp" && url.pathname !== "/mcp/claude") return env;
    if (!url.search || url.searchParams.get("td_probe") !== "audit") return env;
    probe = "audit";
  }
  const run = probe === "audit" && [request.headers.get("X-ToolDrawer-QA-Run"), url.searchParams.get("td_qa_run")].find(validQaRun);
  return Object.assign(Object.create(env || null), { PROBE: probe }, run && { PROBE_RUN: run });
}

const worker = {
  // Record a bounded category for an exception on any route, then let it
  // propagate exactly as before. A returned 5xx is recorded too. MCP call
  // failures already recorded by the RPC metrics or mcp-analytics are not
  // counted twice. Reporting never changes the response.
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // The path as asked for. Claude hashes the exact connector address (buildUiMeta in mcp.js).
    const asked = url.pathname;
    // People paste a connector address with a slash at the end. Serve it in place, because a
    // redirected POST would be lost.
    if (asked === "/mcp/" || asked === "/mcp/claude/") {
      url.pathname = asked.slice(0, -1);
      request = new Request(url, request);
    }
    env = reportingEnv(request, url, env);
    let response;
    try {
      response = await route(request, env, ctx, asked);
    } catch (err) {
      try {
        const kind = serverRoute(url.pathname);
        const recorded = kind === "mcp" && !!err && typeof err === "object" && observedRpcErrors.has(err);
        observeServerError(env, ctx, kind, err, 500, "thrown", recorded);
      } catch {
        /* Reporting must never replace the original failure. */
      }
      throw err;
    }
    try {
      if (response.status >= 500) observeServerResponse(env, ctx, serverRoute(url.pathname), response.status);
      if (pipelineCountsPending()) flushPipelineCounts(env, ctx);
      if (upstreamWaitsPending()) flushUpstreamTiming(env);
    } catch {
      /* Reporting must never change the response. */
    }
    return response;
  },
};

async function route(request, env, ctx, asked) {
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
      const bindings = !hasFluxBeta && env?.FLUX_BETA === "1" ? Object.create(env, { FLUX_BETA: { value: "0" } }) : env;
      return mcpResponse(request, bindings, ctx, url, asked);
    }

    if (method === "GET" || method === "HEAD") {
      const isHead = method === "HEAD";

      // Versioned site scripts and styles. Hashed chunks never reach the Worker.
      // The binding alone cannot enable a site built without the generator.
      const beta = hasFluxBeta && env?.FLUX_BETA === "1";
      if (!beta && (pathname.startsWith("/flux/") || pathname === "/art/tools/generate-image.svg" ||
          pathname === "/art/flat/generate-image.svg")) {
        return new Response(isHead ? null : "Not Found", CORS_404_INIT);
      }
      const asset = STATIC_ASSET_MAP.get(pathname);
      if (asset !== undefined) return staticAssetResponse(asset, url, request, env, isHead);

      if (pathname.startsWith(VIDEO_RUNTIME_PATH))
        return videoRuntime(url, request, APP_BUILD, VIDEO_LIBRARIES, req => env?.ASSETS && timeUpstream(env, "asset", "assets", () => env.ASSETS.fetch(req)));

      const site = url.hostname.endsWith(".workers.dev") ? "https://tooldrawer.app" : url.origin;

      switch (pathname) {
        case "/":
          if (prefersMarkdown(request.headers.get("accept"))) {
            if (env?.MCP_METRICS === "on") observeDiscovery(env, "/", method, resourceHost(request), "home");
            return new Response(isHead ? null : agentIndexBytes(site), getMdInit(site, "/", false));
          }
          {
            const bytes = getHomeHtmlBytes(site, beta);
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
          return cachedPage(request, isHead, payload, await bytesEtag(payload), HEALTH_JSON_INIT);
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

        case "/tools": {
          const bytes = getStaticPageHtmlBytes(site, "/tools", origin => renderToolsPage(origin, beta), beta);
          return cachedPage(request, isHead, bytes, await bytesEtag(bytes), UNLISTED_HTML_INIT);
        }

        case "/install.md":
          return new Response(isHead ? null : installMarkdown(site), getMdInit(site, "/install", true));

        case "/install": {
          if (prefersMarkdown(request.headers.get("accept")))
            return new Response(isHead ? null : installMarkdown(site), getMdInit(site, "/install", false));
          const assets = env?.ASSETS;
          const bucket = getAssetCacheBucket(env, assets, installHtmlProdCache, installHtmlTestCache, { unhashed: true });
          let bytes = bucket ? bucket.map.get(bucket.prefix + site) : undefined;
          if (bytes === undefined) {
            const page = assets && typeof assets.fetch === "function"
              ? await timeUpstream(env, "page", "assets", () => assets.fetch(new Request(new URL("/install.html", request.url)))).catch(() => null)
              : null;
            if (page?.status !== 200) {
              discardBody(page);
              return new Response(isHead ? null : `This page did not load. The same steps are at ${site}/install.md`, { status: 503, headers: { "cache-control": "no-store", ...BASE_SECURITY_HEADERS } });
            }
            let text;
            try {
              text = await page.text();
            } catch {
              discardBody(page);
              return new Response(isHead ? null : `This page did not load. The same steps are at ${site}/install.md`, { status: 503, headers: { "cache-control": "no-store", ...BASE_SECURITY_HEADERS } });
            }
            bytes = UTF8_ENCODER.encode(text.replace('href="https://tooldrawer.app/install"', 'href="' + site + '/install"'));
            const target = getAssetCacheBucket(env, assets, installHtmlProdCache, installHtmlTestCache, { create: true, unhashed: true });
            if (target) cacheSet(target.map, target.prefix + site, bytes);
          }
          return cachedPage(request, isHead, bytes, await bytesEtag(bytes), INSTALL_HTML_INIT);
        }

        case "/docs": {
          const bytes = getStaticPageHtmlBytes(site, "/docs", renderDocsPage);
          return cachedPage(request, isHead, bytes, await bytesEtag(bytes), UNLISTED_HTML_INIT);
        }

        case "/pro": {
          const bytes = getStaticPageHtmlBytes(site, "/pro", renderProPage);
          return cachedPage(request, isHead, bytes, await bytesEtag(bytes), UNLISTED_HTML_INIT);
        }

        case "/.well-known/glama.json": {
          const body = glamaClaimBody(env);
          if (body === null) return new Response(isHead ? null : "Not Found", CHALLENGE_404_INIT);
          return new Response(isHead ? null : body, { status: 200, headers: GLAMA_CLAIM_HEADERS });
        }

        case "/support": {
          const bytes = getStaticPageHtmlBytes(site, "/support", renderSupportPage);
          return cachedPage(request, isHead, bytes, await bytesEtag(bytes), HTML_CACHE_300_INIT);
        }

        case "/privacy": {
          const bytes = getStaticPageHtmlBytes(site, "/privacy", renderPrivacyPage);
          return cachedPage(request, isHead, bytes, await bytesEtag(bytes), UNLISTED_HTML_INIT);
        }

        case "/terms": {
          const bytes = getStaticPageHtmlBytes(site, "/terms", renderTermsPage);
          return cachedPage(request, isHead, bytes, await bytesEtag(bytes), UNLISTED_HTML_INIT);
        }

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

      // Only the loopback development relay supplies the pinned model blocks.
      const preview = pathname === imageGenerator.path && url.hostname === "127.0.0.1" &&
        env?.FLUX_DEV === "1" && request.headers.get("x-tooldrawer-flux") === "local";
      const tool = preview || (beta && pathname === imageGenerator.path) ? imageGenerator : LIVE_TOOL_BY_PATH.get(pathname);
      if (tool !== undefined) {
        if (tool !== imageGenerator && prefersMarkdown(request.headers.get("accept"))) {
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

    return new Response("Not Found. See https://tooldrawer.app/llms.txt for pages and calls. MCP server: https://tooldrawer.app/mcp", CORS_404_INIT);
}

export default worker;
