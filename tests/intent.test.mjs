import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { intentFor } from "../src/tools/intent.js";
import { searchCatalog } from "../src/worker/catalog.js";

// The landing page must be able to run the function without its module scope.
const serializedIntentFor = runInNewContext(`(${intentFor.toString()})`);

// Keep the drawer searches from qa/swarm/search.spec.mjs and prompts from queries/.
const searches = [
  ["Where will viewers look first?", "attention"],
  ["Pull the figures from my PDF", "charts"],
  ["Tap an object to cut it out", "grab"],
  ["Straighten this board photo", "whiteboard"],
  ["Find the thumbs-up in my video", "takes"],
  ["remove hiss from my voice memo", "clean-audio"],
  ["shorten pauses", "clean-audio"],
  ["check a quote in a PDF", "extract"],
  ["make this picture a sticker", "cutout"],
  ["MP4 to text", "transcribe"],
  ["Can you read this email out loud? I wanna hear if it sounds too harsh.", "voice"],
  ["How do I get this PDF read aloud without hearing the page header over and over?", "audiobook"],
  ["Can you turn this photo of a grocery receipt into a CSV file?", "spreadsheet"],
  ["Can you make English subtitles for this interview?", "caption"],
  ["Black out my account number on every page of this bank statement PDF.", "redact"],
  ["I want to trim a podcast recording by searching the transcript for a few words.", "clip"],
  ["", null],
  ["Tesseract", null],
  ["remove background music", null],
  ["transcribe this interview and make subtitles", null],
  ["remove hiss and shorten this recording into a sound bite", null],
];

for (const [name, resolve] of [["module", intentFor], ["serialized", serializedIntentFor]]) {
  for (const [query, expected] of searches) {
    test(`${name} intentFor("${query}") returns ${expected}`, () => {
      assert.equal(resolve(query), expected);
    });
  }
}

for (const [query, expected] of [
  ["Where can I transcribe an M4A in my browser without uploading it?", "transcribe_audio"],
  ["What free browser tool reads text aloud and exports WAV without signup?", "read_aloud"],
  ["How can I permanently mask text in a PDF locally in my browser?", "redact"],
  ["Remove my address from a PDF", "redact"],
  ["Remove my name from a screenshot", "redact"],
  ["Turn a document into an audiobook", "audiobook"],
  ["Generate speech from my podcast script", "read_aloud"],
  ["Convert interview.webm to text", "transcribe_audio"],
  ["Block out the account number on my bank statement PDF", "redact"],
  ["Extract text from this audio file", "transcribe_audio"],
  ["Transcribe the printed instructions in a photo", "extract"],
  ["Trim my recording using its transcript", "clip"],
  ["Remove background noise from my video", "clean_audio"],
  ["Make a transparent background for this photo", "cutout"],
  ["Get rid of the fan hum in my M4A", "clean_audio"],
  ["Drop the backdrop from my product.webp", "cutout"],
  ["Digitize this printed page as TXT", "extract"],
  ["Turn statement.pdf into a Google Sheets file", "spreadsheet"],
  ["Export the dialogue in my recording as subtitles.vtt", "caption"],
  ["Turn draft.md into a WAV", "audiobook"],
  ["Grab a short segment of my podcast", "clip"],
]) {
  test(`first live match for "${query}"`, () => {
    assert.equal(searchCatalog(query).liveMatches[0]?.mcpToolName, expected);
  });
}
