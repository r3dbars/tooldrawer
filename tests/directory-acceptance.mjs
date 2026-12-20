// MCP-level acceptance for the two directory submissions:
//   - the focused Claude endpoint, /mcp/claude, every tool in src/edition.js
//   - the ChatGPT review test cases in plugin/plugin.json, on /mcp
// Usage: node tests/directory-acceptance.mjs [origin]   (default http://127.0.0.1:8787)
// Read-only. Every request carries X-ToolDrawer-Probe: smoke, sends synthetic
// arguments only and never executes the returned HTML. Safe against production.
// This proves the protocol contract. It cannot show that a signed-in Claude or
// ChatGPT client picked the tool or rendered the panel; see docs/directory-acceptance.md.
import { deepStrictEqual } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { directoryIds, hostedMcpOmits } from "../src/edition.js";
import { TOOL_REGISTRY } from "../src/tools/registry.js";
import { listedCall } from "../src/tools/call-modes.js";

const ORIGIN = new URL(process.argv[2] || process.env.TOOLDRAWER_URL || "http://127.0.0.1:8787").origin;
const UI_MIME = "text/html;profile=mcp-app";
const UA = { claude: "Claude-directory-QA", chatgpt: "ChatGPT-User/1.0 OpenAI directory-QA", neutral: "directory-QA" };
const failures = [];
const warnings = [];
let checks = 0;

function check(condition, message) {
  checks++;
  if (!condition) failures.push(message);
  return condition;
}

async function rpcResponse(path, method, params = {}, ua = UA.neutral) {
  const res = await fetch(ORIGIN + path, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": ua, "X-ToolDrawer-Probe": "smoke" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw Error(`${path} ${method} HTTP ${res.status}`);
  return res.json();
}

async function rpc(path, method, params, ua) {
  const body = await rpcResponse(path, method, params, ua);
  if (body.error) throw Error(`${path} ${method} ${params?.name || ""} RPC error ${JSON.stringify(body.error)}`);
  return body.result;
}

const byId = id => TOOL_REGISTRY.find(t => t.id === id);
const claudeDomain = path => createHash("sha256").update(ORIGIN + path).digest("hex").slice(0, 32) + ".claudemcpcontent.com";

// Prompts mirror the review table in docs/connector-submission.md. They check
// ToolDrawer's own search, which a host may call when unsure. They do not
// predict which tool a chat model chooses.
const CLAUDE_CASES = {
  transcribe: { prompt: "Open ToolDrawer to transcribe a voice memo." },
  youtube: { prompt: "Get the transcript of this YouTube video." },
  extract: { prompt: "Open ToolDrawer to extract text from a scan." },
  spreadsheet: { prompt: "Open ToolDrawer to turn receipts into a CSV." },
  redact: { prompt: "Open ToolDrawer to hide contact details in a screenshot.", args: { text: "Write to river.stone@example.org or 555-0142." } },
  compare: { prompt: "Compare two versions of an estimate.", args: { text: "Installation is included." } },
  "client-check": { prompt: "Find the wrong client name in a proposal.", args: { text: "Proposal for Juniper Bakery." } },
  "fit-thread": { prompt: "Pick the messages I need to hand off a conversation.", args: { text: "Mara: the launch moved to Friday." } },
  cluster: { prompt: "Group feedback by topic.", args: { text: "Delivery was slow\nPrices went up" } },
  "clean-contacts": { prompt: "Find duplicate contacts in my CSV even if the company name is spelled differently." },
  "missing-receipts": { prompt: "Match my receipts to this card CSV and show what is missing." },
  "find-source": { prompt: "Which of these PDFs says installation is included? Show me the page." },
  "private-copy": { prompt: "Hide client names and contact details across these files but keep the same aliases throughout." },
  "support-ticket": { prompt: "Turn these screenshots into a bug report and cover my account details." },
  "compare-estimates": { prompt: "Which of these three bids left out cleanup or delivery?" },
  feedback: { prompt: "Group these survey replies by complaint and show me the quotes behind each group." },
  "fill-forms": { prompt: "Fill the same details into these five PDF forms and let me review them." },
};

function checkAnnotations(tool, label) {
  const a = tool.annotations || {};
  check(typeof tool.title === "string" && tool.title.length > 0, `${label}: ${tool.name} missing title`);
  check(typeof tool.description === "string" && tool.description.length > 20, `${label}: ${tool.name} missing description`);
  check(a.readOnlyHint === true, `${label}: ${tool.name} readOnlyHint must be true`);
  check(a.destructiveHint === false, `${label}: ${tool.name} destructiveHint must be explicitly false`);
  check(typeof a.idempotentHint === "boolean", `${label}: ${tool.name} idempotentHint must be explicit`);
  check(a.openWorldHint === false, `${label}: ${tool.name} unexpected openWorldHint ${a.openWorldHint}`);
  check(tool.inputSchema?.type === "object" && tool.inputSchema.additionalProperties === false,
    `${label}: ${tool.name} schema must reject undeclared inputs`);
  for (const key of ["file", "url", "attachment", "path"])
    check(!(key in (tool.inputSchema?.properties || {})), `${label}: ${tool.name} schema must not accept ${key}`);
}

async function checkResource(path, label) {
  const list = {};
  for (const [host, ua] of Object.entries(UA)) {
    const { resources } = await rpc(path, "resources/list", {}, ua);
    check(resources.length === 1, `${label}: expected one UI resource for ${host}`);
    list[host] = resources[0];
  }
  const uri = list.claude.uri;
  check(Object.values(list).every(r => r.uri === uri), `${label}: resource URI must not depend on the client`);
  check(list.claude.mimeType === UI_MIME, `${label}: resource MIME ${list.claude.mimeType}`);
  check(list.claude._meta.ui.domain === claudeDomain(path), `${label}: Claude UI domain must hash ${ORIGIN + path}`);
  if (path === "/mcp/claude") {
    // The focused endpoint serves Claude only, so every client gets Claude metadata.
    for (const host of ["chatgpt", "neutral"])
      deepStrictEqual(list[host]._meta, list.claude._meta, `${label}: focused metadata must not depend on the client`);
  } else {
    check(list.chatgpt._meta.ui.domain === "https://tooldrawer.app", `${label}: ChatGPT ui.domain must be https://tooldrawer.app`);
    check(list.chatgpt._meta["openai/widgetDomain"] === "https://tooldrawer.app", `${label}: openai/widgetDomain`);
    check(list.chatgpt._meta["openai/widgetCSP"]?.connect_domains?.length > 0, `${label}: openai/widgetCSP`);
    check(!list.neutral._meta.ui.domain && !list.neutral._meta["openai/widgetDomain"], `${label}: unknown client must get neutral metadata`);
  }
  for (const [host, ua] of Object.entries(UA)) {
    const { contents: [app] } = await rpc(path, "resources/read", { uri }, ua);
    check(app.uri === uri && app.mimeType === UI_MIME, `${label}: resources/read(${host}) returns the listed resource`);
    deepStrictEqual(app._meta, list[host]._meta, `${label}: list and read metadata differ for ${host}`);
    const hash = createHash("sha256").update(app.text).digest("hex").slice(0, 8);
    check(uri.endsWith("-" + hash + ".html"), `${label}: URI ${uri} must match the served HTML hash ${hash}`);
    check(/<script\b[^>]*>\s*[^\s<]/i.test(app.text) && !/<script\b[^>]*\ssrc\s*=/i.test(app.text), `${label}: scripts must be inline`);
    check(app.text.includes("ui/notifications/tool-result"), `${label}: panel must handle tool results`);
  }
  const csp = list.claude._meta.ui.csp;
  if (path !== "/mcp/claude") return uri;
  const outside = [...new Set([...csp.connectDomains, ...csp.resourceDomains])]
    .filter(o => !/^https:\/\/(models\.)?tooldrawer\.app$/.test(o) && o !== ORIGIN);
  if (outside.length) warnings.push(`${label}: panel CSP allows third-party origins ${outside.join(", ")}`);
  return uri;
}

function checkPanel(result, label, uri, tab, path, { openai = false, text } = {}) {
  if (!check(!result.isError, `${label}: tool error`)) return;
  const payload = result.structuredContent;
  check(result.content?.[0]?.type === "text", `${label}: missing text block for clients without structured content`);
  deepStrictEqual(JSON.parse(result.content[0].text), payload, `${label}: text and structured content differ`);
  check(payload.tab === tab, `${label}: expected panel ${tab}, got ${payload.tab}`);
  check(result._meta?.ui?.resourceUri === uri, `${label}: result must point at ${uri}`);
  if (openai) check(result._meta?.["openai/outputTemplate"] === uri, `${label}: openai/outputTemplate must be ${uri}`);
  const prefix = path === "/mcp/claude" ? "/claude/" : "/";
  const web = new URL(payload.webUrl);
  check(web.origin === ORIGIN && web.pathname === prefix + tab, `${label}: browser fallback ${payload.webUrl}`);
  check(/webUrl/.test(payload.note || ""), `${label}: note must explain the browser fallback`);
  check(!/[?#&](file|url)=/.test(payload.webUrl), `${label}: fallback must not carry file references`);
  if (text) check(payload.text === text, `${label}: chat text must reach the panel`);
}

async function expectRejected(path, name, args, why, ua) {
  const body = await rpcResponse(path, "tools/call", { name, arguments: args }, ua);
  check(body.error?.code === -32602 && !("result" in body), `${path} ${name} must reject ${why} with -32602`);
  check(!JSON.stringify(body).includes("fixture.invalid"), `${path} ${name} echoed a rejected value`);
}

async function claudeEdition() {
  const path = "/mcp/claude";
  const label = "Claude " + path;
  const init = await rpc(path, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "directory-qa", version: "1" } }, UA.claude);
  check(init.serverInfo?.name && init.capabilities?.tools, `${label}: initialize must advertise tools`);
  const { tools } = await rpc(path, "tools/list", {}, UA.claude);
  const expected = [...new Set(directoryIds.map(id => listedCall(byId(id)).name)), "find_tool", "open_tool"];
  deepStrictEqual(tools.map(t => t.name).sort(), [...expected].sort(), `${label}: tools/list must match src/edition.js`);
  check(tools.length === expected.length, `${label}: expected ${expected.length} tools, got ${tools.length}`);
  for (const tool of tools) checkAnnotations(tool, label);
  const uri = await checkResource(path, label);
  check(uri.startsWith("ui://tooldrawer/claude-"), `${label}: focused resource URI ${uri}`);
  for (const tool of tools) {
    if (tool.name === "find_tool") check(!tool._meta?.ui, `${label}: find_tool must stay text-only`);
    else check(tool._meta?.ui?.resourceUri === uri, `${label}: ${tool.name} must declare ${uri}`);
  }
  const all = (await rpc(path, "tools/call", { name: "find_tool", arguments: {} }, UA.claude)).structuredContent;
  deepStrictEqual(all.readyNow.map(t => t.id).sort(), [...directoryIds].sort(), `${label}: find_tool lists exactly the edition`);
  const rows = [];
  for (const id of directoryIds) {
    const { prompt, args = {} } = CLAUDE_CASES[id];
    const name = byId(id).mcpToolName;
    const direct = await rpc(path, "tools/call", { name, arguments: args }, UA.claude);
    checkPanel(direct, `${label} ${name}`, uri, id, path, { text: args.text });
    const routed = await rpc(path, "tools/call", { name: "open_tool", arguments: { tool_id: id, ...(args.text && { text: args.text }) } }, UA.claude);
    checkPanel(routed, `${label} open_tool(${id})`, uri, id, path, { text: args.text });
    const found = (await rpc(path, "tools/call", { name: "find_tool", arguments: { query: prompt } }, UA.claude)).structuredContent;
    const rank = found.readyNow.findIndex(t => t.id === id) + 1;
    check(rank > 0, `${label}: find_tool("${prompt}") must list ${id}`);
    if (rank !== 1) warnings.push(`${label}: find_tool ranks ${id} at ${rank || "absent"} for the review prompt; top is ${found.readyNow[0]?.id}`);
    rows.push([name, rank || "-"]);
  }
  const home = await rpc(path, "tools/call", { name: "open_tool", arguments: { tool_id: "home" } }, UA.claude);
  check(home.structuredContent.tab === "home" && home._meta.ui.resourceUri === uri, `${label}: open_tool(home) opens the library`);
  check(home.structuredContent.webUrl === ORIGIN + "/claude/home", `${label}: library fallback`);
  for (const name of ["read_aloud", "cutout", "clean_audio", "audiobook", "upscale"])
    await expectRejected(path, name, name === "read_aloud" ? { text: "Hello" } : {}, "a tool outside the edition", UA.claude);
  await expectRejected(path, "open_tool", { tool_id: "voice" }, "an out-of-edition tool_id", UA.claude);
  for (const tool of tools) for (const key of ["file", "url", "attachment"]) {
    const base = tool.name === "open_tool" ? { tool_id: "extract" } : {};
    await expectRejected(path, tool.name, { ...base, [key]: "https://fixture.invalid/synthetic" }, key, UA.claude);
  }
  check(!directoryIds.includes("youtube"), `${label}: youtube_transcript fetches third-party captions and must stay out of the edition (see docs/connector-submission.md)`);
  await expectRejected(path, "youtube_transcript", { youtube_url: "https://www.youtube.com/watch?v=abcDE123_-4" }, "a tool outside the edition", UA.claude);
  console.log(`${label}: ${tools.length} tools, resource ${uri}`);
  console.log("  review-prompt find_tool rank:", rows.map(r => r.join("=")).join(" "));
}

async function chatgptReview() {
  const path = "/mcp";
  const label = "ChatGPT " + path;
  const plugin = JSON.parse(readFileSync(new URL("../plugin/plugin.json", import.meta.url), "utf8"));
  const mcp = JSON.parse(readFileSync(new URL("../plugin/mcp.json", import.meta.url), "utf8"));
  check(mcp.mcpServers.tooldrawer.url === "https://tooldrawer.app/mcp", "plugin/mcp.json must point at the hosted /mcp");
  const { positive, negative } = plugin.extensions["com.openai"].review.test_cases;
  check(positive.length === 5 && negative.length === 3, "OpenAI review needs exactly five positive and three negative cases");
  for (const c of negative) check(!c.tools_triggered, `negative case "${c.prompt}" must trigger no tool`);
  const { tools } = await rpc(path, "tools/list", {}, UA.chatgpt);
  for (const tool of tools) checkAnnotations(tool, label);
  const uri = await checkResource(path, label);
  for (const c of positive) {
    const tool = tools.find(t => t.name === c.tools_triggered);
    if (!check(tool, `${label}: review case tool ${c.tools_triggered} missing`)) continue;
    const id = TOOL_REGISTRY.find(t => t.mcpToolName === tool.name).id;
    const quoted = c.prompt.match(/“([^”]+)”/)?.[1];
    const args = tool.name === "read_aloud" ? { text: quoted } : {};
    check(tool.name !== "read_aloud" || quoted, `${label}: read_aloud case needs a quoted script`);
    const result = await rpc(path, "tools/call", { name: tool.name, arguments: args }, UA.chatgpt);
    checkPanel(result, `${label} ${tool.name}`, uri, id, path, { openai: true, text: args.text });
    const routed = await rpc(path, "tools/call", { name: "open_tool", arguments: { tool_id: id, ...args } }, UA.chatgpt);
    checkPanel(routed, `${label} open_tool(${id})`, uri, id, path, { openai: true, text: args.text });
    const found = (await rpc(path, "tools/call", { name: "find_tool", arguments: { query: c.prompt } }, UA.chatgpt)).structuredContent;
    const rank = found.readyNow.findIndex(t => t.id === id) + 1;
    check(rank > 0, `${label}: find_tool("${c.prompt}") must list ${id}`);
    if (rank !== 1) warnings.push(`${label}: find_tool ranks ${id} at ${rank} for "${c.prompt}"`);
    console.log(`  case "${c.description}": ${tool.name} panel=${id} find_tool rank=${rank}`);
  }
  // §3.5: no third-party lookups. YouTube Transcript stays on the website and CLI (hostedMcpOmits).
  check(!JSON.stringify(tools).toLowerCase().includes("youtube"), `${label}: tools/list must not mention YouTube`);
  for (const id of hostedMcpOmits) {
    await expectRejected(path, byId(id).mcpToolName, {}, "a tool the hosted endpoint omits", UA.chatgpt);
    await expectRejected(path, "open_tool", { tool_id: id }, "an omitted tool_id", UA.chatgpt);
  }
  const yt = (await rpc(path, "tools/call", { name: "find_tool", arguments: { query: "Get the transcript of this YouTube video." } }, UA.chatgpt)).structuredContent;
  check(yt.readyNow.length === 0 && yt.unsupported === "youtube" && yt.note.includes(ORIGIN + "/youtube"),
    `${label}: find_tool must send a YouTube request to the browser link`);
  const csp = (await rpc(path, "resources/list", {}, UA.chatgpt)).resources[0]._meta["openai/widgetCSP"];
  check(![...csp.connect_domains, ...csp.resource_domains].includes("https://i.ytimg.com"), `${label}: CSP must not list i.ytimg.com`);
  const voice = (await rpc(path, "tools/call", { name: "read_aloud", arguments: { text: "The red kite sailed over the dunes." } }, UA.chatgpt)).structuredContent;
  check(!new URL(voice.webUrl).search.includes("kite"), `${label}: narration text must stay out of the fallback query string`);
  console.log(`${label}: ${positive.length} positive cases, ${negative.length} negative cases (host-only), resource ${uri}`);
}

try {
  console.log("Directory acceptance against", ORIGIN);
  const health = await (await fetch(ORIGIN + "/health", { headers: { "X-ToolDrawer-Probe": "smoke" } })).json();
  console.log("release", health.release, "build", health.app_build);
  await claudeEdition();
  await chatgptReview();
} catch (error) {
  failures.push(error.message);
}
for (const w of warnings) console.log("WARN", w);
if (failures.length) {
  for (const f of failures) console.error("FAIL", f);
  console.error(`${failures.length} of ${checks} checks failed`);
  process.exitCode = 1;
} else console.log(`DIRECTORY ACCEPTANCE PASSED: ${checks} checks, ${warnings.length} warnings`);
