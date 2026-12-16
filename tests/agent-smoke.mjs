import { appIconSvg } from "../src/brand.js";
// Exercise the actual served documents, including static assets and headers.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { HOSTED_MCP_URL } from "../src/connectors.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { guides } from "../src/guides.js";
import { examples } from "../src/examples.js";

const base = new URL(process.argv[2] || "http://127.0.0.1:8787");
const marker = "private-phrase-4256";
async function get(path, type, headers = {}) {
  const url = new URL(path, base);
  url.searchParams.set("text", marker);
  const response = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(10000) });
  assert.equal(response.status, 200, path);
  assert.equal(response.headers.get("content-type").split(";")[0], type, path);
  assert.ok(!JSON.stringify([...response.headers]).includes(marker));
  return response;
}

for (const [path, type] of [["/.well-known/ai-catalog.json", "application/ai-catalog+json"], ["/mcp/server-card", "application/mcp-server-card+json"]]) {
  const res = await get(path, type);
  const data = await res.json();
  if (path.startsWith("/.")) {
    assert.equal(data.entries[0].url, HOSTED_MCP_URL + "/server-card");
    assert.equal(data.entries[0].type, "application/mcp-server-card+json");
  } else {
    assert.deepEqual(data.remotes, [{ type: "streamable-http", url: HOSTED_MCP_URL }]);
  }
  const etag = res.headers.get("etag");
  assert.ok(etag);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const cached = await fetch(new URL(path, base), { headers: { "If-None-Match": etag } });
  assert.equal(cached.status, 304);
  assert.equal(await cached.text(), "");
}
const skillIndex = await (await get("/.well-known/agent-skills/index.json","application/json")).json();
const skill = skillIndex.skills.find(s => s.name === "tooldrawer");
assert.equal(skill.url, "/.well-known/agent-skills/tooldrawer/SKILL.md");
const skillText = await (await get(skill.url, "text/markdown")).text();
assert.equal(skill.digest, "sha256:" + createHash("sha256").update(skillText).digest("hex"));
assert.equal((await (await get("/favicon.svg", "image/svg+xml")).text()).trim(), appIconSvg);
const icon = Buffer.from(await (await get("/favicon.png", "image/png")).arrayBuffer());
assert.equal(icon.readUInt32BE(16), 96);
assert.equal(icon.readUInt32BE(20), 96);

const index = await (await get("/llms.txt", "text/plain")).text();
assert.equal(await (await get("/", "text/markdown", { accept: "text/markdown" })).text(), index);
const full = await (await get("/llms-full.txt", "text/plain")).text();
const json = await (await get("/tools.json", "application/json")).json();
assert.ok(![index, full, JSON.stringify(json)].some(text => text.includes(marker)));
for (const line of index.split("\n").filter(line => line.startsWith("- "))) {
  assert.match(line, /^- \[.+?\]\(https?:\/\/[^)]+\)/);
}
for (const { id, path, mcpToolName } of TOOLS_CATALOG.filter(t => t.status === "live")) {
  const tool = json.tools.find(t => t.id === id);
  assert.ok(skillText.includes("`" + mcpToolName + "`"));
  const md = await (await get(path + ".md", "text/markdown")).text();
  const html = await get(path, "text/html", { accept: "text/html, text/markdown;q=0.5" });
  assert.match(html.headers.get("vary"), /accept/i);
  assert.ok(html.headers.get("link").includes("<" + path + ".md>"));
  assert.equal(tool.guideUrl, new URL(path + ".md", base).href);
  const g = guides[id];
  for (const value of [g.input, g.output, g.limit, examples[id], g.answer]) {
    assert.ok(value && md.includes(value) && full.includes(value), id + " missing " + value);
  }
  assert.equal(tool.input, g.input);
  assert.equal(tool.output, g.output);
  assert.equal(tool.limitation, g.limit);
  await html.body.cancel();
}
console.log("Verified MCP discovery, skill digest, favicon, format negotiation and all tool references.");
