const BASE = process.env.POCKETGPU_URL || "https://pocketgpu.example.com";

async function rpc(method, params = {}, id = 1) {
  const res = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  if (!res.ok) throw new Error(`${method} HTTP ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error(`${method} RPC error: ${JSON.stringify(data.error)}`);
  return data.result;
}

const health = await (await fetch(`${BASE}/health`)).json();
console.log("Health:", health);
if (!health.ok) throw new Error("Health check failed");

const llms = await (await fetch(`${BASE}/llms.txt`)).text();
if (!llms.includes("read_aloud") || !llms.includes("transcribe_audio")) {
  throw new Error("llms.txt missing tools");
}
console.log("llms.txt OK:", llms.length, "bytes");

const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {} }, 1);
console.log("Initialize:", init.serverInfo);

const tools = await rpc("tools/list", {}, 2);
console.log("Tools:", tools.tools.map((t) => t.name));
if (tools.tools.length !== 2) throw new Error("Expected 2 tools");

const resources = await rpc("resources/list", {}, 3);
const uiMeta = resources.resources[0]._meta.ui;
console.log("Pinned Claude domain:", uiMeta.domain);
if (!uiMeta.domain.endsWith(".claudemcpcontent.com")) throw new Error("Missing pinned Claude domain");

const uiUri = resources.resources[0].uri;
const readRes = await rpc("resources/read", { uri: uiUri }, 4);
const html = readRes.contents[0].text;
if (html.includes("/*__INLINE_APP_JS__*/") || !html.includes("Kokoro Voice Studio")) {
  throw new Error("Missing Kokoro Voice Studio in UI resource");
}
console.log("UI resource OK:", uiUri, html.length, "bytes");

const voiceCall = await rpc("tools/call", { name: "read_aloud", arguments: { text: "Hello Pocket GPU" } }, 5);
const voicePayload = JSON.parse(voiceCall.content[0].text);
if (voicePayload.tab !== "voice") throw new Error("read_aloud did not target voice tab");

const txCall = await rpc("tools/call", { name: "transcribe_audio", arguments: {} }, 6);
const txPayload = JSON.parse(txCall.content[0].text);
if (txPayload.tab !== "transcribe") throw new Error("transcribe_audio did not target transcribe tab");

console.log("ALL POCKETGPU LIVE CHECKS PASSED");
