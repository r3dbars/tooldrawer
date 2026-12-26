// The tool-definition grader (scripts/tool-grade) and the bar it sets: every
// hosted tool scores at least 4.5 of 5 and no two near-sibling tools overlap.
// The calibration test keeps the grader honest: the text the directory graded B
// must still grade B here. See docs/tool-grading.md.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DIMENSIONS, gradeServer, gradeTool, overlapReport, round1, tdqs, tier } from "../scripts/tool-grade/rubric.mjs";
import { ALL_TOOLS } from "../src/worker/mcp.js";
import { hostedTools, urlTools } from "../scripts/tool-grade/sources.mjs";

const MIN = 4.5;
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const tool = (name, description, properties = {}) => ({
  name, title: name, description, annotations: READ_ONLY,
  inputSchema: { type: "object", additionalProperties: false, properties },
});

test("an empty tool list is an F, not a silent pass", () => {
  const { summary } = gradeServer([]);
  assert.equal(summary.toolCount, 0);
  assert.equal(summary.overallTier, "F");
  assert.equal(summary.minTdqs, 0);
  assert.equal(summary.descriptionQuality, 0);
  assert.throws(() => gradeServer(null), /array/);
});

test("score arithmetic follows the published spec", () => {
  // Worked example from the spec: 4, 2, 2, 3, 4, 2 is 2.85, rounded half-up to 2.9.
  const scores = Object.fromEntries(DIMENSIONS.map(([key], i) => [key, [4, 2, 2, 3, 4, 2][i]]));
  assert.equal(tdqs(scores), 2.9);
  assert.equal(round1(345, 100), 3.5);
  assert.deepEqual([3.5, 3.0, 2.0, 1.0, 0.9].map(tier), ["A", "B", "C", "D", "F"]);
});

test("hard gates and contradictions score low", () => {
  assert.equal(gradeTool(tool("erase", "")).tdqs, 1);
  assert.equal(gradeTool(tool("erase", "erase")).scores.purpose_clarity, 2);
  const contradicts = gradeTool(tool("erase", "Erase a small object in a photo and fill the gap. Pick a picture and paint over it."));
  assert.equal(contradicts.scores.behavioral_transparency, 1);
  assert.ok(contradicts.flags.includes("Annotation Contradiction Risk"));
  const reconciled = gradeTool(tool("erase", "Erase a small object in a photo and fill the gap. Call with {}: the user chooses a photo in the panel, processed on the device. The call opens the panel, returns its link and changes no file."));
  assert.ok(reconciled.scores.behavioral_transparency >= 4);
});

test("near siblings must point to each other with a use-instead sentence", () => {
  const one = tool("clip", "Find a spoken quote in a recording and save the excerpt. For the quote with context use clip_proof.");
  const other = tool("clip_proof", "Save a spoken quote with context around it as evidence.");
  const [pair] = overlapReport([one, other], [["clip", "clip_proof"]]);
  assert.equal(pair.toldApart, false);
  assert.match(pair.reasons.join(), /clip_proof has no "use clip" sentence/);
  const fixed = tool("clip_proof", "Save a spoken quote with context around it as evidence. For a tight excerpt use clip.");
  assert.equal(overlapReport([one, fixed], [["clip", "clip_proof"]])[0].toldApart, true);
  // Descriptions that read alike are near siblings even when nobody listed them.
  const a = tool("alpha", "Translate a Spanish subtitle file into English subtitles and keep each cue's timing.");
  const b = tool("beta", "Translate a Spanish subtitle file into English subtitles and keep each cue's timing for video.");
  assert.equal(overlapReport([a, b], [])[0]?.toldApart, false);
});

test("calibration: the text the directory graded B still grades B", () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/tool-grade-calibration.json", import.meta.url), "utf8"));
  const { tools, summary } = gradeServer(fixture.tools);
  assert.equal(summary.descriptionTier, "B", `tool quality ${summary.descriptionQuality}; the directory gave 3.4`);
  assert.equal(summary.overallTier, "B", `overall ${summary.overall}; the directory gave 3.2`);
  assert.ok(Math.abs(summary.overall - fixture.directory.overall) <= 0.3, `overall ${summary.overall}`);
  assert.ok(Math.abs(summary.minTdqs - fixture.directory.minTdqs) <= 0.3, `min ${summary.minTdqs}`);
  let error = 0;
  for (const t of tools) error += Math.abs(t.tdqs - fixture.scores[t.name].tdqs);
  const mae = error / tools.length;
  assert.ok(mae <= 0.35, `per-tool mean error ${mae.toFixed(2)} against the directory`);
  // The weakest tool there is the weakest here.
  const worst = tools.reduce((a, b) => (b.tdqs < a.tdqs ? b : a));
  assert.equal(worst.name, "erase");
});

// A tool past the direct-list cap still answers by name, so its description is held to the same bar.
for (const endpoint of ["/mcp", "/mcp/claude", "every hosted call"]) {
  test(`${endpoint}: every tool scores at least ${MIN} and no near siblings overlap`, async () => {
    const { tools, pairs } = gradeServer(endpoint.startsWith("/") ? await hostedTools(endpoint) : ALL_TOOLS);
    const low = tools.filter((t) => t.tdqs < MIN).map((t) => `${t.name} ${t.tdqs} (${t.lowest}: ${t.notes[t.lowest]})`);
    assert.deepEqual(low, [], "below the bar; run npm run tools:grade -- -v");
    const overlaps = pairs.filter((p) => !p.toldApart).map((p) => `${p.a} / ${p.b}: ${p.reasons.join("; ")}`);
    assert.deepEqual(overlaps, [], "near siblings not told apart");
  });
}

test("the judge scores a tool as the median of its runs and records the spread", async () => {
  const { medianRun } = await import("../scripts/tool-grade/judge.mjs");
  const run = (tdqs, flag = false) => ({ name: "clip", tdqs, scores: { purpose_clarity: Math.round(tdqs) }, annotation_contradiction: flag });
  const three = medianRun([run(4.6), run(4.2), run(4.5, true)]);
  assert.equal(three.tdqs, 4.5);
  assert.deepEqual(three.runs, [4.6, 4.2, 4.5]);
  assert.equal(three.spread, 0.4);
  assert.equal(three.annotation_contradiction, false, "one run of three is not a majority");
  // With only two cached runs the lower one counts, so a partial run never flatters.
  assert.equal(medianRun([run(4.6), run(4.4)]).tdqs, 4.4);
});

test("the judge prompt fills every placeholder, including ones that contain braces", async () => {
  const { toolMessage } = await import("../scripts/tool-grade/judge.mjs");
  // The published template's placeholders, in the same forms.
  const template = 'TOOL NAME: {name}\nTITLE: {title | "null"}\n"{description}"\n<input-schema>\n{inputSchema JSON | "{}"}\n</input-schema>\n' +
    '<output-schema>\n{outputSchema JSON | "None provided"}\n</output-schema>\n{annotations JSON | "None provided"}\n' +
    '- {paramCount} {requiredParamCount} {schemaDescriptionCoverage}% {paramsWithEnums} {hasNestedObjects}\n{sibling tool names, one per line | "None"}';
  const t = tool("redact", "Cover names with solid boxes. Call with {} to open the panel.", { text: { type: "string", description: "Optional text already in chat." } });
  const message = toolMessage(template, t, ["private_copy"]);
  assert.match(message, /"text": \{\n\s+"type": "string"/, "the input schema reaches the judge");
  assert.doesNotMatch(message, /\{(?:inputSchema|outputSchema|annotations) JSON/);
  assert.match(message, /None provided/, "no output schema says so");
  assert.match(message, /Call with \{\} to open/, "braces inside the description stay");
});

test("a judge answer is cached per sibling list, since the judge sees the siblings", async () => {
  const { definitionHash } = await import("../scripts/tool-grade/judge.mjs");
  const t = tool("redact", "Cover names with solid boxes. For aliases use private_copy.");
  const full = definitionHash(t, ["redact", "private_copy", "blur_faces", "erase"]);
  assert.notEqual(full, definitionHash(t, ["redact", "private_copy"]), "/mcp and /mcp/claude ask different questions");
  assert.equal(full, definitionHash(t, ["erase", "blur_faces", "private_copy"]), "order and the tool itself do not matter");
});

test("only a tool whose runs straddle the bar gets more judge runs", async () => {
  const { straddles } = await import("../scripts/tool-grade/judge.mjs");
  const runs = (...xs) => xs.map((tdqs) => ({ tdqs }));
  assert.equal(straddles(runs(4.6, 4.2, 4.6), 4.5), true);
  assert.equal(straddles(runs(4.5, 4.4, 4.4), 4.5), true, "4.5 itself passes");
  assert.equal(straddles(runs(4.6, 4.6, 4.8), 4.5), false, "all pass: settled already");
  assert.equal(straddles(runs(4.2, 4.3, 4.0), 4.5), false, "all fail: settled already");
});

test("grading the live server is marked as a test, and another server gets its own address", async (t) => {
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    asked.push(new URL(url));
    return Response.json({ jsonrpc: "2.0", id: 2, result: { tools: [] } });
  });
  for (const url of ["https://tooldrawer.app/mcp", "https://example.com/mcp"]) assert.deepEqual(await urlTools(url), []);
  assert.deepEqual(asked.map((url) => `${url.host} ${url.searchParams.get("td_probe")}`),
    ["tooldrawer.app audit", "tooldrawer.app audit", "example.com null", "example.com null"]);
});
