import test from "node:test";
import assert from "node:assert/strict";
import { getToolById, NO_TOOL } from "../src/worker/catalog.js";
import { rejectUnsupported } from "../src/worker/search-rejection.js";

// Stand-ins describe the available operations, with no tool IDs or training.
const gif = { name: "Convert video to GIF", tagline: "Export a looping GIF.", accept: "video/*" };
const reader = { name: "Scan QR codes", tagline: "Read a QR code in an image.", accept: "image/*" };
const blur = { name: "Blur faces", tagline: "Blur each face in a photo.", accept: "image/*" };
const pdf = { name: "Compress PDF", tagline: "Shrink a PDF file.", accept: "application/pdf" };
const unsupported = [{ id: "unsupported", score: 10 }];
const offer = (...liveMatches) => ({ liveMatches, strongCatalog: true });

test("format names and a strong match do not imply support for the reverse operation", () => {
  const result = offer(gif);
  for (const q of ["Convert a GIF into a video", "Make a movie from my GIF", "video to MKV"]) {
    assert.equal(rejectUnsupported(q, result, []), true, q);
  }
  for (const q of ["video to gif", "Make a looping GIF from my movie", "Turn my MP4 into a GIF"]) {
    assert.equal(rejectUnsupported(q, result, unsupported), false, q);
  }
  const reverse = { name: "GIF to video", tagline: "Turn a GIF into an MP4.", accept: "image/*" };
  assert.equal(rejectUnsupported("GIF to video", offer(gif, reverse), unsupported), false);
});

test("only the offered tools can satisfy an explicit creation request", () => {
  const q = "Please make a QR code for a poster";
  const writer = { name: "Generate QR code", tagline: "Create a code for a link." };
  assert.equal(rejectUnsupported(q, offer(reader), []), true);
  assert.equal(rejectUnsupported(q, offer(writer, reader), unsupported), false);
  assert.equal(rejectUnsupported("Read this QR code", offer(reader), unsupported), false);
  assert.equal(rejectUnsupported("Add echo to my recording", offer(getToolById("clean-audio")), []), true);
});

test("a matching action needs the right object and input", () => {
  for (const q of ["Blur faces in my video", "Blur the image background", "Swap faces in my photo"]) {
    assert.equal(rejectUnsupported(q, offer(blur), []), true, q);
  }
  assert.equal(rejectUnsupported("Blur a face in the photo", offer(blur), unsupported), false);
  assert.equal(rejectUnsupported("Merge my PDF files", offer(pdf), []), true);
  assert.equal(rejectUnsupported("Compress this photo", offer(pdf), unsupported), true);
  assert.equal(rejectUnsupported("Compress a PDF", offer(pdf), unsupported), false);
  const proofread = { name: "Check spelling", tagline: "Find typos in a draft." };
  assert.equal(rejectUnsupported("Write a cover letter", offer(proofread), unsupported), true);
});

test("preserve browse, existing boundaries, exclusions and requests about spoken content", () => {
  assert.equal(rejectUnsupported("GIF to video", { boundary: NO_TOOL, liveMatches: [] }, []), false);
  for (const [q, id] of [
    ["", "voice"], ["What tools are available?", "voice"], ["Text to Speech", "voice"],
    ["Add echo reduction to my audio", "clean-audio"], ["Clean my audio, do not add echo", "clean-audio"],
    ["Make a QR code bigger", "upscale"], ["Transcribe the part where I say add echo", "transcribe"],
    ["Enlarge this picture without a face swap", "upscale"],
  ]) assert.equal(rejectUnsupported(q, offer(getToolById(id)), unsupported), false, q);
});
