import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { intentFor, fallbackTools } from "../src/tools/intent.js";
import { classifyIntent, intentCategories } from "../src/tools/intent-category.js";
import { workflowIntent } from "../src/tools/workflow-intent.js";
import { BRAND, TOOLS_CATALOG, searchCatalog, getToolById } from "../src/worker/catalog.js";
import {
  TOOL_REGISTRY,
  TOOL_CATEGORIES,
  toolById,
  toolByPath,
  resolveTool,
  toolInCategory,
  toolMatchesQuery,
} from "../src/tools/registry.js";

function loadFixtures(dir) {
  const full = new URL(`./${dir}/`, import.meta.url);
  return fs
    .readdirSync(full)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .flatMap((f) => JSON.parse(fs.readFileSync(new URL(f, full), "utf8")));
}

const discoveryQueries = loadFixtures("queries");
const holdoutQueries = loadFixtures("holdout");

test("intentFor and serializedIntentFor agree on all discovery, holdout, and edge-case queries", () => {
  const serialized = runInNewContext(`(${intentFor.toString()})`);
  const edgeCases = [
    "",
    "   ",
    "!!!___---",
    "trimmed pauses in my audio",
    "removing distraction from photo",
    "checking quotes in this recording",
    "tapping subject to lift it",
    "selfies into gif",
    "compared versions of the draft",
    "transcribing youtube video",
    "extracting words from a scanned pdf",
    "receipts and totals",
    "hiding email in screenshot",
    "clip the intro",
    "remove background music",
    "remove the background from my photo",
    "listen to my article pasted here",
    "listen to my recording",
    "listen to this email draft",
    "transcribe this interview and make subtitles",
    "remove hiss and shorten this recording into a sound bite",
    "redact email and clean audio",
    "audio book",
    "voice over",
    "read my voicemail",
    "charts in screenshots",
    "charts in a pdf",
    "false starts thumbs up",
    "thumbs up good takes",
    "super resolution",
    "higher resolution photo",
    "higher resolution",
    "organize my notes",
    "by topic",
  ];
  for (const q of [...discoveryQueries, ...holdoutQueries, ...edgeCases]) {
    assert.equal(serialized(q), intentFor(q), `mismatch on ${JSON.stringify(q)}`);
  }
  assert.equal(intentFor(""), null);
  assert.equal(intentFor("!!!___"), null);
  assert.equal(intentFor("trimmed pauses in my audio"), "clean-audio");
  assert.equal(intentFor("remove background music"), null);
  assert.equal(intentFor("transcribe this interview and make subtitles"), null);
  assert.equal(intentFor("clip the intro"), "clip");
  assert.equal(intentFor("transcribing youtube video"), "transcribe");
  assert.equal(intentFor("charts in screenshots"), null);
  assert.equal(intentFor("charts in a pdf"), "charts");
  assert.equal(intentFor("false starts thumbs up"), null);
  assert.equal(intentFor("thumbs up good takes"), "takes");
});

test("workflowIntent guards, priorities, normalization, Unicode, and length truncation", () => {
  // Guards block basic tools from being hijacked by workflows
  assert.equal(workflowIntent("transparent product photos"), undefined);
  assert.equal(workflowIntent("remove the white background from product photos"), undefined);
  assert.equal(workflowIntent("white outline product photos"), undefined);
  assert.equal(workflowIntent("transcribe this interview recording"), undefined);
  assert.equal(workflowIntent("transcribe who said what in this interview"), "speaker-turns");
  assert.equal(workflowIntent("support ticket redact my account details"), undefined);
  assert.equal(workflowIntent("support ticket screenshots redact my account details"), "support-ticket");
  assert.equal(workflowIntent("clip the part where we met"), undefined);
  assert.equal(workflowIntent("clip the part where we promised Friday for proof"), "clip-proof");
  assert.equal(workflowIntent("redact email and phone in document"), undefined);
  assert.equal(workflowIntent("redact email and phone in audio recording"), "bleep");
  assert.equal(workflowIntent("redact email and phone across these files"), undefined); // needs names/clients or aliases
  assert.equal(workflowIntent("hide client names and email across these files"), "private-copy");
  assert.equal(workflowIntent("trim audio before and after"), undefined);
  assert.equal(workflowIntent("trim audio before and after for context"), "clip-proof");

  // Punctuation / underscore folding and exact literal matches
  assert.equal(workflowIntent("hand_writing---notes"), "handwriting");
  assert.equal(workflowIntent("de_dup contacts"), "clean-contacts");
  assert.equal(workflowIntent("Spanish captions"), "translate-subtitles");
  assert.equal(workflowIntent(""), undefined);
  assert.equal(workflowIntent(null), undefined);

  // Truncation at 512 chars
  const beyond = "a ".repeat(260) + "spanish subtitles";
  assert.equal(workflowIntent(beyond), undefined);
  const within = "a ".repeat(100) + "spanish subtitles";
  assert.equal(workflowIntent(within), "translate-subtitles");

  // Non-ASCII handling (Kelvin sign -> 'k', accented letters folded as separators)
  assert.equal(workflowIntent("café handwriting"), "handwriting");
  assert.equal(workflowIntent("Spanish — subtitles"), "translate-subtitles");
});

test("classifyIntent ASCII fast path, Unicode fallback, word boundaries, and priority", () => {
  assert.equal(classifyIntent("translate captions to Spanish"), "translation");
  assert.equal(classifyIntent("TL;DR this pdf"), "summarize");
  assert.equal(classifyIntent("tldr of my video"), "summarize");
  assert.equal(classifyIntent("sous-titres pour la vidéo"), "captions");
  assert.equal(classifyIntent("übersetze das dokument"), "translation");
  assert.equal(classifyIntent("音声を文字起こし"), "transcription");
  assert.equal(classifyIntent("eclipse photo"), "image"); // 'clip' inside 'eclipse' must not trigger video
  assert.equal(classifyIntent("perform data table"), "data"); // 'form' inside 'perform' must not trigger document
  assert.equal(classifyIntent("fill out these forms"), "document");
  assert.equal(classifyIntent("save a clip"), "video");
  assert.equal(classifyIntent("voice note to text"), "transcription");
  assert.equal(classifyIntent("my notes to mp3"), "speech");
  assert.equal(classifyIntent("a ".repeat(260) + "translate"), "unknown"); // >500 char cap
  for (const bad of ["", null, undefined, 0, {}, []]) {
    assert.equal(classifyIntent(bad), "unknown");
  }
  assert.equal(intentCategories.at(-1), "unknown");
});

test("searchCatalog, fallbackTools, and getToolById preserve exact catalog references and edge cases", () => {
  assert.equal(BRAND.name, "ToolDrawer");
  const catalogSet = new Set(TOOLS_CATALOG);

  for (const t of TOOLS_CATALOG) {
    assert.equal(getToolById(t.id), t);
    assert.equal(getToolById(t.mcpToolName), t);
    assert.equal(getToolById(t.name), t);
    assert.equal(getToolById(`  ${t.mcpToolName.toUpperCase()}  `), t);
    const direct = searchCatalog(`  ${t.name.toUpperCase()}  `);
    assert.deepEqual(direct.liveMatches, [t]);
    assert.deepEqual(direct.upcomingMatches, []);
  }
  assert.equal(getToolById(""), null);
  assert.equal(getToolById(null), null);
  assert.equal(getToolById("does-not-exist"), null);

  // Blank & filler queries return full live list
  for (const q of ["", "   ", null, "tools", "list all available tools"]) {
    const res = searchCatalog(q);
    assert.equal(res.liveMatches.length, res.totalLive);
    assert.equal(res.upcomingMatches.length, 0);
  }

  // Null-byte query safety in phrase bonus
  const nullByteRes = searchCatalog("read\0aloud");
  assert.ok(Array.isArray(nullByteRes.liveMatches));
  assert.ok(nullByteRes.liveMatches.every((m) => catalogSet.has(m)));

  // Determinism across repeated runs on all discovery + holdout queries
  for (const q of [...discoveryQueries, ...holdoutQueries]) {
    const r1 = searchCatalog(q);
    const r2 = searchCatalog(q);
    assert.deepEqual(
      r1.liveMatches.map((m) => m.id),
      r2.liveMatches.map((m) => m.id),
      q,
    );
    assert.ok(r1.liveMatches.every((m) => catalogSet.has(m)));
    assert.equal(new Set(r1.liveMatches.map((m) => m.id)).size, r1.liveMatches.length);
  }

  // fallbackTools rejects single-word, empty, and >512-char queries
  assert.deepEqual(fallbackTools(""), []);
  assert.deepEqual(fallbackTools("voice"), []);
  assert.deepEqual(fallbackTools("a ".repeat(300)), []);
  assert.ok(fallbackTools("remove background noise from audio").length <= 3);
  assert.deepEqual(fallbackTools("list all available tools"), []);
});

test("registry lookups, category checks, and toolMatchesQuery handle registry and custom tools", () => {
  assert.ok(TOOL_CATEGORIES.length >= 5);
  for (const t of TOOL_REGISTRY) {
    assert.equal(toolById(t.id), t);
    assert.equal(toolByPath(t.path), t);
    assert.equal(toolByPath(t.path + "///"), t);
    assert.equal(toolByPath(t.path.toUpperCase() + "/"), t);
    assert.equal(resolveTool(t.id), t);
    assert.equal(resolveTool(t.mcpToolName), t);
    assert.equal(resolveTool(`  ${t.label.toUpperCase()}  `), t);
    assert.equal(toolInCategory(t, "all"), true);
    assert.equal(toolInCategory(t, ""), true);
    assert.equal(toolInCategory(t, t.category), true);
    assert.equal(toolMatchesQuery(t, ""), true);
    assert.equal(toolMatchesQuery(t, t.id), true);
    assert.equal(toolMatchesQuery(t, t.mcpToolName), true);
    assert.equal(toolMatchesQuery(t, t.label.toUpperCase()), true);
  }
  assert.equal(toolById("nope"), null);
  assert.equal(toolByPath("/"), null);
  assert.equal(toolByPath(""), null);
  assert.equal(toolByPath(null), null);
  assert.equal(toolByPath("/nope"), null);
  assert.equal(resolveTool(""), null);
  assert.equal(resolveTool(null), null);
  assert.equal(resolveTool("nope"), null);

  // Explicit intent overrides literal miss, while explicit null suppresses intent fallback
  const voice = toolById("voice");
  assert.equal(toolMatchesQuery(voice, "can you read this email out loud?"), true);
  assert.equal(toolMatchesQuery(voice, "can you read this email out loud?", "voice"), true);
  assert.equal(toolMatchesQuery(voice, "can you read this email out loud?", null), false);

  // Non-registry custom tool object still works identically
  const custom = {
    id: "custom-widget",
    mcpToolName: "custom_widget",
    label: "Custom Widget",
    title: "Custom Widget",
    category: "images",
    model: "TinyNet",
    blurb: "Frobnicate pixels locally",
    shortDesc: "Extra details",
    tags: ["privacy", "widget"],
  };
  assert.equal(toolInCategory(custom, "images"), true);
  assert.equal(toolInCategory(custom, "privacy"), true);
  assert.equal(toolInCategory(custom, "audio"), false);
  assert.equal(toolMatchesQuery(custom, "frobnicate pixels", null), true);
  assert.equal(toolMatchesQuery(custom, "custom_widget", null), true);
  assert.equal(toolMatchesQuery(custom, "unrelated query", null), false);
  assert.equal(toolMatchesQuery(custom, "unrelated query", "custom-widget"), true);
});
