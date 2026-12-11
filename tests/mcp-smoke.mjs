const RAW_BASE = process.argv[2] || process.env.TOOLDRAWER_URL || "http://127.0.0.1:8787";
const BASE = RAW_BASE.replace(/\/+$/, "");
const ORIGIN = new URL(BASE).origin;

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

async function rpc(method, params = {}, id = 1, extraHeaders = {}) {
  const res = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...extraHeaders,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  assert(res.ok, `${method} HTTP ${res.status}`);
  const data = await res.json();
  assert(!data.error, `${method} RPC error: ${JSON.stringify(data.error)}`);
  return data.result;
}

async function getRoute(pathname) {
  const res = await fetch(`${BASE}${pathname}`);
  const text = await res.text();
  return { status: res.status, headers: res.headers, text };
}

const EXPECTED_TOOLS = ["read_aloud", "transcribe_audio", "find_tool", "open_tool"];
const UI_TOOLS = ["read_aloud", "transcribe_audio", "open_tool"];
const LANDING_MAX_BYTES = 200_000;

function parseToolText(result, label) {
  const text = result?.content?.[0]?.text;
  assert(typeof text === "string" && text.length > 0, `${label} returned no text content`);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Assertion failed: ${label} text content is not JSON: ${text.slice(0, 200)}`);
  }
}

function assertUiMeta(result, label) {
  assert(
    result?._meta?.ui?.resourceUri?.startsWith("ui://tooldrawer/"),
    `${label} result missing _meta.ui.resourceUri`
  );
  assert(
    result?._meta?.["ui/resourceUri"] === result._meta.ui.resourceUri,
    `${label} result missing matching _meta["ui/resourceUri"]`
  );
}

console.log(`Running ToolDrawer smoke tests against ${BASE}`);

// 1. Health check
const healthRes = await getRoute("/health");
assert(healthRes.status === 200, `/health returned ${healthRes.status}`);
const health = JSON.parse(healthRes.text);
assert(health.ok === true, "/health ok !== true");
assert(health.name === "tooldrawer", `/health name expected tooldrawer, got ${health.name}`);
for (const expected of EXPECTED_TOOLS) {
  assert(Array.isArray(health.tools) && health.tools.includes(expected), `/health tools missing ${expected}`);
}
assert(typeof health.slogan === "string" && health.slogan.length > 0, "/health missing slogan");
console.log("Health OK:", health.name, health.version, `"${health.slogan}"`);

// 2. llms.txt
const llmsRes = await getRoute("/llms.txt");
assert(llmsRes.status === 200, `/llms.txt returned ${llmsRes.status}`);
for (const expected of ["ToolDrawer", "/mcp", ...EXPECTED_TOOLS, "/docs", "/privacy", "/terms", health.slogan]) {
  assert(llmsRes.text.includes(expected), `/llms.txt missing ${expected}`);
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
console.log(`Landing page / OK (${landingBytes} bytes, ${landingMs} ms)`);

// Guard against deploying the shell without its first-party assets.
assert(landing.text.includes('id="toolSearch"') && landing.text.includes('id="soonGroup"'), "Missing catalog controls");
for (const asset of ["/art/drawer.webp", "/art/voice.webp", "/art/transcribe.webp", "/fonts/inter.woff2"]) {
  assert(landing.text.includes(asset), `Missing homepage reference to ${asset}`);
  const response = await fetch(BASE + asset);
  const mime = asset.endsWith(".woff2") ? "font/woff2" : "image/webp";
  assert(response.ok && response.headers.get("content-type")?.includes(mime), `Invalid asset response for ${asset}`);
  assert((await response.arrayBuffer()).byteLength > 0, `Empty asset ${asset}`);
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
const appRoutePages = {};
const additions = ["redact","clean-audio","cutout","extract","spreadsheet","caption","audiobook","clip"];
for (const route of ["/voice", "/transcribe", ...additions.map(id=>"/"+id)]) {
  assert(landing.text.includes('href="'+route+'"'), "Missing card for "+route);
  const page = await getRoute(route);
  assert(page.status === 200, `${route} returned ${page.status}`);
  assert(page.text.includes("<title>"), `${route} missing <title>`);
  assert(page.text.includes('name="description"'), `${route} missing meta description`);
  assert(page.text.includes('property="og:title"'), `${route} missing og:title`);
  assert(page.text.includes('property="og:description"'), `${route} missing og:description`);
  assert(page.text.includes('property="og:url"'), `${route} missing og:url`);
  assert(page.text.includes('property="og:type"'), `${route} missing og:type`);
  assert(!page.text.includes("/*__INLINE_APP_JS__*/"), `${route} still has unbuilt JS placeholder`);
  assert(page.text.includes(`${route}"`), `${route} canonical/og:url should point at ${route}`);
  assert(Buffer.byteLength(page.text) < 200_000, route + " should omit the chat SDK");
  assert(page.headers.get("cross-origin-opener-policy") === "same-origin", route + " missing COOP");
  assert(page.headers.get("cross-origin-embedder-policy") === "require-corp", route + " missing COEP");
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
  assert(page.text.includes("#faf8f4"), `${route} should use the ToolDrawer paper canvas`);
  assert(page.text.includes("<svg"), `${route} should render the ToolDrawer brand icon`);
  if (route === "/docs") {
    for (const toolName of EXPECTED_TOOLS) {
      assert(page.text.includes(toolName), `/docs missing documentation for ${toolName}`);
    }
    assert(
      page.text.includes("Does ToolDrawer have a tool to transcribe a voice memo?"),
      "/docs missing find_tool example prompt"
    );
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
assert(init.serverInfo?.version === "0.4.0", `serverInfo.version expected 0.4.0, got ${init.serverInfo?.version}`);
console.log("Initialize OK:", init.serverInfo);

// 6. MCP tools/list + annotations
const toolsResult = await rpc("tools/list", {}, 2);
assert(
  Array.isArray(toolsResult.tools) && toolsResult.tools.length === EXPECTED_TOOLS.length,
  `Expected ${EXPECTED_TOOLS.length} tools, got ${toolsResult.tools?.length}`
);
const toolNames = toolsResult.tools.map((t) => t.name);
for (const expected of EXPECTED_TOOLS) {
  assert(toolNames.includes(expected), `tools/list missing ${expected}`);
}

for (const tool of toolsResult.tools) {
  assert(typeof tool.title === "string" && tool.title.length > 0, `${tool.name} missing title`);
  assert(typeof tool.description === "string" && tool.description.length > 0, `${tool.name} missing description`);
  assert(tool.inputSchema?.type === "object", `${tool.name} inputSchema must be an object schema`);
  assert(tool.annotations?.readOnlyHint === true, `${tool.name} readOnlyHint !== true`);
  assert(tool.annotations?.destructiveHint === false, `${tool.name} destructiveHint !== false`);
  assert(tool.annotations?.idempotentHint === true, `${tool.name} idempotentHint !== true`);
  assert(tool.annotations?.openWorldHint === false, `${tool.name} openWorldHint !== false`);
  if (UI_TOOLS.includes(tool.name)) {
    assert(
      tool._meta?.ui?.resourceUri?.startsWith("ui://tooldrawer/"),
      `${tool.name} resourceUri should use ui://tooldrawer/`
    );
    assert(
      tool._meta?.["ui/resourceUri"] === tool._meta.ui.resourceUri,
      `${tool.name} missing matching _meta["ui/resourceUri"]`
    );
  } else {
    assert(!tool._meta?.ui, `${tool.name} is a text-only discovery tool and must not declare a UI resource`);
  }
}
const openToolDef = toolsResult.tools.find((t) => t.name === "open_tool");
assert(
  Array.isArray(openToolDef.inputSchema?.required) && openToolDef.inputSchema.required.includes("tool_id"),
  "open_tool must require tool_id"
);
console.log("Tools & annotations OK:", toolNames.join(", "));

// 7. MCP resources/list (default Claude UA & OpenAI UA) + CSP checks
const resources = await rpc("resources/list", {}, 3);
assert(Array.isArray(resources.resources) && resources.resources.length === 1, "Expected 1 UI resource");
const resItem = resources.resources[0];
const uiUri = resItem.uri;
assert(uiUri.startsWith("ui://tooldrawer/"), `Expected ui://tooldrawer/ URI, got ${uiUri}`);
const uiMeta = resItem._meta?.ui;
assert(uiMeta?.domain?.endsWith(".claudemcpcontent.com"), "Missing pinned Claude domain");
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
const openaiMeta = openaiResources.resources[0]._meta;
assert(openaiMeta?.ui?.domain === undefined, "OpenAI response must omit _meta.ui.domain");
assert(openaiMeta?.["openai/widgetCSP"], "OpenAI response must include openai/widgetCSP");
assertNoUnpkg(openaiMeta["openai/widgetCSP"].connect_domains, "openai/widgetCSP.connect_domains");
assertNoUnpkg(openaiMeta["openai/widgetCSP"].resource_domains, "openai/widgetCSP.resource_domains");
console.log("OpenAI resource meta & widgetCSP OK");

// 8. MCP resources/read for current ui://tooldrawer/... AND legacy ui://pocketgpu/app.html
const readCurrent = await rpc("resources/read", { uri: uiUri }, 5);
const currentHtml = readCurrent.contents?.[0]?.text || "";
assert(currentHtml.length > 500, "UI resource HTML unexpectedly short");
assert(!currentHtml.includes("/*__INLINE_APP_JS__*/"), "UI resource still has unbuilt JS placeholder");
assertNoUnpkg(readCurrent.contents[0]._meta.ui.csp.connectDomains, "resources/read connectDomains");
assertNoUnpkg(readCurrent.contents[0]._meta.ui.csp.resourceDomains, "resources/read resourceDomains");
console.log("Current resources/read OK:", uiUri, currentHtml.length, "bytes");

const readLegacy = await rpc("resources/read", { uri: "ui://pocketgpu/app.html" }, 6);
const legacyHtml = readLegacy.contents?.[0]?.text || "";
assert(legacyHtml === currentHtml, "Legacy ui://pocketgpu/app.html did not return latest UI HTML");
console.log("Legacy resources/read fallback OK: ui://pocketgpu/app.html");

// 9. MCP tools/call fallback webUrl checks
const voiceCall = await rpc(
  "tools/call",
  { name: "read_aloud", arguments: { text: "Hello ToolDrawer", voice: "af_bella" } },
  7
);
const voicePayload = JSON.parse(voiceCall.content[0].text);
assert(voicePayload.tab === "voice", "read_aloud did not target voice tab");
assert(
  typeof voicePayload.webUrl === "string" && voicePayload.webUrl.startsWith(`${ORIGIN}/voice`),
  `read_aloud webUrl expected ${ORIGIN}/voice..., got ${voicePayload.webUrl}`
);
const voiceUrl = new URL(voicePayload.webUrl);
assert(voiceUrl.searchParams.get("text") === "Hello ToolDrawer", "read_aloud webUrl missing text query param");
assert(voicePayload.note.includes("webUrl"), "read_aloud note should mention webUrl fallback");
assertUiMeta(voiceCall, "read_aloud");
console.log("tools/call read_aloud OK:", voicePayload.webUrl);

const txCall = await rpc("tools/call", { name: "transcribe_audio", arguments: {} }, 8);
const txPayload = JSON.parse(txCall.content[0].text);
assert(txPayload.tab === "transcribe", "transcribe_audio did not target transcribe tab");
assert(
  txPayload.webUrl === `${ORIGIN}/transcribe`,
  `transcribe_audio webUrl expected ${ORIGIN}/transcribe, got ${txPayload.webUrl}`
);
assert(txPayload.note.includes("webUrl"), "transcribe_audio note should mention webUrl fallback");
assertUiMeta(txCall, "transcribe_audio");
console.log("tools/call transcribe_audio OK:", txPayload.webUrl);

// 10. Dynamic discovery: find_tool
const findTx = await rpc("tools/call", { name: "find_tool", arguments: { query: "transcribe" } }, 9);
assert(!findTx._meta?.ui, "find_tool result must not request a UI iframe");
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
assert(Number.isInteger(findTxPayload.totalLive) && findTxPayload.totalLive >= 2, "find_tool totalLive should be >= 2");
assert(
  Number.isInteger(findTxPayload.totalCatalog) && findTxPayload.totalCatalog >= findTxPayload.totalLive,
  "find_tool totalCatalog should be >= totalLive"
);
assert(typeof findTxPayload.note === "string" && findTxPayload.note.length > 0, "find_tool missing note");
console.log("tools/call find_tool(transcribe) OK:", findTxPayload.readyNow.map((t) => t.id).join(", "));

const findBg = await rpc("tools/call", { name: "find_tool", arguments: { query: "background" } }, 10);
const findBgPayload = parseToolText(findBg, "find_tool(background)");
assert(
  Array.isArray(findBgPayload.readyNow) && findBgPayload.readyNow.some((t) => t.id === "cutout"),
  `find_tool(background) readyNow missing cutout: ${JSON.stringify(findBgPayload.readyNow)}`
);
console.log("tools/call find_tool(background) OK:", findBgPayload.readyNow.map((t) => t.id).join(", "));

const findAll = await rpc("tools/call", { name: "find_tool", arguments: {} }, 11);
const findAllPayload = parseToolText(findAll, "find_tool()");
assert(
  findAllPayload.readyNow.some((t) => t.id === "voice") && findAllPayload.readyNow.some((t) => t.id === "transcribe"),
  "find_tool with empty query should list voice and transcribe as ready"
);
console.log("tools/call find_tool() OK:", findAllPayload.totalLive, "live of", findAllPayload.totalCatalog);

// 11. Dynamic launch: open_tool
const openVoice = await rpc(
  "tools/call",
  { name: "open_tool", arguments: { tool_id: "voice", text: "Hello" } },
  12
);
const openVoicePayload = parseToolText(openVoice, "open_tool(voice)");
assert(openVoicePayload.tab === "voice", `open_tool(voice) tab expected voice, got ${openVoicePayload.tab}`);
assert(openVoicePayload.text === "Hello", "open_tool(voice) should pass text through");
assert(
  typeof openVoicePayload.webUrl === "string" && openVoicePayload.webUrl.startsWith(`${ORIGIN}/voice`),
  `open_tool(voice) webUrl expected ${ORIGIN}/voice..., got ${openVoicePayload.webUrl}`
);
assertUiMeta(openVoice, "open_tool(voice)");
console.log("tools/call open_tool(voice) OK:", openVoicePayload.webUrl);

const openTx = await rpc("tools/call", { name: "open_tool", arguments: { tool_id: "transcribe" } }, 13);
const openTxPayload = parseToolText(openTx, "open_tool(transcribe)");
assert(openTxPayload.tab === "transcribe", `open_tool(transcribe) tab expected transcribe, got ${openTxPayload.tab}`);
assertUiMeta(openTx, "open_tool(transcribe)");
console.log("tools/call open_tool(transcribe) OK:", openTxPayload.webUrl);

for(const id of additions) {
  assert(findAllPayload.readyNow.some(t=>t.id===id), "Missing live tool "+id);
  const opened=await rpc("tools/call",{name:"open_tool",arguments:{tool_id:id}},14);
  const result=parseToolText(opened,"open_tool("+id+")");
  assert(result.tab===id && result.webUrl===ORIGIN+"/"+id, "Bad launch "+id);
  assertUiMeta(opened,id);
}
const openSoon = await rpc("tools/call", { name: "open_tool", arguments: { tool_id: "upscale" } }, 14);
const openSoonPayload = parseToolText(openSoon, "open_tool(upscale)");
assert(openSoonPayload.status === "soon", `open_tool(upscale) status expected soon, got ${openSoonPayload.status}`);
assert(openSoonPayload.tab === undefined, "open_tool(upscale) must not target a UI tab");
assert(
  Array.isArray(openSoonPayload.liveTools) && openSoonPayload.liveTools.some((t) => t.id === "voice"),
  "open_tool(upscale) should list currently live tools"
);
assert(openSoonPayload.drawerUrl === `${ORIGIN}/#drawer`, `open_tool(upscale) drawerUrl expected ${ORIGIN}/#drawer`);
console.log("tools/call open_tool(upscale) OK: status soon");

const openMissing = await rpc("tools/call", { name: "open_tool", arguments: { tool_id: "no-such-tool-xyz" } }, 15);
const openMissingPayload = parseToolText(openMissing, "open_tool(no-such-tool-xyz)");
assert(openMissingPayload.status === "not_found", "open_tool with unknown id should return status not_found");
assert(
  Array.isArray(openMissingPayload.suggestions) && openMissingPayload.suggestions.length > 0,
  "open_tool with unknown id should suggest live tools"
);
console.log("tools/call open_tool(unknown) OK: suggested", openMissingPayload.suggestions.map((t) => t.id).join(", "));

console.log("ALL TOOLDRAWER SMOKE CHECKS PASSED");
