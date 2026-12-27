// Tool definition quality for both hosted MCP endpoints. A model picks a call
// from tools/list alone, so each definition must say what the person gets,
// which sibling to use instead where jobs overlap, and what every argument
// means. Directory graders score the same things. See docs/mcp-tools.md.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker/index.js";
import { ALL_TOOLS } from "../src/worker/mcp.js";
import { getToolById } from "../src/worker/catalog.js";

async function listTools(path) {
  const res = await worker.fetch(new Request("https://tooldrawer.app" + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  }), {}, { waitUntil() {}, passThroughOnException() {} });
  return JSON.parse(await res.text()).result.tools;
}

const full = await listTools("/mcp");
const focused = await listTools("/mcp/claude");
// Tools past the direct-list cap still answer by name, so they are checked with the rest.
const editions = [["/mcp", full], ["/mcp/claude", focused], ["every hosted call", ALL_TOOLS]];
const ALL_CALLS = new Set(ALL_TOOLS.map(t => t.name));

for (const [path, tools] of editions) {
  test(`${path} uses the same tool names as the catalog`, () => {
    for (const tool of tools) {
      if (tool.name === "find_tool" || tool.name === "open_tool") continue;
      assert.equal(tool.title, getToolById(tool.name).name, tool.name);
    }
  });
}

const sentences = text => text.split(/(?<=[.?]) (?=[A-Z])/);
const siblings = text => [...text.matchAll(/\buse ([a-z_]+)\b/g)].map(m => m[1]).filter(name => ALL_CALLS.has(name));
const STOP = new Set(("a an the and or of to in on for with by as at is are be it its this that from into your you " +
  "their them one each any all only then there more can use call user panel interactive opens chooses choose processed device " +
  "files file save").split(" "));
const purposeWords = text => new Set(sentences(text)[0].toLowerCase().match(/[a-z][a-z_]+/g).filter(w => !STOP.has(w)));
const overlap = (a, b) => {
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  return shared / (a.size + b.size - shared);
};

// Jobs a model could confuse. Each member names at least one sibling to use instead.
const FAMILIES = {
  audio: ["read_aloud", "transcribe_audio", "clean_audio", "identify_speakers", "remove_music"],
  // The calls that take a video of someone talking.
  footage: ["add_captions", "edit_video", "reframe_video", "find_moments", "transcribe_audio", "clean_audio"],
  images: ["cutout", "upscale"],
  meta: ["find_tool", "open_tool"],
};

test("every family member is served and names a sibling to use instead", () => {
  for (const [family, names] of Object.entries(FAMILIES)) {
    for (const name of names) {
      const tool = full.find(t => t.name === name);
      assert.ok(tool, `${family}: ${name} is not on /mcp`);
      assert.ok(siblings(tool.description).some(s => s !== name), `${name} names no sibling with "use <call>"`);
    }
  }
});

for (const [path, tools] of editions) {
  const served = new Set(tools.map(t => t.name));

  test(`${path}: titles and descriptions are present, unique and bounded`, () => {
    const titles = new Set();
    const descriptions = new Set();
    const leads = new Set();
    for (const tool of tools) {
      assert.match(tool.name, /^[a-z][a-z_]*$/, `${tool.name} call name`);
      assert.ok(typeof tool.title === "string" && tool.title.trim().length >= 4, `${tool.name} needs a title`);
      assert.ok(!titles.has(tool.title), `${tool.name} repeats the title ${tool.title}`);
      titles.add(tool.title);
      const d = tool.description;
      // The grading rubric's allowance: 500 characters, plus 40 for each argument after the first.
      const most = 500 + 40 * Math.max(0, Object.keys(tool.inputSchema.properties).length - 1);
      assert.ok(typeof d === "string" && d.length >= 150 && d.length <= most, `${tool.name} description is ${d?.length} characters; keep 150 to ${most}`);
      assert.ok(!descriptions.has(d), `${tool.name} repeats another description`);
      descriptions.add(d);
      const lead = sentences(d)[0];
      assert.ok(lead.length >= 40 && !leads.has(lead), `${tool.name} needs its own purpose sentence`);
      leads.add(lead);
      assert.doesNotMatch(d, /[—–]/, `${tool.name}: no em or en dashes`);
      assert.doesNotMatch(d, /\b(this tool|helps you|various|etc\.|and more|powerful|seamless|easily)\b/i, `${tool.name}: generic wording`);
      assert.doesNotMatch(d, /\b(TODO|placeholder)\b/i, `${tool.name}: unfinished description`);
    }
  });

  test(`${path}: purpose sentences do not overlap`, () => {
    for (let i = 0; i < tools.length; i++) {
      for (let j = i + 1; j < tools.length; j++) {
        const score = overlap(purposeWords(tools[i].description), purposeWords(tools[j].description));
        assert.ok(score <= 0.25, `${tools[i].name} and ${tools[j].name} purpose sentences overlap ${score.toFixed(2)}`);
      }
    }
  });

  test(`${path}: sibling pointers name only calls this endpoint serves`, () => {
    for (const tool of tools) {
      for (const name of siblings(tool.description)) {
        assert.ok(served.has(name), `${tool.name} points to ${name}, which ${path} does not serve`);
        assert.notEqual(name, tool.name, `${tool.name} points to itself`);
      }
    }
  });

  test(`${path}: descriptions say how the call behaves`, () => {
    for (const tool of tools) {
      const d = tool.description;
      if (tool.name === "find_tool") {
        assert.match(d, /Opens no panel/, "find_tool must say it opens no panel");
        continue;
      }
      assert.match(d, /(processed|generated)( and kept)? on the device|where the user does this on their own device|stay on the device/, `${tool.name} must say where the work runs`);
      if (Object.keys(tool.inputSchema.properties).length === 0) {
        assert.match(d, /call with \{\}/i, `${tool.name} takes no arguments and must say to call with {}`);
      }
    }
  });

  test(`${path}: every argument is typed, documented and closed`, () => {
    for (const tool of tools) {
      const schema = tool.inputSchema;
      assert.equal(schema.type, "object", `${tool.name} schema type`);
      assert.equal(schema.additionalProperties, false, `${tool.name} must reject unknown arguments`);
      for (const key of schema.required ?? []) assert.ok(schema.properties[key], `${tool.name} requires undeclared ${key}`);
      for (const [key, prop] of Object.entries(schema.properties)) {
        assert.equal(prop.type, "string", `${tool.name}.${key} type`);
        assert.ok(typeof prop.description === "string" && prop.description.length >= 30 && prop.description.length <= 240,
          `${tool.name}.${key} needs a 30 to 240 character description`);
        assert.doesNotMatch(prop.description, /[—–]/, `${tool.name}.${key}: no em or en dashes`);
        if (prop.enum) assert.ok(prop.enum.length > 0 && prop.enum.every(v => typeof v === "string"), `${tool.name}.${key} enum`);
      }
    }
  });

  test(`${path}: annotations are complete and accurate`, () => {
    for (const tool of tools) {
      assert.deepEqual(Object.keys(tool.annotations).sort(), ["destructiveHint", "idempotentHint", "openWorldHint", "readOnlyHint"],
        `${tool.name} annotation keys`);
      assert.equal(tool.annotations.readOnlyHint, true, `${tool.name} readOnlyHint`);
      assert.equal(tool.annotations.destructiveHint, false, `${tool.name} destructiveHint`);
      assert.equal(tool.annotations.idempotentHint, true, `${tool.name} idempotentHint`);
      assert.equal(tool.annotations.openWorldHint, false, `${tool.name} openWorldHint`);
    }
  });
}

test("tools/list stays compact", async () => {
  // Every connected chat pays for the part of this list a model reads: names,
  // titles, descriptions, input schemas and annotations. Hosts check results
  // against outputSchema and Claude does not show it to the model, so it has its
  // own limit. The limits follow the rule at the top of size-budget.test.mjs,
  // raised proportionally for the 3 new media tools (13 calls total).
  for (const [path, tools, limit] of [["/mcp", full, 16_500], ["/mcp/claude", focused, 16_000]]) {
    const list = JSON.stringify(tools.map(({ outputSchema, ...rest }) => rest)).length;
    const output = JSON.stringify(tools).length - list;
    assert.ok(list < limit, `${path} tools/list without outputSchema is ${list} bytes, over the ${limit} byte budget. Shorten a description first.`);
    assert.ok(output < 8_000, `${path} outputSchema adds ${output} bytes, over the 8000 byte budget. Shorten a field's description, but keep one on every field.`);
  }
});
