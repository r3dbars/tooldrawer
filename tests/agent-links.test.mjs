import test from "node:test";
import assert from "node:assert/strict";
import { agentIndex, fullReference, toolMarkdown } from "../src/worker/discovery.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { KOKORO_VOICES } from "../src/tools/kokoro-voices.js";
import { buildVoiceWebUrl } from "../src/voice-url.js";

const site = "https://tooldrawer.app";
const sentence = "The red kite sailed over the dunes.";
const tool = id => TOOLS_CATALOG.find(entry => entry.id === id);
const example = text => new URL(/^Example: (\S+)$/m.exec(text)[1]);

test("the agent index and the voice guide document a link that opens Text to Speech with the text loaded", () => {
  for (const text of [agentIndex(site), toolMarkdown(tool("voice"), site)]) {
    assert.ok(text.includes("`" + site + "/voice#text=<percent-encoded text>`"));
    const link = example(text);
    assert.equal(link.origin + link.pathname, site + "/voice");
    // The page reads the script from the fragment and the narrator from the query.
    assert.equal(new URLSearchParams(link.hash.slice(1)).get("text"), sentence);
    assert.equal(link.searchParams.get("voice"), "bm_george");
    assert.equal(link.searchParams.has("text"), false);
    for (const voice of KOKORO_VOICES) assert.ok(text.includes("`" + voice.id + "`"), voice.id);
  }
});

test("the documented link carries the same script and narrator as the link the connector returns", () => {
  const documented = example(agentIndex(site));
  const built = new URL(buildVoiceWebUrl(site, sentence, "bm_george"));
  assert.equal(documented.pathname, built.pathname);
  assert.equal(documented.search, built.search);
  assert.equal(new URLSearchParams(documented.hash.slice(1)).get("text"),
    new URLSearchParams(built.hash.slice(1)).get("text"));
});

test("the link section uses the requesting origin and appears only on tools that read a link", () => {
  const origin = "https://preview.example";
  const index = agentIndex(origin);
  assert.ok(index.includes("## Open a tool from a link"));
  assert.ok(index.includes("`" + origin + "/youtube#youtube=<11-character video ID>`"));
  assert.ok(index.indexOf("## Open a tool from a link") < index.indexOf("## Tools"));
  assert.ok(toolMarkdown(tool("youtube"), origin).includes("`" + origin + "/youtube#youtube=<11-character video ID>`"));
  assert.ok(!toolMarkdown(tool("cutout"), origin).includes("Open from a link"));
  assert.ok(fullReference(origin).includes("### Open from a link, with nothing installed"));
});
