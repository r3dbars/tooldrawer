// Run against a local Worker or an explicitly selected shared preview.
// The SDK handles negotiation and transport. This test never executes returned HTML.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const endpoint = new URL("/mcp", process.argv[2] || "http://127.0.0.1:8787");
const client = new Client({ name: "tooldrawer-qa", version: "1.0.0" });
const tabs = {
  read_aloud: "voice",
  transcribe_audio: "transcribe",
  clean_audio: "clean-audio",
  cutout: "cutout",
  upscale: "upscale",
  edit_video: "edit-video",
  add_captions: "add-captions",
  reframe_video: "reframe-video",
  find_moments: "find-moments",
  identify_speakers: "identify-speakers",
  remove_music: "remove-music",
};
const modes = {};
const prompts = {
  "add-captions": "Add word-by-word captions to an English video.",
  "edit-video": "Remove the ums and long pauses from my interview video.",
  "reframe-video": "Turn my wide interview video into a vertical one that follows the speaker.",
  "find-moments": "Find the moments in my video where someone holds up a red shoe.",
  "identify-speakers": "Identify who spoke when in my podcast recording.",
  "remove-music": "Remove the background music from my video and keep the voice.",
  upscale: "Enlarge this tiny photo",
  voice: "Read my draft aloud",
  transcribe: "Turn this voice memo into a transcript",
  "clean-audio": "Remove background chatter from my voice memo",
  cutout: "Turn this photo into a transparent PNG",
};
const inputs = {
  read_aloud: { text: "The red kite flew home.", voice: "af_bella" },
};
try {
  await client.connect(new StreamableHTTPClientTransport(endpoint));
  const { tools } = await client.listTools();
  const listed = [...new Set(Object.keys(tabs).map(name => modes[name]?.[0] ?? name))];
  assert.equal(listed.length, Object.keys(tabs).length - Object.keys(modes).length);
  assert.deepEqual(tools.map(t => t.name).sort(), [...listed, "find_tool", "open_tool"].sort());
  const { resources } = await client.listResources();
  assert.equal(resources.length, 1);
  const [{ uri }] = resources;
  const { contents: [app] } = await client.readResource({ uri });
  assert.equal(app.mimeType, "text/html;profile=mcp-app");
  assert.equal(uri, "ui://tooldrawer/app-" + createHash("sha256").update(app.text).digest("hex").slice(0, 8) + ".html");

  async function callTool(name, args) {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, name);
    assert.deepEqual(result.structuredContent, JSON.parse(result.content[0].text));
    if (name === "find_tool") assert.ok(!result._meta?.ui);
    else {
      assert.equal(result._meta.ui.resourceUri, uri);
      assert.equal(result._meta["openai/outputTemplate"], uri);
    }
    return result.structuredContent;
  }
  const catalog = await callTool("find_tool", {});
  const requested = await callTool("find_tool", { query: "Which ToolDrawer tools are ready?" });
  assert.deepEqual(requested.readyNow.map(t => t.id).sort(), Object.values(tabs).sort());
  const directory = await (await fetch(new URL("/tools.json", endpoint))).json();
  assert.equal(directory.mcpUrl, "https://tooldrawer.app/mcp");
  const browserOnly = directory.tools.filter(t => t.hostedMcp === false);
  assert.deepEqual(browserOnly, []);
  assert.deepEqual(directory.tools.map(t => t.id).sort(), Object.values(tabs).sort());
  assert.deepEqual(catalog.readyNow.map(t => t.id).sort(), Object.values(tabs).sort());
  let calls = 0;
  for (const [name, tab] of Object.entries(tabs)) {
    const [call, mode] = modes[name] ?? [name];
    const args = inputs[name] || {};
    const { readyNow: [entry] } = await callTool("find_tool", { query: prompts[tab] });
    assert.equal(entry?.id, tab, prompts[tab]);
    assert.deepEqual(entry, catalog.readyNow.find(t => t.id === tab));
    assert.equal(entry.mcpToolName, call);
    assert.deepEqual(entry.mcpArgs, mode ? { mode } : undefined);
    assert.deepEqual(entry.openArgs, { tool_id: tab });
    const published = directory.tools.find(t => t.id === tab);
    assert.equal(published.mcpToolName, call);
    assert.deepEqual(published.mcpArgs, entry.mcpArgs);
    assert.equal(published.webUrl, entry.webUrl);
    assert.deepEqual(published.openArgs, entry.openArgs);
    assert.deepEqual(published.inputSchema, tools.find(t => t.name === call).inputSchema);
    assert.ok(published.examplePrompt && published.description);
    assert.equal(entry.webUrl, endpoint.origin + "/" + tab);
    const launches = [[call, { ...args, ...entry.mcpArgs }], ["open_tool", { ...entry.openArgs, ...args }], ...(mode ? [[name, {}]] : [])];
    for (const [method, input] of launches) {
      calls++;
      const output = await callTool(method, input);
      assert.equal(output.tab, tab);
      assert.match(output.note, /press Play|sample|Review text|Set up chapters|Continue/, method);
      const fallback = new URL(output.webUrl);
      assert.equal(fallback.origin + fallback.pathname, entry.webUrl);
      for (const [key, value] of Object.entries(args)) assert.equal(output[key], value);
    }
  }
  assert.equal(calls, 2 * Object.keys(tabs).length + Object.keys(modes).length);
  console.log(`SDK verified discovery and ${calls} panel calls: ${listed.length} listed calls, ${Object.keys(modes).length} modes, their old names, and every tool through open_tool, and`, uri);
} finally {
  await client.close();
}
