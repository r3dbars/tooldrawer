// Run against a local Worker or an explicitly selected shared preview.
// The SDK handles negotiation and transport. This test never executes returned HTML.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const endpoint = new URL("/mcp", process.argv[2] || "http://127.0.0.1:8787");
const client = new Client({ name: "tooldrawer-qa", version: "1.0.0" });
const tabs = {
  read_aloud: "voice", transcribe_audio: "transcribe", redact: "redact", clean_audio: "clean-audio",
  cutout: "cutout", extract: "extract", spreadsheet: "spreadsheet", caption: "caption",
  audiobook: "audiobook", clip: "clip",
  trace: "trace",
  erase: "erase",
  compare: "compare",
  client_check: "client-check",
  fit_thread: "fit-thread",
  dumpling: "dumpling",
  attention: "attention",
  charts: "charts",
  grab: "grab",
  whiteboard: "whiteboard",
  takes: "takes",
  upscale: "upscale",
  cluster: "cluster",
  find_source: "find-source",
  private_copy: "private-copy",
  clip_proof: "clip-proof",
  missing_receipts: "missing-receipts",
  blur_faces: "blur-faces",
  support_ticket: "support-ticket",
  compare_estimates: "compare-estimates",
  speaker_turns: "speaker-turns",
  product_photos: "product-photos",
  searchable_pdf: "searchable-pdf",
  bleep: "bleep",
  clean_contacts: "clean-contacts",
  feedback: "feedback",
  translate_subtitles: "translate-subtitles",
  edit_audio: "edit-audio",
  fill_forms: "fill-forms",
  find_screenshot: "find-screenshot",
  handwriting: "handwriting",
  listening_queue: "listening-queue",
  find_sound: "find-sound",
  depth_pop: "depth-pop",
  split_song: "split-song",
};
// These exercise ToolDrawer discovery, separate from a chat model choosing a tool.
// Absorbed calls (src/tools/call-modes.js): tools/list offers the call and mode, and
// the old name still opens the same panel.
const modes = {
  clip_proof: ["clip", "context"], grab: ["cutout", "object"], handwriting: ["extract", "handwriting"],
  compare_estimates: ["compare", "estimates"], feedback: ["cluster", "feedback"],
  find_screenshot: ["find_source", "screenshots"], bleep: ["edit_audio", "mute"],
};
const prompts = {
  "split-song": "Split a song into vocals, drums and bass",
  "depth-pop": "Turn my photo into a 3D tilting view",
  "find-source": "Which of these PDFs says installation is included? Show me the page.",
  "private-copy": "Hide client names and contact details across these files but keep the same aliases throughout.",
  "clip-proof": "Find where we promised Friday in this call and give me the audio with a few seconds of context.",
  "missing-receipts": "Match my receipts to this card CSV and show what is missing.",
  "blur-faces": "Blur everyone except the person I select in these photos.",
  "support-ticket": "Turn these screenshots into a bug report and cover my account details.",
  "compare-estimates": "Which of these three bids left out cleanup or delivery?",
  "speaker-turns": "Pull out only the customer's comments from this recording.",
  "product-photos": "Put all these product photos on a white background at the same size.",
  "searchable-pdf": "Make these scanned pages into one PDF where I can search and copy words.",
  "bleep": "Mute every time I say my address in this recording.",
  "clean-contacts": "Find duplicate contacts in my CSV even if the company name is spelled differently.",
  "feedback": "Group these survey replies by complaint and show me the quotes behind each group.",
  "translate-subtitles": "Turn this Spanish clip into English subtitles and keep the timing.",
  "edit-audio": "Delete my false starts and keep the good take.",
  "fill-forms": "Fill the same details into these five PDF forms and let me review them.",
  "find-screenshot": "Find the screenshot with a blue chart about renewals in these images.",
  "handwriting": "Turn this photo of my handwritten recipe into editable text.",
  "listening-queue": "Read these selected sections from three PDFs as one chaptered recording.",
  "find-sound": "Find every burst of applause in this recording.",
  attention: "Predict attention on my landing page",
  charts: "Extract charts from a PDF report",
  grab: "Tap to cut out one object in my photo",
  whiteboard: "Straighten my whiteboard photo",
  takes: "Find thumbs up markers in my video",
  upscale: "Enlarge this tiny photo",
  cluster: "Sort my ideas by topic",
  trace: "Make a coloring sheet from my toy photo",
  erase: "Erase a leash from my photo",
  compare: "Compare two versions of an estimate",
  "client-check": "Check a proposal for the wrong client",
  "fit-thread": "Find relevant messages in a long thread",
  dumpling: "Make a dumpling reaction GIF from my selfie",
  voice: "Read my draft aloud",
  transcribe: "Turn this voice memo into a transcript",
  redact: "Hide contact details in a screenshot",
  "clean-audio": "Remove background chatter from my voice memo",
  cutout: "Turn this photo into a transparent PNG",
  extract: "Read the text in this image",
  spreadsheet: "Extract the totals from these receipts",
  caption: "Subtitle my clip",
  audiobook: "Read this ebook aloud",
  clip: "Find a quote in my voice memo",
};
const inputs = {
  cluster: { text: "Book flights.\nBook a hotel." },
  read_aloud: { text: "The red kite flew home.", voice: "af_bella" },
  redact: { text: "demo@example.invalid" },
  audiobook: { text: "Chapter one. The red kite flew home." },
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
  // /tools.json keeps YouTube Transcript as browser or CLI only (src/edition.js hostedMcpOmits).
  const browserOnly = directory.tools.filter(t => t.hostedMcp === false);
  assert.deepEqual(browserOnly.map(t => t.id), ["youtube"]);
  assert.ok(!browserOnly[0].mcpToolName && !browserOnly[0].openArgs && !browserOnly[0].inputSchema && browserOnly[0].cliCommand);
  assert.deepEqual(directory.tools.filter(t => t.hostedMcp !== false).map(t => t.id).sort(), Object.values(tabs).sort());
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
