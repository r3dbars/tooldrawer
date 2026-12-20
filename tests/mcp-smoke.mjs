import { websiteApps } from "../src/website.js";
import { wordmarkSvg, siteName, iconSvg } from "../src/brand.js";
import { AGENT_COMMANDS, CLI_COMMANDS } from "../src/connectors.js";
import { VERSION } from "../src/version.js";
import { deepStrictEqual } from "node:assert";
import { createHash } from "node:crypto";
import { currentQaRun } from "../scripts/loop/qa-run.mjs";

const RAW_BASE = process.argv[2] || process.env.TOOLDRAWER_URL || "http://127.0.0.1:8787";
const BASE = RAW_BASE.replace(/\/+$/, "");
const ORIGIN = new URL(BASE).origin;
// Smoke traffic writes no product events, but every request still names this
// QA run, so any log line it causes joins this run's output.
const QA_RUN = currentQaRun();

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertNoUnpkg(domains, label) {
  assert(Array.isArray(domains) && domains.length > 0, `${label} must be a non-empty array`);
  for (const domain of domains) {
    assert(
      !String(domain).toLowerCase().includes("unpkg.com"),
      `${label} must not contain unpkg.com (found ${domain})`
    );
  }
}

async function rpcResponse(method, params = {}, id = 1, extraHeaders = {}, path = "/mcp") {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-ToolDrawer-Probe": "smoke",
      "X-ToolDrawer-QA-Run": QA_RUN,
      ...extraHeaders,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  assert(res.ok, `${method} HTTP ${res.status}`);
  return res.json();
}

async function rpc(method, ...args) {
  const data = await rpcResponse(method, ...args);
  assert(!data.error, `${method} RPC error: ${JSON.stringify(data.error)}`);
  return data.result;
}

async function getRoute(pathname) {
  const res = await fetch(`${BASE}${pathname}`, { headers: { "X-ToolDrawer-Probe": "smoke", "X-ToolDrawer-QA-Run": QA_RUN } });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text };
}

// Independent release contract. MCP names, payload tabs and web paths can differ.
const FILE_DRAWERS = [
  { name: "find_source", tab: "find-source", fields: ["mode"] },
  { name: "private_copy", tab: "private-copy" },
  { name: "missing_receipts", tab: "missing-receipts" },
  { name: "blur_faces", tab: "blur-faces" },
  { name: "support_ticket", tab: "support-ticket" },
  { name: "speaker_turns", tab: "speaker-turns" },
  { name: "product_photos", tab: "product-photos" },
  { name: "searchable_pdf", tab: "searchable-pdf" },
  { name: "clean_contacts", tab: "clean-contacts" },
  { name: "translate_subtitles", tab: "translate-subtitles" },
  { name: "edit_audio", tab: "edit-audio", fields: ["mode"] },
  { name: "fill_forms", tab: "fill-forms" },
  { name: "listening_queue", tab: "listening-queue" },
  { name: "find_sound", tab: "find-sound" },
  { name: "redact", tab: "redact", fields: ["text"] },
  { name: "clean_audio", tab: "clean-audio" },
  { name: "cutout", tab: "cutout", fields: ["mode"] },
  { name: "extract", tab: "extract", fields: ["mode"] },
  { name: "spreadsheet", tab: "spreadsheet" },
  { name: "caption", tab: "caption" },
  { name: "audiobook", tab: "audiobook", fields: ["text"] },
  { name: "clip", tab: "clip", fields: ["mode"] },
  { name: "trace", tab: "trace" },
  { name: "erase", tab: "erase" },
  { name: "compare", tab: "compare", fields: ["text", "mode"] },
  { name: "client_check", tab: "client-check", fields: ["text"] },
  { name: "fit_thread", tab: "fit-thread", fields: ["text"] },
  { name: "cluster", tab: "cluster", fields: ["text", "mode"] },
  { name: "attention", tab: "attention" },
  { name: "charts", tab: "charts" },
  { name: "whiteboard", tab: "whiteboard" },
  { name: "takes", tab: "takes" },
  { name: "upscale", tab: "upscale" },
  { name: "dumpling", tab: "dumpling" },
  { name: "depth_pop", tab: "depth-pop" },
  { name: "split_song", tab: "split-song" },
];
// Absorbed calls: unlisted, still callable, and opened by a listed call's mode (src/tools/call-modes.js).
const ALIASES = [
  { name: "clip_proof", tab: "clip-proof", call: "clip", mode: "context" },
  { name: "grab", tab: "grab", call: "cutout", mode: "object" },
  { name: "handwriting", tab: "handwriting", call: "extract", mode: "handwriting" },
  { name: "compare_estimates", tab: "compare-estimates", call: "compare", mode: "estimates" },
  { name: "feedback", tab: "feedback", call: "cluster", mode: "feedback" },
  { name: "find_screenshot", tab: "find-screenshot", call: "find_source", mode: "screenshots" },
  { name: "bleep", tab: "bleep", call: "edit_audio", mode: "mute" },
];
const DRAWERS = [
  { name: "read_aloud", tab: "voice", fields: ["text", "voice"], required: ["text"] },
  { name: "transcribe_audio", tab: "transcribe", fields: [] },
  ...FILE_DRAWERS,
];
const CONTRACTS = [
  ...DRAWERS,
  { name: "find_tool", fields: ["query"] },
  { name: "open_tool", fields: ["tool_id", "text", "voice"], required: ["tool_id"] },
];
const EXPECTED_TOOLS = CONTRACTS.map(({ name }) => name);
const TABS = [...DRAWERS, ...ALIASES].map(({ tab }) => tab);
// Live on the website and in the CLI but on neither hosted endpoint (src/edition.js hostedMcpOmits).
const WEBSITE_ONLY = ["youtube"];
const UI_MIME = "text/html;profile=mcp-app";
const LANDING_MAX_BYTES = 200_000;

function parseToolText(result, label) {
  assert(!result?.isError, `${label} returned a tool error`);
  assert(result?.content?.[0]?.type === "text", `${label} missing text block`);
  const text = result.content[0].text;
  assert(typeof text === "string" && text.length > 0, `${label} returned no text content`);
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`Assertion failed: ${label} text content is not JSON: ${text.slice(0, 200)}`);
  }
  deepStrictEqual(result.structuredContent, payload, `${label} structuredContent must match text`);
  return payload;
}

function assertUiMeta(result, label, uri) {
  assert(result?._meta?.["openai/outputTemplate"] === uri, `${label} missing matching OpenAI template`);
  assert(result?._meta?.ui?.resourceUri === uri, `${label} must reference listed resource ${uri}`);
  assert(result?._meta?.["ui/resourceUri"] === uri, `${label} missing matching _meta["ui/resourceUri"]`);
}

function assertTextOnly(result, label) {
  const meta = result._meta;
  assert(
    !meta?.ui && !meta?.["ui/resourceUri"] && !meta?.["openai/outputTemplate"],
    `${label} must not request a UI iframe`
  );
}

function assertSchema(schema, { name, fields = [], required = [] }) {
  assert(schema?.type === "object", `${name} inputSchema must be an object schema`);
  const properties = schema.properties;
  assert(properties && typeof properties === "object" && !Array.isArray(properties), `${name} missing properties`);
  // File selection belongs in the local UI. Even optional file, URL or blob inputs are unexpected.
  deepStrictEqual(Object.keys(properties).sort(), [...fields].sort(), `${name} input fields`);
  deepStrictEqual(schema.required ?? [], required, `${name} required fields`);
  for (const field of fields) {
    assert(properties[field]?.type === "string", `${name}.${field} must be a string`);
  }
}

console.log(`Running ToolDrawer smoke tests against ${BASE}`);

// 1. Health check
const healthRes = await getRoute("/health");
assert(healthRes.status === 200, `/health returned ${healthRes.status}`);
const health = JSON.parse(healthRes.text);
assert(health.ok === true, "/health ok !== true");
assert(health.name === "tooldrawer", `/health name expected tooldrawer, got ${health.name}`);
deepStrictEqual(health.tools?.slice().sort(), [...EXPECTED_TOOLS].sort(), "/health tools");
// /health lists live website tools: the MCP tabs plus the website-only tools.
deepStrictEqual(health.catalog?.live?.slice().sort(), [...TABS, ...WEBSITE_ONLY].sort(), "/health live catalog");
for (const route of ["/", ...TABS.map(tab => "/" + tab), "/docs", "/privacy", "/terms", "/llms.txt", "/health", "/mcp", "/api/status"]) {
  assert(health.routes?.includes(route), `/health missing route ${route}`);
}
assert(typeof health.slogan === "string" && health.slogan.length > 0, "/health missing slogan");
console.log("Health OK:", health.name, health.version, `"${health.slogan}"`);

// 1b. Status: release, pinned models and reporting switches, never secrets
const statusRes = await getRoute("/api/status");
assert(statusRes.status === 200, `/api/status returned ${statusRes.status}`);
assert(statusRes.headers.get("cache-control") === "no-store", "/api/status must be no-store");
const status = JSON.parse(statusRes.text);
deepStrictEqual(Object.keys(status),
  ["ok", "release", "app_build", "version", "mcp_editions", "tools", "models", "manifest_sha", "metrics", "checks"],
  "/api/status keys");
assert(status.ok === true, "/api/status ok !== true");
assert(status.release === health.release, `/api/status release ${status.release} != /health ${health.release}`);
assert(status.app_build === health.app_build, "/api/status app_build differs from /health");
deepStrictEqual(status.mcp_editions.map(e => e.path), ["/mcp", "/mcp/claude"], "/api/status editions");
assert(status.mcp_editions[0].tools === EXPECTED_TOOLS.length, "/api/status full edition tool count");
assert(status.tools.live === TABS.length + WEBSITE_ONLY.length, "/api/status live tool count");
const pinned = (await import("../src/tools/model-files.json", { with: { type: "json" } })).default;
deepStrictEqual(status.models.map(m => m.id), Object.keys(pinned), "/api/status models");
assert(status.manifest_sha === createHash("sha256").update(JSON.stringify(pinned)).digest("hex"),
  "/api/status manifest_sha differs from this checkout's model lock");
for (const key of ["app", "mcp", "posthog"]) {
  assert(["on", "off"].includes(status.metrics?.[key]), `/api/status metrics.${key}`);
}
assert(status.checks?.mirror === "skipped", "/api/status must not check the mirror unless asked");
assert(!/token|secret|key=|phc_|dsn/i.test(statusRes.text), "/api/status must not expose secrets");
const mirrorRes = await getRoute("/api/status?check=mirror");
assert([200, 429].includes(mirrorRes.status), `/api/status?check=mirror returned ${mirrorRes.status}`);
if (mirrorRes.status === 200) {
  assert(JSON.parse(mirrorRes.text).checks.mirror === "ok", "/api/status mirror check failed");
}
console.log("Status OK:", status.release, status.manifest_sha.slice(0, 12), "mirror", mirrorRes.status === 200 ? "ok" : "rate limited");

// 2. llms.txt
const llmsRes = await getRoute("/llms.txt");
assert(llmsRes.status === 200, `/llms.txt returned ${llmsRes.status}`);
for (const expected of ["ToolDrawer", "/mcp", "/docs", "/privacy", "/terms", health.slogan]) {
  assert(llmsRes.text.includes(expected), `/llms.txt missing ${expected}`);
}
assert(/^# ToolDrawer[ \t]*\r?\n/.test(llmsRes.text), "/llms.txt must start with the ToolDrawer H1");
assert(/https:\/\/tooldrawer\.app\/mcp(?=[\s)`>]|$)/.test(llmsRes.text), "Missing hosted connector URL");
for (const name of EXPECTED_TOOLS) {
  assert(llmsRes.text.includes(`\`${name}\``), `/llms.txt missing backticked MCP name ${name}`);
}
const llmsLinks = Array.from(llmsRes.text.matchAll(/(?<!!)\[[^\]\r\n]+\]\(([^\s)]+)\)/g), match => match[1]);
for (const tab of TABS) {
  const url = `${ORIGIN}/${tab}.md`;
  assert(llmsLinks.includes(`${ORIGIN}/${tab}`), "Missing browser link for " + tab);
  assert(llmsLinks.filter(link => link === url).length === 1, `/llms.txt must link exactly once to ${url}`);
}
for (const path of ["/llms-full.txt", "/tools.json"]) {
  assert(llmsLinks.includes(ORIGIN + path), `/llms.txt missing Markdown link to ${ORIGIN}${path}`);
}
console.log("llms.txt OK:", llmsRes.text.length, "bytes");

// 3a. Landing page at /
const landingStart = Date.now();
const landing = await getRoute("/");
const landingMs = Date.now() - landingStart;
assert(landing.status === 200, `/ returned ${landing.status}`);
assert((landing.headers.get("content-type") || "").includes("text/html"), "/ must serve text/html");
assert(landing.text.includes("ToolDrawer"), "/ landing page missing ToolDrawer brand");
assert(landing.text.includes("<title>"), "/ landing page missing <title>");
assert(landing.text.includes('name="description"'), "/ landing page missing meta description");
assert(/href=["'][^"']*\/voice["'?#]/.test(landing.text), "/ landing page missing link to /voice");
assert(/href=["'][^"']*\/transcribe["'?#]/.test(landing.text), "/ landing page missing link to /transcribe");
assert(!landing.text.includes("/*__INLINE_APP_JS__*/"), "/ landing page has unbuilt JS placeholder");
assert(!landing.text.includes("\u2014"), "/ landing page must not contain em dashes");
const landingBytes = new TextEncoder().encode(landing.text).length;
assert(
  landingBytes < LANDING_MAX_BYTES,
  `/ landing page should be a fast page under ${LANDING_MAX_BYTES} bytes, got ${landingBytes}`
);
const demo = await getRoute("/?demo=1");
assert(!landing.text.includes('href="/?demo=1"') && !landing.text.includes('id="chat-story"'), "The homepage opens the five demos directly");
for (const cli of AGENT_COMMANDS) assert(demo.text.includes(cli.cmd), cli.name + " should run the local package");
for (const id of ["chatgpt", "claude", "agents"])
  assert(landing.text.includes(`href="/install#${id}"`), "Missing setup link for " + id);
for (const scheme of ["lmstudio:"]) {
  const href = demo.text.split('href="' + scheme)[1]?.split('"')[0].replaceAll("&amp;", "&");
  assert(href, "Missing installer " + scheme);
  const config = Buffer.from(new URL(scheme + href).searchParams.get("config"), "base64").toString();
  assert(JSON.parse(config).url === "https://tooldrawer.app/mcp", scheme + " must match Copy URL");
}
console.log(`Landing page / OK (${landingBytes} bytes, ${landingMs} ms)`);

// Guard against deploying the shell without its first-party assets.
const atelier = await getRoute("/?atelier=1");
assert(atelier.status === 200 && atelier.text.includes('id="chooser"') && atelier.text.includes("data-signature"), "Missing previous homepage demos");
for (const token of ['id="find"', 'id="chat-story"', 'id="pegCanvas"', '<td-add-to-ai>', 'td:opening', '/compare-apps']) {
  assert(demo.text.includes(token), "Missing homepage feature " + token);
}
const tour = await getRoute("/?tour=1");
assert(tour.text.includes('id="toolSearch"'), "Missing tour catalog controls");
assert(/<h1 class="word"[^>]*>[^]*?<canvas\b/.test(tour.text), "Missing opening drawer canvas");
assert(tour.text.includes(wordmarkSvg) && tour.text.includes(iconSvg), "Missing tour artwork");
assert(!landing.text.includes("/art/minimal/drawer.webp"), "The opening should not download the old sprite sheet");
const seekable = [
  "/examples/speech/v1/af_heart-radio.mp3", "/examples/podcast.mp3", "/examples/original.mp3", "/examples/clean.mp3",
];
for (const asset of [
  ...seekable,
  "/in-chat/page.js", "/in-chat/add-to-ai.js", "/in-chat/page.css", "/in-chat/drawer.js", "/in-chat/drawer.css",
  "/examples/grove.webp", "/examples/cutout.webp", "/examples/heart.mp3", "/examples/george.mp3",
  ...["voice", "transcribe", "cutout", "clean-audio", "upscale", "redact", "spreadsheet"].map(id => `/art/flat/${id}.svg`), "/fonts/inter.woff2", "/favicon.svg",
]) {
  assert(landing.text.includes(asset) || demo.text.includes(asset) || atelier.text.includes(asset) || tour.text.includes(asset), `Missing site reference to ${asset}`);
  const response = await fetch(BASE + asset);
  const mime = asset.endsWith(".js") ? "javascript" : asset.endsWith(".css") ? "text/css" : asset.endsWith(".svg") ? "image/svg+xml" : asset.endsWith(".woff2") ? "font/woff2" : asset.endsWith(".mp3") ? "audio/mpeg" : "image/webp";
  assert(response.ok && response.headers.get("content-type")?.includes(mime), `Invalid asset response for ${asset}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert(bytes.length > 0, `Empty asset ${asset}`);
  if (seekable.includes(asset)) {
    const part = await fetch(BASE + asset, { headers: { Range: "bytes=110-125" } });
    assert(part.status === 206 && part.headers.get("content-range") === "bytes 110-125/" + bytes.length, "Cannot seek " + asset);
    deepStrictEqual(new Uint8Array(await part.arrayBuffer()), bytes.slice(110, 126));
  }
}
console.log("Homepage artwork and font OK");

// Exclude previously prepared model chunks from the website deployment.
if (health.release === "local") {
  const { default: lock } = await import("../src/tools/model-files.json", { with: { type: "json" } });
  const oldKey = lock["Kokoro-82M-v1.0-ONNX"].files["config.json"].sha256;
  const old = await fetch(BASE + "/models/" + oldKey + ".bin");
  assert(old.status === 404, "Old model chunks must not ship as site assets");
}

// Release preflight checks every R2 object. Exercise real cross-origin GETs here.
if (health.release && health.release !== "local") {
  const { default: models } = await import("../src/tools/model-files.json", { with: { type: "json" } });
  for (const model of Object.values(models)) {
    const file = model.files["config.json"];
    if (!file) continue;
    const url = "https://models.tooldrawer.app/v1/" + file.sha256 + ".bin";
    const response = await fetch(url, { headers: { Origin: ORIGIN }, integrity: "sha256-" + file.parts[0] });
    assert(response.ok && (await response.arrayBuffer()).byteLength === file.bytes, "Missing R2 config");
    assert(response.headers.get("cache-control")?.includes("immutable"), "Model cache policy missing");
    assert(response.headers.get("access-control-allow-origin") === "*", "Chat model access missing");
  }
  console.log("R2 model delivery OK");
}

// 3b. App routes & SEO/OG tags
const toolAssets = new Map();
async function getToolAsset(path, mime) {
  if (toolAssets.has(path)) return toolAssets.get(path);
  const asset = await getRoute(path);
  assert(asset.status === 200 && mime.test(asset.headers.get("content-type")), `Missing asset ${path}`);
  const version = createHash("sha256").update(asset.text).digest("hex").slice(0, 12);
  assert(path.endsWith(`?v=${version}`), `Content hash mismatch for ${path}`);
  assert(asset.headers.get("cache-control") === "public, max-age=31536000, immutable", `Uncached ${path}`);
  const oldPath = path.slice(0, -1) + (path.endsWith("0") ? "1" : "0");
  const old = await getRoute(oldPath);
  assert(old.headers.get("cache-control") === "no-store", `Stale version must not be cached: ${oldPath}`);
  toolAssets.set(path, asset.text);
  return asset.text;
}

const homeApps = ["voice", "transcribe", "cutout", "clean-audio", "upscale"];
deepStrictEqual([...landing.text.matchAll(/data-tool-card data-tool="([^"]+)"/g)].map(m => m[1]), homeApps, "Website app order");
assert(!/\b(?:42|43) (?:free )?tools\b/i.test(landing.text), "Old catalog count on homepage");
const appRoutePages = {};
for (const tab of TABS) {
  const route = "/" + tab;
  if (homeApps.includes(tab)) assert(landing.text.includes(`href="${route}" data-tool-card`), `Missing card for ${route}`);
  assert(llmsRes.text.includes(ORIGIN + route), `/llms.txt missing ${route} URL`);
  const page = await getRoute(route);
  assert(page.status === 200, `${route} returned ${page.status}`);
  assert(page.text.includes("<title>"), `${route} missing <title>`);
  assert(page.text.includes('name="description"'), `${route} missing meta description`);
  assert(page.text.includes('property="og:title"'), `${route} missing og:title`);
  assert(page.text.includes('property="og:description"'), `${route} missing og:description`);
  assert(page.text.includes(`property="og:url" content="${ORIGIN}${route}"`), `${route} incorrect og:url`);
  assert(page.text.includes('property="og:type"'), `${route} missing og:type`);
  assert(!page.text.includes("/*__INLINE_APP_JS__*/"), `${route} still has unbuilt JS placeholder`);
  assert(page.text.includes(`rel="canonical" href="${ORIGIN}${route}"`), `${route} incorrect canonical URL`);
  assert(page.headers.get("cross-origin-opener-policy") === "same-origin", route + " missing COOP");
  assert(page.headers.get("cross-origin-embedder-policy") === "require-corp", route + " missing COEP");
  const sheet = page.text.match(/rel="stylesheet" href="(\/tools\.css\?v=[a-f0-9]{12})"/)?.[1];
  assert(sheet, route + " missing versioned stylesheet");
  const style = await getToolAsset(sheet, /^text\/css\b/);
  assert(style.includes(".studio") && style.includes(".transport"), "Incomplete tool CSS");
  const head = page.text.match(/<head\b[^>]*>([\s\S]*?)<\/head>/)?.[1];
  const script = head?.match(/<script\b[^>]*\ssrc="(\/tools\.js\?v=[a-f0-9]{12})"[^>]*>/);
  // Module scripts defer by default unless marked async.
  assert(script && /\stype="module"/.test(script[0]) && !/\sasync\b/.test(script[0]),
    route + " missing deferred versioned module in head");
  const js = await getToolAsset(script[1], /^(?:text|application)\/javascript\b/);
  // Measure the shared module as well as the entry point. Every lazy module
  // must resolve from the same Worker, even on a fresh deployment.
  let bytes = Buffer.byteLength(page.text) + Buffer.byteLength(js);
  for (const [,dynamic,name] of js.matchAll(/import(\(|[^;"']*?from)\s*["']\.\/(chunk-[\w-]+\.js)["']/g)) {
    if (!toolAssets.has(name)) {
      const chunk = await getRoute("/" + name);
      assert(chunk.status === 200 && chunk.headers.get("content-type").startsWith("text/javascript"), name);
      assert(chunk.headers.get("cache-control").includes("immutable"), name);
      assert(!chunk.text.includes("ui/notifications/tool-input"), "Chat SDK in standalone " + name);
      toolAssets.set(name, chunk.text);
    }
    if (dynamic !== "(") bytes += Buffer.byteLength(toolAssets.get(name));
  }
  assert(!js.includes("ui/notifications/tool-input") && bytes < 245_000, `${route} HTML and JS should omit the chat SDK and stay under 245000 bytes, got ${bytes}`);
  assert(style.includes(".td-theme") && page.text.includes(wordmarkSvg) && page.text.includes(iconSvg), route + " missing shared brand artwork");
  appRoutePages[route] = page.text;
  console.log(`App route ${route} OK (${page.text.length} bytes)`);
}
assert(landing.text !== appRoutePages["/voice"], "/ must serve the landing page, not the app shell");

for (const [route, marker] of [
  ["/docs", "How ToolDrawer works"],
  ["/privacy", "Privacy Policy"],
  ["/terms", "Terms of Use"],
]) {
  const page = await getRoute(route);
  assert(page.status === 200, `${route} returned ${page.status}`);
  assert(page.text.includes(marker), `${route} missing expected content: ${marker}`);
  assert(page.text.includes('href="/"'), `${route} missing link back to /`);
  assert(!page.text.includes("\u2014"), `${route} must not contain em dashes`);
  assert(page.text.includes("data-signature"), `${route} should render the interactive footer`);
  assert(page.text.includes(siteName) && page.text.includes(iconSvg), `${route} should render the ToolDrawer brand icon`);
  if (route === "/docs") {
    assert(page.text.includes("<code>https://tooldrawer.app/mcp</code>"), "Hosted connector instructions must work outside localhost");
    for (const cli of AGENT_COMMANDS) assert(page.text.includes(cli.cmd), cli.name + " command differs from setup");
    for (const cli of CLI_COMMANDS) assert(!page.text.includes(cli.cmd), cli.name + " hosted command should not be on /docs");
    for (const toolName of ["find_tool", "open_tool", "read_aloud", "transcribe_audio", "cutout", "clean_audio", "upscale"]) {
      assert(page.text.includes(`>${toolName}<`), `/docs missing documentation for ${toolName}`);
    }
    // The hosted connector omits YouTube Transcript (src/edition.js), so /docs names no call for it.
    assert(!page.text.includes(">youtube_transcript<") && !page.text.includes('href="/youtube"'), "/docs omits YouTube");
    const findCard = page.text.split('class="card"').find(card => card.includes(">find_tool<"));
    assert(/<p class="prompt">[^<]*\?/i.test(findCard), "/docs missing find_tool example prompt");
  }
  console.log(`Static page ${route} OK (${page.text.length} bytes)`);
}

// 4. OpenAI domain challenge route
const challengeRes = await getRoute("/.well-known/openai-apps-challenge");
assert(
  challengeRes.status === 200 || challengeRes.status === 404,
  `/.well-known/openai-apps-challenge unexpected status ${challengeRes.status}`
);
const challengeCt = challengeRes.headers.get("content-type") || "";
assert(challengeCt.includes("text/plain"), `challenge content-type must be text/plain, got ${challengeCt}`);
console.log(`OpenAI challenge route OK (status ${challengeRes.status})`);

// 5. MCP initialize
const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {} }, 1);
assert(init.serverInfo?.name === "tooldrawer", `serverInfo.name expected tooldrawer, got ${init.serverInfo?.name}`);
assert(init.serverInfo?.title === "ToolDrawer", `serverInfo.title expected ToolDrawer, got ${init.serverInfo?.title}`);
assert(init.serverInfo?.version === VERSION, `serverInfo.version expected ${VERSION}, got ${init.serverInfo?.version}`);
assert(init.serverInfo?.websiteUrl === "https://tooldrawer.app", `serverInfo.websiteUrl mismatch: ${init.serverInfo?.websiteUrl}`);
assert(Array.isArray(init.serverInfo?.icons) && init.serverInfo.icons.length >= 4, "serverInfo.icons must advertise light and dark icons");
assert(init.serverInfo.icons.some((i) => i.theme === "light" && i.mimeType === "image/png"), "serverInfo.icons missing light PNG");
assert(init.serverInfo.icons.some((i) => i.theme === "dark" && i.mimeType === "image/png"), "serverInfo.icons missing dark PNG");
assert(init.protocolVersion === "2025-06-18", "Supported revision should be preserved");
const unknown = await rpc("initialize", { protocolVersion: "2099-01-01", capabilities: {} });
assert(unknown.protocolVersion === "2025-06-18", "Unknown revisions must negotiate a supported fallback");
assert(init.instructions?.includes("chosen privately") && init.instructions.includes("transcribe_audio") &&
  init.instructions.includes("caption"), "Hosts need local file and transcript vs subtitle guidance");
assert(unknown.instructions === init.instructions, "Fallback protocol should include the same launcher guidance");
console.log("Initialize OK:", init.serverInfo);

// 6. MCP tools/list + annotations
const toolsResult = await rpc("tools/list", {}, 2);
assert(toolsResult.tools.find(t => t.name === "read_aloud")?.title === "Text to Speech", "Text to Speech display name");
const toolNames = toolsResult.tools.map((t) => t.name);
deepStrictEqual([...toolNames].sort(), [...EXPECTED_TOOLS].sort(), "tools/list callable names");
for (const contract of CONTRACTS) {
  const tool = toolsResult.tools.find((t) => t.name === contract.name);
  assert(typeof tool.title === "string" && tool.title.length > 0, `${tool.name} missing title`);
  assert(typeof tool.description === "string" && tool.description.length > 0, `${tool.name} missing description`);
  assertSchema(tool.inputSchema, contract);
  if (FILE_DRAWERS.includes(contract)) {
    assert(tool.inputSchema.additionalProperties === false, `${tool.name} must disallow undeclared inputs`);
  }
  assert(tool.annotations?.readOnlyHint === true, `${tool.name} readOnlyHint !== true`);
  assert(tool.annotations?.destructiveHint === false, `${tool.name} destructiveHint !== false`);
  assert(tool.annotations?.idempotentHint === true, `${tool.name} idempotentHint !== true`);
  assert(tool.annotations?.openWorldHint === false, `${tool.name} unexpected openWorldHint`);
}
console.log("Tools & annotations OK:", toolNames.join(", "));

deepStrictEqual(await rpc("resources/templates/list", {}, 48), { resourceTemplates: [] });

// 7. MCP resources/list (explicit Claude UA & OpenAI UA) + CSP checks
const claudeHeaders = { "user-agent": "Claude-local-QA" };
const resources = await rpc("resources/list", {}, 3, claudeHeaders);
assert(Array.isArray(resources.resources) && resources.resources.length === 1, "Expected 1 UI resource");
const resItem = resources.resources[0];
const uiUri = resItem.uri;
assert(uiUri.startsWith("ui://tooldrawer/"), `Expected ui://tooldrawer/ URI, got ${uiUri}`);
assert(resItem.mimeType === UI_MIME, "Incorrect MCP App resource MIME type");
for (const tool of toolsResult.tools) {
  if (tool.name === "find_tool") assertTextOnly(tool, tool.name);
  else assertUiMeta(tool, tool.name, uiUri);
}
const uiMeta = resItem._meta?.ui;
const domain = createHash("sha256").update(ORIGIN + "/mcp").digest("hex").slice(0, 32) + ".claudemcpcontent.com";
assert(uiMeta.domain === domain, "Claude origin must match the canonical MCP URL");
for (const list of [uiMeta.csp.connectDomains, uiMeta.csp.resourceDomains])
  for (const origin of ["https://cdn.jsdelivr.net", "https://fastly.jsdelivr.net", "https://huggingface.co", "https://*.xethub.hf.co"])
    assert(list.includes(origin), "Required model or runtime origin missing");
assert(uiMeta.csp.connectDomains.includes("https://models.tooldrawer.app"), "R2 missing from widget CSP");
assertNoUnpkg(uiMeta.csp.connectDomains, "ui.csp.connectDomains");
assertNoUnpkg(uiMeta.csp.resourceDomains, "ui.csp.resourceDomains");
console.log("Claude resource meta OK:", uiUri, "domain:", uiMeta.domain);

const openaiResources = await rpc(
  "resources/list",
  {},
  4,
  { "user-agent": "ChatGPT-User/1.0 OpenAI" }
);
deepStrictEqual(openaiResources.resources.map(r => r.uri), [uiUri], "OpenAI resource URI");
const openaiMeta = openaiResources.resources[0]._meta;
assert(openaiMeta?.ui?.domain === "https://tooldrawer.app", "Missing OpenAI app origin");
for (const list of [uiMeta.csp.connectDomains, uiMeta.csp.resourceDomains]) {
  assert(list.includes("https://tooldrawer.app") && list.includes(ORIGIN), "Missing embedded sample origin");
}
assert(openaiMeta?.["openai/widgetCSP"], "OpenAI response must include openai/widgetCSP");
assertNoUnpkg(openaiMeta["openai/widgetCSP"].connect_domains, "openai/widgetCSP.connect_domains");
assertNoUnpkg(openaiMeta["openai/widgetCSP"].resource_domains, "openai/widgetCSP.resource_domains");
deepStrictEqual(openaiMeta.ui.csp, uiMeta.csp);
deepStrictEqual(uiMeta.csp.frameDomains, ["https://tooldrawer.app"]);
deepStrictEqual(openaiMeta["openai/widgetCSP"], {
  frame_domains: uiMeta.csp.frameDomains,
  connect_domains: uiMeta.csp.connectDomains, resource_domains: uiMeta.csp.resourceDomains,
});
for (const ua of ["ChatGPT", "Claude", "codex-cli/0.178.0", "", "unknown", "Claude OpenAI"]) {
  const headers = { "user-agent": ua };
  const list = await rpc("resources/list", {}, 45, headers);
  const read = await rpc("resources/read", { uri: uiUri }, 46, headers);
  const meta = list.resources[0]._meta;
  deepStrictEqual(meta, read.contents[0]._meta);
  if (ua === "ChatGPT") deepStrictEqual(meta, openaiMeta);
  else if (ua === "Claude") deepStrictEqual(meta.ui, uiMeta);
  else assert(!meta.ui.domain && !meta["openai/widgetDomain"], "Unknown clients need neutral metadata");
}
console.log("OpenAI resource meta & widgetCSP OK");
const enginePage = await getRoute("/voice-engine.html");
assert(enginePage.status === 200 && enginePage.headers.get("content-security-policy")?.includes("'wasm-unsafe-eval'"),
  "Local speech engine missing its WebAssembly policy");
const scriptPath = enginePage.text.match(/src="(\/voice-engine-[a-f0-9]{12}\.js)"/)?.[1];
assert(scriptPath, "Missing versioned speech engine");
const speechScript = await getRoute(scriptPath);
assert(speechScript.status === 200 && speechScript.headers.get("content-type")?.includes("javascript") &&
  speechScript.text.includes("tooldrawer-voice-v1"), "Missing speech engine code");

// 8. MCP resources/read for current ui://tooldrawer/... AND legacy ui://pocketgpu/app.html
const readCurrent = await rpc("resources/read", { uri: uiUri }, 5);
const current = readCurrent.contents?.[0];
assert(current?.uri === uiUri && current.mimeType === UI_MIME, "resources/read must return the listed MCP App");
const currentHtml = current.text || "";
assert(currentHtml.includes(iconSvg) && currentHtml.includes('href="#td-mark"'), "Missing embedded ToolDrawer artwork");
assert(currentHtml.length > 500, "UI resource HTML unexpectedly short");
// 540 KB since the compact Kokoro decoder, 565 KB since merging it with the audit
// fixes, 620 KB since adding 3D Photo Pop and Split Any Song (see tests/perf-build-bundle.test.mjs).
assert(Buffer.byteLength(currentHtml) < 620_000, "Embedded UI must stay under 620000 bytes");
assert(
  /<script\b[^>]*>\s*[^\s<]/i.test(currentHtml) && !/<script\b[^>]*\ssrc\s*=/i.test(currentHtml),
  "Embedded UI must keep scripts inline"
);
assert(!currentHtml.includes("/*__INLINE_APP_JS__*/"), "UI resource still has unbuilt JS placeholder");
const hash = createHash("sha256").update(currentHtml).digest("hex").slice(0, 8);
assert(uiUri === `ui://tooldrawer/app-${hash}.html`, "UI resource URI must match the served HTML hash");
assert(currentHtml.includes("ui/notifications/tool-result"), "Missing embedded MCP App tool-result handler");
assertNoUnpkg(current._meta.ui.csp.connectDomains, "resources/read connectDomains");
assertNoUnpkg(current._meta.ui.csp.resourceDomains, "resources/read resourceDomains");
console.log("Current resources/read OK:", uiUri, currentHtml.length, "bytes");

const old = await rpc("resources/read", { uri: "ui://tooldrawer/app-deadbeef.html" }, 47);
assert(old.contents[0].text === currentHtml, "Old resource failed to refresh on reread");
const readLegacy = await rpc("resources/read", { uri: "ui://pocketgpu/app.html" }, 6);
const legacyHtml = readLegacy.contents?.[0]?.text || "";
assert(legacyHtml === currentHtml, "Legacy ui://pocketgpu/app.html did not return latest UI HTML");
console.log("Legacy resources/read fallback OK: ui://pocketgpu/app.html");

// 9. Launch every drawer without a file, attachment, URL or upload token.
async function launch(name, tab, args) {
  const label = name === "open_tool" ? `open_tool(${tab})` : name;
  const result = await rpc("tools/call", { name, arguments: args });
  const payload = parseToolText(result, label);
  assertUiMeta(result, label, uiUri);
  assert(payload.tab === tab, `${label} expected tab ${tab}, got ${payload.tab}`);
  assert(payload.note?.includes("webUrl"), `${label} missing webUrl fallback instructions`);
  assert(payload.note.includes("tooldrawer_run status"), `${label} should say a run outcome may follow`);
  const url = new URL(payload.webUrl);
  assert(url.origin === ORIGIN && url.pathname === "/" + tab, `${label} incorrect fallback ${url}`);
  if (tab !== "voice") {
    assert(payload.webUrl === `${ORIGIN}/${tab}`, `${label} should return a clean fallback URL`);
  }
  if (args.text) assert(payload.text === args.text, `${label} should pass text through`);
  console.log(`tools/call ${label} OK:`, payload.webUrl);
  return payload;
}

for (const { name, tab } of DRAWERS) {
  await launch(name, tab, name === "read_aloud" ? { text: "Hello" } : {});
}
for (const { name, tab, call, mode } of ALIASES) {
  await launch(name, tab, {});
  await launch(call, tab, { mode });
}
async function expectInvalidParams(name, args, reason) {
  const rejected = await rpcResponse("tools/call", { name, arguments: args });
  assert(!JSON.stringify(rejected).includes("fixture.invalid"), "Error reflected an unsupported argument");
  assert(rejected.error?.code === -32602 && !("result" in rejected), `${name} must reject ${reason} with -32602`);
}
// transcribe_audio takes no link, and the hosted endpoint has no YouTube lookup.
const linkToTranscribe = await rpcResponse("tools/call", {
  name: "transcribe_audio", arguments: { youtube_url: "https://fixture.invalid/abcDE123_-4" },
});
assert(linkToTranscribe.error?.code === -32602 && /takes no arguments/.test(linkToTranscribe.error.message), "transcribe_audio rejects a link");
assert(!JSON.stringify(linkToTranscribe).includes("fixture.invalid"), "Error reflected an unsupported argument");
// Older tool lists declared an unused hint. Ignore it instead of failing the launch.
for (const [name, args] of [["transcribe_audio", { hint: "HINT_CANARY_7" }], ["open_tool", { tool_id: "transcribe", hint: "HINT_CANARY_7" }]]) {
  const legacy = await rpc("tools/call", { name, arguments: args });
  assert(legacy.structuredContent.tab === "transcribe" && !JSON.stringify(legacy).includes("HINT_CANARY_7"), `${name} legacy hint`);
}
// The hosted endpoint, which ChatGPT's review reads, reaches no third-party caption
// service (src/edition.js hostedMcpOmits). The website and CLI keep YouTube.
assert(!JSON.stringify(toolsResult.tools).toLowerCase().includes("youtube"), "/mcp tool list must not mention YouTube");
for (const call of [
  { name: "youtube_transcript", arguments: { youtube_url: "https://youtu.be/abcDE123_-4" } },
  { name: "open_tool", arguments: { tool_id: "youtube" } },
  { name: "open_tool", arguments: { tool_id: "youtube_transcript" } },
]) {
  const rejected = await rpcResponse("tools/call", call);
  assert(rejected.error?.code === -32602 && !("result" in rejected), `/mcp must reject ${call.name} ${call.arguments.tool_id ?? ""}`);
  if (call.name === "open_tool") assert(!rejected.error.message.includes("/youtube"), "Omit the retired browser link");
}
const ytSearch = await rpc("tools/call", { name: "find_tool", arguments: { query: "get the transcript of a youtube video" } });
assert(ytSearch.structuredContent.readyNow.length === 0 && ytSearch.structuredContent.unsupported === "youtube" &&
  !ytSearch.structuredContent.note.includes("/youtube"), "find_tool omits the retired browser link");
const allTools = await rpc("tools/call", { name: "find_tool", arguments: {} });
assert(!allTools.structuredContent.readyNow.some(t => t.id === "youtube"), "find_tool list omits YouTube");
const fullCsp = (await rpc("resources/list", {}, 1, { "user-agent": "ChatGPT-local-QA" })).resources[0]._meta;
assert(![...fullCsp.ui.csp.resourceDomains, ...fullCsp["openai/widgetCSP"].resource_domains].includes("https://i.ytimg.com"), "/mcp CSP omits YouTube thumbnails");
await expectInvalidParams("read_aloud", {}, "missing text");
await expectInvalidParams("open_tool", {}, "missing tool_id");
await expectInvalidParams("read_aloud", { text: "Hello", voice: "unknown_voice" }, "an unsupported voice");
for (const { name } of toolsResult.tools) {
  const args = { read_aloud: { text: "Hello" }, open_tool: { tool_id: "voice" }, find_tool: { query: "voice" } }[name] || {};
  for (const key of ["file", "url", "attachment"])
    await expectInvalidParams(name, { ...args, [key]: "https://fixture.invalid/synthetic" }, key);
}
await expectInvalidParams("open_tool", { tool_id: "cutout", text: "unused" }, "irrelevant text");
for (const length of [1200, 1201]) {
  const text = "x".repeat(length);
  const result = await rpc("tools/call", { name: "read_aloud", arguments: { text } });
  const { webUrl, note } = result.structuredContent;
  assert(webUrl.includes(text) === (length === 1200), "Voice fragment cutoff");
  assert(note.includes("Paste the script") === (length > 1200), "Voice fallback guidance");
}
for (const voice of ["Bella", "bf_bella"]) {
  const payload = await launch("read_aloud", "voice", { text: "Hello", voice });
  assert(payload.voice === "af_bella", `read_aloud must resolve legacy voice ${voice} to af_bella`);
}
const fallback = await launch("open_tool", "voice", { tool_id: "voice", voice: "unknown_voice" });
assert(fallback.voice === "af_heart", "open_tool must default an unsupported voice to af_heart");
const voicePayload = await launch("read_aloud", "voice", { text: "Hello ToolDrawer", voice: "af_bella" });
const voiceUrl = new URL(voicePayload.webUrl);
assert(!voiceUrl.searchParams.has("text"), "Voice script would be sent in the web request");
assert(new URLSearchParams(voiceUrl.hash.slice(1)).get("text") === "Hello ToolDrawer", "Voice missing text fragment");
assert(voicePayload.voice === "af_bella" && voiceUrl.searchParams.get("voice") === "af_bella", "Lost voice selection");
for (const name of ["redact", "audiobook"]) {
  const result = await launch(name, name, { text: "Sample text from chat" });
  assert(result.note.includes("paste the text again"), "Browser fallback must explain missing prefill");
}

const longDraft = await launch("read_aloud", "voice", { text: "界".repeat(1200) });
assert(!new URL(longDraft.webUrl).hash && longDraft.note.includes("Paste the script"), "Oversized fragments need manual paste");
await launch("open_tool", "clean-audio", { tool_id: "Clean Audio" });

// 10. Dynamic discovery: find_tool
const findTx = await rpc("tools/call", { name: "find_tool", arguments: { query: "transcribe" } }, 9);
assertTextOnly(findTx, "find_tool(transcribe)");
const findTxPayload = parseToolText(findTx, "find_tool(transcribe)");
assert(findTxPayload.query === "transcribe", `find_tool query echo expected transcribe, got ${findTxPayload.query}`);
assert(Array.isArray(findTxPayload.readyNow), "find_tool readyNow must be an array");
assert(Array.isArray(findTxPayload.comingSoon), "find_tool comingSoon must be an array");
const txMatch = findTxPayload.readyNow.find((t) => t.id === "transcribe");
assert(txMatch, `find_tool(transcribe) readyNow missing transcribe: ${JSON.stringify(findTxPayload.readyNow)}`);
assert(
  typeof txMatch.webUrl === "string" && txMatch.webUrl.startsWith(ORIGIN),
  `find_tool transcribe webUrl should start with ${ORIGIN}, got ${txMatch.webUrl}`
);
assert(typeof txMatch.howToOpen === "string" && txMatch.howToOpen.includes("open_tool"), "find_tool howToOpen should mention open_tool");
assert(findTxPayload.totalLive === TABS.length, "find_tool totalLive should count all live drawers");
assert(
  Number.isInteger(findTxPayload.totalCatalog) && findTxPayload.totalCatalog >= findTxPayload.totalLive,
  "find_tool totalCatalog should be >= totalLive"
);
assert(typeof findTxPayload.note === "string" && findTxPayload.note.length > 0, "find_tool missing note");
console.log("tools/call find_tool(transcribe) OK:", findTxPayload.readyNow.map((t) => t.id).join(", "));

const findBg = await rpc("tools/call", { name: "find_tool", arguments: { query: "background" } }, 10);
assertTextOnly(findBg, "find_tool(background)");
const findBgPayload = parseToolText(findBg, "find_tool(background)");
assert(
  Array.isArray(findBgPayload.readyNow) && findBgPayload.readyNow.some((t) => t.id === "cutout"),
  `find_tool(background) readyNow missing cutout: ${JSON.stringify(findBgPayload.readyNow)}`
);
console.log("tools/call find_tool(background) OK:", findBgPayload.readyNow.map((t) => t.id).join(", "));

// A job no tool can finish lists no ready tool, says so and offers only a related tool.
const findWord = await rpc("tools/call", { name: "find_tool", arguments: { query: "convert a PDF to Word" } }, 10);
assertTextOnly(findWord, "find_tool(pdf to word)");
const findWordPayload = parseToolText(findWord, "find_tool(pdf to word)");
deepStrictEqual(findWordPayload.readyNow, [], "find_tool(pdf to word) must not list loose matches");
assert(findWordPayload.unsupported === "word-file", `find_tool(pdf to word) unsupported: ${findWordPayload.unsupported}`);
deepStrictEqual(findWordPayload.instead.map((t) => t.id), ["extract"], "find_tool(pdf to word) instead");
assert(!findWordPayload.instead[0].webUrl && !findWordPayload.instead[0].howToOpen, "find_tool(pdf to word) instead offers no way to open it");
assert(/no Word/.test(findWordPayload.instead[0].makes), `find_tool(pdf to word) instead makes: ${findWordPayload.instead[0].makes}`);
assert(/don't open a ToolDrawer tool/.test(findWordPayload.note), `find_tool(pdf to word) note: ${findWordPayload.note}`);
assert(/can't make Word files/.test(findWordPayload.note), `find_tool(pdf to word) note: ${findWordPayload.note}`);
console.log("tools/call find_tool(pdf to word) OK: unsupported, instead", findWordPayload.instead.map((t) => t.id).join(", "));

const findAll = await rpc("tools/call", { name: "find_tool", arguments: {} }, 11);
const findAllPayload = parseToolText(findAll, "find_tool()");
assertTextOnly(findAll, "find_tool()");
deepStrictEqual(findAllPayload.readyNow.map(t => t.id).sort(), [...TABS].sort(), "find_tool() ready drawers");
for (const { name, tab } of DRAWERS) {
  const match = findAllPayload.readyNow.find(t => t.id === tab);
  assert(match.webUrl === `${ORIGIN}/${tab}`, `find_tool returned incorrect webUrl for ${name}`);
  assert(
    new RegExp(`\\b${name}\\b`).test(match.howToOpen) && match.howToOpen.includes("open_tool"),
    `Missing launch instructions for ${name}`
  );
}
for (const { tab, call, mode } of ALIASES) {
  const match = findAllPayload.readyNow.find(t => t.id === tab);
  assert(match.mcpToolName === call && match.mcpArgs?.mode === mode, `find_tool must name ${call} with mode ${mode} for ${tab}`);
  assert(match.howToOpen.includes(`Call ${call} with {"mode":"${mode}"}`), `Missing mode launch instructions for ${tab}`);
}
console.log("tools/call find_tool() OK:", findAllPayload.totalLive, "live of", findAllPayload.totalCatalog);

// 11. Dynamic launch: open_tool
for (const tab of TABS) {
  await launch("open_tool", tab, { tool_id: tab });
}
await launch("open_tool", "voice", { tool_id: "voice", text: "Hello" });

const openMissing = await rpc("tools/call", { name: "open_tool", arguments: { tool_id: "no-such-tool-xyz" } }, 15);
assertTextOnly(openMissing, "open_tool(unknown)");
const openMissingPayload = parseToolText(openMissing, "open_tool(no-such-tool-xyz)");
assert(openMissingPayload.status === "not_found", "open_tool with unknown id should return status not_found");
assert(
  Array.isArray(openMissingPayload.suggestions) && openMissingPayload.suggestions.length > 0,
  "open_tool with unknown id should suggest live tools"
);
console.log("tools/call open_tool(unknown) OK: suggested", openMissingPayload.suggestions.map((t) => t.id).join(", "));

const support = await getRoute("/support");
assert(support.status === 200 && support.text.includes("mailto:hello@tooldrawer.app"), "support contact");
const homeCall = { name: "open_tool", arguments: { tool_id: "home" } };
const home = await rpc("tools/call", homeCall, 74, { "user-agent": "codex-cli/0.178.0" });
assertUiMeta(home, "open_tool(home)", uiUri);
assert(home.structuredContent.tab === "home", "full library");
deepStrictEqual(JSON.parse(home.content[0].text), home.structuredContent);
assert(home.structuredContent.note.includes("webUrl"), "Explain the fallback when the panel is unavailable");
assert(home.structuredContent.webUrl === ORIGIN + "/tools", "Open the website library");
const library = await getRoute(new URL(home.structuredContent.webUrl).pathname);
assert(library.status === 200, "Library fallback must load");
const libraryLinks = [...library.text.matchAll(/<a class="tool" href="([^"]+)"/g)].map(m => m[1]);
const featuredLinks = Object.keys(websiteApps).map(id => "/" + id);
deepStrictEqual(libraryLinks, featuredLinks, "Directory lists only the approved homepage tools in order");
const focused = (method, params) => rpcResponse(method, params, 1, {}, "/mcp/claude");
const list = (await focused("tools/list")).result.tools.map(tool => tool.name);
deepStrictEqual(list.sort(), [
  "transcribe_audio", "extract", "spreadsheet", "redact", "compare", "client_check",
  "fit_thread", "cluster", "clean_contacts", "missing_receipts", "find_source", "private_copy",
  "support_ticket", "fill_forms", "open_tool", "find_tool",
].sort());
const focusedHome = (await focused("tools/call", homeCall)).result;
assert(focusedHome.structuredContent.webUrl === ORIGIN + "/claude/home", "focused library fallback");
const focusedUri = focusedHome._meta.ui.resourceUri;
assert(focusedUri.startsWith("ui://tooldrawer/claude-"), "focused resource");
const focusedApp = (await focused("resources/read", { uri: focusedUri })).result.contents[0];
assert(focusedApp.text.includes("<script") && Buffer.byteLength(focusedApp.text) < 535000, "focused app HTML");
// A Claude host that cached tools/list before a deploy rereads the older URI.
const staleFocused = (await focused("resources/read", { uri: "ui://tooldrawer/claude-deadbeef.html" })).result.contents[0];
assert(staleFocused.uri === "ui://tooldrawer/claude-deadbeef.html" && staleFocused.text === focusedApp.text,
  "Older focused resource failed to refresh on reread");
for (const uri of [uiUri, "ui://pocketgpu/app.html", "ui://tooldrawer/claude-x.html"])
  assert((await focused("resources/read", { uri })).error?.code === -32602, `focused server must not serve ${uri}`);
for (const call of [{ name: "read_aloud" }, { name: "open_tool", arguments: { tool_id: "voice" } }])
  assert((await focused("tools/call", call)).error?.code === -32602, "focused server must reject narration");
// The Claude directory edition reaches no third-party caption service.
for (const call of [
  { name: "youtube_transcript" },
  { name: "open_tool", arguments: { tool_id: "youtube" } },
  { name: "transcribe_audio", arguments: { youtube_url: "https://youtu.be/abcDE123_-4" } },
]) assert((await focused("tools/call", call)).error?.code === -32602, "focused server must reject YouTube lookups");
const focusedTools = (await focused("tools/list")).result.tools;
assert(!JSON.stringify(focusedTools).toLowerCase().includes("youtube"), "focused tool list must not mention YouTube");
assert(focusedTools.every(tool => tool.annotations?.openWorldHint === false), "focused tools are closed-world");
const focusedCsp = (await focused("resources/list")).result.resources[0]._meta.ui.csp;
for (const domain of ["https://storage.googleapis.com", "https://i.ytimg.com"])
  assert(![...focusedCsp.connectDomains, ...focusedCsp.resourceDomains].includes(domain), `focused CSP must omit ${domain}`);
assert((await getRoute("/claude/youtube")).status !== 200, "focused edition has no YouTube route");
console.log("ALL TOOLDRAWER SMOKE CHECKS PASSED (qa_run " + QA_RUN + ")");
