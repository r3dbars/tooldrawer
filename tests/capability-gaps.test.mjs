import test from "node:test";
import assert from "node:assert/strict";
import { intentCategories } from "../src/tools/intent-category.js";
import { gaps, CATEGORIES, MISSING_CAPABILITIES, INTENT_SOURCES } from "../scripts/analytics/gaps.mjs";

let seq = 0;
const nextId = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;

const mcpMiss = (properties, uuid = nextId()) => ({
  event: "$mcp_tool_call",
  uuid,
  properties: { surface: "mcp", ...properties },
});

const webMiss = (properties, uuid = nextId()) => ({
  event: "td_action_taken",
  uuid,
  properties: { action: "search_empty", surface: "web", ...properties },
});

test("compares MCP missed capabilities and opt-in web search misses by category", () => {
  const report = gaps([
    mcpMiss({ intent: "translation", missing_capability: "no_match", intent_source: "query" }),
    mcpMiss({ intent: "translation", missing_capability: "no_match", intent_source: "query" }),
    mcpMiss({ intent: "summarize", missing_capability: "unavailable", intent_source: "query" }),
    mcpMiss({ intent: "unknown", missing_capability: "unknown_tool", intent_source: "none" }),
    webMiss({ intent: "translation" }),
    webMiss({ intent: "music_generation" }),
    webMiss({ intent: "music_generation" }),
    webMiss({ intent: "summarize" }),
  ]);

  assert.deepEqual(report.rows, { total: 8, valid: 8, duplicates: 0, skipped: 0 });
  assert.equal(report.mcp.total, 4);
  assert.equal(report.mcp.by_category.translation, 2);
  assert.equal(report.mcp.by_category.summarize, 1);
  assert.equal(report.mcp.by_category.unknown, 1);
  assert.deepEqual(report.mcp.by_capability, {
    no_match: 2,
    unavailable: 1,
    unknown_tool: 1,
    unknown_input_key: 0,
  });
  assert.deepEqual(report.mcp.by_intent_source, { query: 3, tool: 0, none: 1 });

  assert.equal(report.web.total, 4);
  assert.equal(report.web.opt_in, true);
  assert.equal(report.web.by_category.translation, 1);
  assert.equal(report.web.by_category.music_generation, 2);
  assert.equal(report.web.by_category.summarize, 1);

  assert.deepEqual(
    report.comparison.map((r) => r.category),
    ["translation", "summarize", "music_generation", "unknown"],
  );
  assert.deepEqual(report.comparison[0], {
    category: "translation",
    total: 3,
    mcp: 2,
    mcp_share: 0.5,
    web: 1,
    web_share: 0.25,
    share_diff: 0.25,
    mcp_capabilities: { no_match: 2, unavailable: 0, unknown_tool: 0, unknown_input_key: 0 },
    mcp_intent_sources: { query: 2, tool: 0, none: 0 },
  });
  assert.equal(report.comparison[2].share_diff, -0.5);
});

test("deduplicates by uuid and skips non-misses and unrelated events", () => {
  const dup = mcpMiss({ intent: "document", missing_capability: "no_match", intent_source: "query" }, "dup-1");
  const webDup = webMiss({ intent: "document" }, "dup-2");

  const report = gaps([
    dup,
    { ...dup },
    webDup,
    { ...webDup },
    { event: "$mcp_tool_call", uuid: nextId(), properties: { intent: "audio", intent_source: "tool", outcome: "ok" } },
    { event: "td_action_taken", uuid: nextId(), properties: { action: "search_hit", surface: "web", intent: "audio" } },
    { event: "td_action_taken", uuid: nextId(), properties: { action: "tool_card", surface: "web", intent: "audio" } },
    { event: "td_action_taken", uuid: nextId(), properties: { action: "search_empty", surface: "mcp", intent: "audio" } },
    { event: "$pageview", uuid: nextId(), properties: { intent: "audio" } },
    { event: "td_action_taken", properties: { action: "search_empty", intent: "data" } },
    { event: "action_taken", properties: { action: "search_empty", surface: "panel", intent: "data" } },
  ]);

  assert.deepEqual(report.rows, { total: 11, valid: 4, duplicates: 2, skipped: 5 });
  assert.equal(report.mcp.total, 1);
  assert.equal(report.web.total, 3);
  assert.equal(report.mcp.by_category.document, 1);
  assert.equal(report.web.by_category.document, 1);
  assert.equal(report.web.by_category.data, 2);
});

test("outputs allowlisted intentCategories only and leaks no ids or raw strings", () => {
  const secret = "Translate SSN 123-45-6789 for jane@example.com";
  const secretUuid = "11111111-2222-4333-8444-555555555555";
  const report = gaps([
    {
      event: "$mcp_tool_call",
      uuid: secretUuid,
      distinct_id: "person-secret-id",
      timestamp: "2026-12-14T12:00:00Z",
      properties: {
        $session_id: "sess-secret-id",
        call_id: "call-secret-id",
        tool: "transcribe",
        intent: "transcribe",
        intent_source: "tool",
        missing_capability: "unknown_input_key",
        query: secret,
      },
    },
    {
      event: "$mcp_tool_call",
      uuid: nextId(),
      properties: {
        intent: secret,
        intent_source: secret,
        missing_capability: "no_match",
      },
    },
    {
      event: "$mcp_tool_call",
      uuid: nextId(),
      properties: {
        intent: "constructor",
        intent_source: "__proto__",
        missing_capability: secret,
      },
    },
    webMiss({ intent: secret, query: secret }),
    webMiss({ intent: "__proto__" }),
  ]);

  assert.equal(report.mcp.total, 2);
  assert.equal(report.mcp.by_category.unknown, 2);
  assert.equal(report.mcp.by_capability.unknown_input_key, 1);
  assert.equal(report.mcp.by_capability.no_match, 1);
  assert.equal(report.mcp.by_intent_source.tool, 1);
  assert.equal(report.mcp.by_intent_source.none, 1);
  assert.equal(report.web.total, 2);
  assert.equal(report.web.by_category.unknown, 2);
  assert.equal(report.rows.skipped, 1);

  const allowed = new Set(intentCategories);
  assert.deepEqual(Object.keys(report.mcp.by_category), intentCategories);
  assert.deepEqual(Object.keys(report.web.by_category), intentCategories);
  assert.deepEqual([...CATEGORIES], intentCategories);
  for (const row of report.comparison) assert.ok(allowed.has(row.category), row.category);

  const json = JSON.stringify(report);
  for (const forbidden of [
    secret,
    secretUuid,
    "person-secret-id",
    "sess-secret-id",
    "call-secret-id",
    "2026-12-14",
    "transcribe",
    "constructor",
    "__proto__",
  ]) {
    assert.ok(!json.includes(forbidden), `unexpected leak: ${forbidden}`);
  }
});

test("tolerates empty, non-array and malformed inputs", () => {
  for (const bad of [undefined, null, "nope", 42, {}, []]) {
    const r = gaps(bad);
    assert.deepEqual(r.rows, { total: 0, valid: 0, duplicates: 0, skipped: 0 });
    assert.equal(r.mcp.total, 0);
    assert.equal(r.web.total, 0);
    assert.deepEqual(r.comparison, []);
  }
  const malformed = gaps([
    null,
    undefined,
    "str",
    {},
    { event: 123, properties: {} },
    { event: "$mcp_tool_call", properties: null },
    { event: "$mcp_tool_call", properties: [] },
    { event: "td_action_taken", properties: "bad" },
  ]);
  assert.deepEqual(malformed.rows, { total: 8, valid: 0, duplicates: 0, skipped: 8 });
  assert.deepEqual(MISSING_CAPABILITIES, ["no_match", "unavailable", "unknown_tool", "unknown_input_key"]);
  assert.deepEqual(INTENT_SOURCES, ["query", "tool", "none"]);
});
