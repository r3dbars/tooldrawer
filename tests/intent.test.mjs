import test from "node:test";
import assert from "node:assert/strict";
import { searchCatalog } from "../src/worker/catalog.js";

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
