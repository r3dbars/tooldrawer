import test from "node:test";
import assert from "node:assert/strict";
import { DRAWERS } from "../src/tools/drawers.js";
import { contradictsJob } from "../src/worker/search-requirements.js";
import { SYNTHETIC_TOOLS } from "./fixtures/scale-catalog.mjs";

// Only public listing fields. Keep the shipped model and use our own requests.
function listing(title, accept) {
  const { id, snake, does, keywords, category } = SYNTHETIC_TOOLS.find(t => t.title === title);
  return { id, name: title, mcpToolName: snake, category, tagline: does, tags: keywords.split(" "), accept, status: "live" };
}

const clip = listing("Check Audio Clipping", ".wav, .MP4,.mov");
const text = listing("Extract Text from PDF", "application/pdf");
const tables = listing("Extract Tables to CSV", "application/pdf");
const faces = listing("Blur Faces in Video", "video/*");
const gif = listing("Convert Video to GIF", "video/*");
text.aliases = ["Document Text Reader"];
const tools = [clip, text, tables, faces, gif];
DRAWERS.push(...tools);
const { searchTools } = await import("../src/worker/find-tool-search.js");
DRAWERS.splice(-tools.length);

test("extension-only sources support filenames and media names without admitting other inputs", () => {
  for (const q of ["Check audio clipping in camera.mp4", "Check audio clipping in this MOV", "Check audio clipping in this video"]) {
    assert.equal(contradictsJob(q, clip), false, q);
    assert.equal(searchTools(q, { [clip.id]: true }).liveMatches[0]?.id, clip.id, q);
  }
  assert.equal(contradictsJob("Check audio clipping in this video", { ...clip, accept: ".avi" }), false);
  assert.equal(contradictsJob("Check audio clipping in this PDF", clip), true);
  assert.equal(contradictsJob("Check audio clipping in camera.webm", clip), true);
});

test("check requirements, format direction and edit targets independently of filenames", () => {
  for (const [tool, yes, no] of [
    [text, "Extract selectable text from handwritten.pdf", "Extract handwritten text from this scanned PDF"],
    [tables, "Extract tables from this PDF as CSV", "Make a PDF table from CSV"],
    [tables, "Extract tables from a PDF, not as XLSX", "Extract tables from this PDF as XLSX"],
    [gif, "Convert MP4 to GIF", "Convert MP4 to GIF without re-encoding"],
    [faces, "Blur faces in a video", "Blur bank account numbers in a video"],
  ]) {
    assert.equal(contradictsJob(yes, tool), false, yes);
    assert.equal(contradictsJob(no, tool), true, no);
  }
});

test("hosted search preserves direct names and refuses unsupported or hidden jobs", () => {
  const scope = { [text.id]: true };
  for (const q of [text.name, text.mcpToolName, ...text.aliases, "Extract selectable text from my PDF"]) {
    assert.equal(searchTools(q, scope).liveMatches[0]?.id, text.id, q);
  }
  assert.equal(searchTools("Extract tables from this PDF, not as XLSX", { [tables.id]: true }).liveMatches[0]?.id, tables.id);
  for (const [q, available] of [
    ["Make a PDF table from CSV", { [tables.id]: true }],
    ["Extract handwritten text from this scanned PDF", scope],
    ["Extract selectable text from my PDF", { [faces.id]: true }],
    ["Blur bank account numbers in my video", { [faces.id]: true }],
  ]) {
    const result = searchTools(q, available);
    assert.ok(result.boundary, q);
    assert.deepEqual(result.liveMatches, [], q);
  }
});

test("a conversion and a separate edit each need a tool in scope", () => {
  const q = "Convert MP4 to GIF then blur faces in the original video";
  assert.equal(searchTools("Convert MP4 to GIF").liveMatches[0]?.id, gif.id);
  assert.deepEqual(searchTools("Convert GIF to MP4").liveMatches, []);
  const scope = { [gif.id]: true, [faces.id]: true };
  assert.deepEqual(searchTools(q, scope).liveMatches.map(t => t.id), [gif.id, faces.id]);
  for (const id of [gif.id, faces.id]) {
    assert.deepEqual(searchTools(q, { ...scope, [id]: false }).liveMatches, []);
  }
});
