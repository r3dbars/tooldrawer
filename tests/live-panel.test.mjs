import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker/index.js";
import { TOOL_REGISTRY } from "../src/tools/registry.js";

const endpoint = "https://tooldrawer.app/live-api/panel";
const get = (query, init) => worker.fetch(new Request(endpoint + query, init), {});

test("homepage chat uses fixed examples and the local panel without CORS", async () => {
  for (const id of ["voice", "transcribe", "clean-audio", "cutout", "upscale"]) {
    const response = await get("?tool=" + id, { headers: { "sec-fetch-site": "same-origin" } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.equal(response.headers.has("access-control-allow-origin"), false);
    const { panelHtml, offer } = await response.json();
    assert.match(panelHtml, /saveData:true/);
    assert.equal(offer.structuredContent.tab, id);
    if (id === "voice") assert.match(offer.structuredContent.text, /^A tiny radio/);
  }
  const head = await get("?tool=voice", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
});

test("homepage drawer opens any registry tool the way open_tool does, with no other arguments", async () => {
  for (const { id } of TOOL_REGISTRY) {
    const response = await get("?tool=" + encodeURIComponent(id), { headers: { "sec-fetch-site": "same-origin" } });
    assert.equal(response.status, 200, id);
    assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.equal(response.headers.has("access-control-allow-origin"), false);
    const { panelHtml, offer } = await response.json();
    assert.match(panelHtml, /saveData:true/);
    assert.equal(offer.structuredContent.tab, id, id);
  }
  // File and link tools open without a prefilled draft.
  for (const id of ["youtube", "redact", "blur-faces", "searchable-pdf", "bleep", "extract"]) {
    const { offer } = await (await get("?tool=" + id)).json();
    assert.equal(offer.structuredContent.tab, id);
    assert.equal(offer.structuredContent.text, undefined, id);
  }
});

test("every ask the homepage composer cycles opens a real registry tool", async () => {
  const source = readFileSync(new URL("../public/in-chat/drawer.js", import.meta.url), "utf8");
  const block = /export const ASKS = \[([\s\S]*?)\n\];/.exec(source)?.[1] ?? "";
  const asks = [...block.matchAll(/\{ text: '([^']+)', tool: '([^']+)' \}/g)].map(([, text, tool]) => ({ text, tool }));
  assert.deepEqual(asks.map(a => a.tool), ["voice", "transcribe", "cutout", "clean-audio", "upscale", "youtube"]);
  const ids = new Set(TOOL_REGISTRY.map(t => t.id));
  for (const { text, tool } of asks) {
    assert.ok(ids.has(tool), tool + " is not a registry tool");
    assert.match(text, /^Use ToolDrawer to .+\.$/);
    const { offer } = await (await get("?tool=" + tool)).json();
    assert.equal(offer.structuredContent.tab, tool);
  }
});

test("homepage chat rejects unknown tools, user arguments and cross-site calls", async () => {
  for (const query of [
    "", "?tool=", "?tool=nope", "?tool=home", "?tool=VOICE", "?tool=read_aloud", "?tool=%20voice",
    "?tool=voice&tool=voice", "?tool=redact&tool=redact", "?tool=voice&tool=redact",
    "?tool=voice&text=private", "?tool=redact&text=private", "?tool=youtube&youtube_url=https%3A%2F%2Fyoutu.be%2Fx",
    "?tool_id=redact", "?file=private",
  ]) {
    const response = await get(query);
    assert.equal(response.status, 400, query);
    assert.equal(await response.text(), "");
  }
  for (const method of ["POST", "PUT", "DELETE"]) {
    const response = await get("?tool=voice", { method, body: "private" });
    assert.equal(response.status, 405, method);
    assert.equal(response.headers.get("allow"), "GET, HEAD");
  }
  assert.equal((await get("?tool=redact", { method: "POST", body: "private" })).status, 405);
  for (const headers of [{ origin: "https://example.com" }, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }]) {
    assert.equal((await get("?tool=voice", { headers })).status, 403);
    assert.equal((await get("?tool=youtube", { headers })).status, 403);
  }
});

// YouTube Transcript is not in any hosted chat (src/edition.js hostedMcpOmits),
// so the chat comparison leaves it out and a YouTube link starts on the first tool.
test("the chat comparison offers the five hosted homepage tools", async () => {
  const url = "https://tooldrawer.app/compare-apps?tool=youtube";
  const html = await (await worker.fetch(new Request(url), {})).text();
  const select = html.match(/<select aria-label="Preview tool">(.+?)<\/select>/)[1];
  assert.deepEqual([...select.matchAll(/<option value="([^"]+)"/g)].map(m => m[1]),
    ["voice", "transcribe", "cutout", "clean-audio", "upscale"]);
  assert.ok(select.includes('value="voice" selected'));
  assert.ok(!html.includes('src="/youtube?comparison=1"'));
});
