import test from "node:test";
import assert from "node:assert/strict";
import { searchCatalog } from "../src/worker/catalog.js";

const first = (query) => searchCatalog(query).liveMatches[0]?.id;

test("written notes turned into audio rank Text to Speech first", () => {
  for (const query of [
    "Turn my notes into audio",
    "turn my notes into audio.",
    "Turn these notes into audio",
    "Turn my study notes into audio",
    "Turn my meeting notes into audio",
    "Turn my lecture notes into audio I can listen to",
    "Turn my notes into an audio file",
    "Turn my notes into speech",
    "Turn my notes into something I can listen to",
    "Turn my speaker notes into a podcast",
    "Convert my notes to audio",
    "Convert notes to MP3",
    "Make my notes into audio",
    "notes to audio",
    "notes-to-audio",
    "Make an audio version of my notes",
    "Make audio from my class notes",
    "I want to listen to my notes on the bus",
    "Can I hear my lecture notes?",
  ]) {
    assert.equal(first(query), "voice", query);
    assert.equal(searchCatalog(query).liveMatches[0]?.mcpToolName, "read_aloud", query);
  }
});

test("audio turned into notes and note organizing keep their tools", () => {
  for (const [query, id] of [
    ["Turn my voice notes into text", "transcribe"],
    ["Transcribe my voice notes", "transcribe"],
    ["Transcribe my notes", "transcribe"],
    ["Turn my voice notes into audio", "transcribe"],
    ["Organize my notes", "cluster"],
    ["Sort my notes", "cluster"],
    ["Group my notes by theme", "cluster"],
    ["Sort my notes into themes", "cluster"],
    ["Cluster these notes", "cluster"],
    ["Organise meeting notes", "cluster"],
    ["Turn my handwritten notes into text", "handwriting"],
  ]) assert.equal(first(query), id, query);

  for (const query of [
    "Turn my audio into notes",
    "Convert the audio into notes",
    "Make notes from the audio of my lecture",
    "Listen to it and take notes",
    "Listen to this recording and take notes",
  ]) assert.notEqual(first(query), "voice", query);
});
