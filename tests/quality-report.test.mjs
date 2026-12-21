import test from "node:test";
import assert from "node:assert/strict";
import { eventSchema } from "../src/worker/observability.js";
import { quality, LIVE_TOOLS } from "../scripts/analytics/quality.mjs";

let n = 0;
const id = () => `00000000-0000-4000-8000-${(++n).toString(16).padStart(12, "0")}`;
const at = (s) => new Date(Date.UTC(2026, 11, 1, 0, 0, s)).toISOString();

function checkEvent(tool, check, items, issues, extra = {}, top = {}) {
  const visit = top.distinct_id ?? id();
  return {
    event: "td_quality",
    uuid: id(),
    timestamp: at(n),
    distinct_id: visit,
    properties: { action: "checked", tool, check, items, issues, distinct_id: visit, ...extra },
    ...top,
  };
}

function feedbackEvent(tool, action, extra = {}, top = {}) {
  const visit = top.distinct_id ?? id();
  return {
    event: "td_feedback",
    uuid: id(),
    timestamp: at(n),
    distinct_id: visit,
    properties: { action, tool, distinct_id: visit, ...extra },
    ...top,
  };
}

const CHECKS = ["cutout_edges", "upscale_size", "clean_audio_level"];

test("aggregates td_quality checks and td_feedback votes by allowlisted tool and check", () => {
  const report = quality(
    [
      checkEvent("cutout", "cutout_edges", 4, 1),
      checkEvent("cutout", "cutout_edges", 6, 0),
      checkEvent("upscale", "upscale_size", 10, 2),
      checkEvent("clean-audio", "clean_audio_level", 0, 1),
      feedbackEvent("cutout", "helpful"),
      feedbackEvent("cutout", "helpful"),
      feedbackEvent("cutout", "unhelpful"),
      feedbackEvent("upscale", "helpful"),
      { event: "td_run_finished", uuid: id(), timestamp: at(1), distinct_id: id(), properties: { tool: "cutout" } },
      null,
    ],
    { checks: CHECKS },
  );

  assert.deepEqual(report.checks, [
    { tool: "clean-audio", check: "clean_audio_level", events: 1, with_issues: 1, items: 0, issues: 1, issues_per_item: null },
    { tool: "cutout", check: "cutout_edges", events: 2, with_issues: 1, items: 10, issues: 1, issues_per_item: 0.1 },
    { tool: "upscale", check: "upscale_size", events: 1, with_issues: 1, items: 10, issues: 2, issues_per_item: 0.2 },
  ]);
  assert.deepEqual(report.feedback, [
    { tool: "cutout", helpful: 2, unhelpful: 1, total: 3, helpful_rate: 0.6667 },
    { tool: "upscale", helpful: 1, unhelpful: 0, total: 1, helpful_rate: 1 },
  ]);
  assert.deepEqual(report.totals, {
    checks: { events: 4, with_issues: 3, items: 20, issues: 4 },
    feedback: { helpful: 3, unhelpful: 1, total: 4 },
  });
  assert.deepEqual(report.excluded, { invalid: 0, duplicate_events: 0, unlisted_tool: 0, unlisted_check: 0 });
});

test("deduplicates redelivered events by uuid and rejects invalid rows", () => {
  const q = checkEvent("cutout", "cutout_edges", 5, 1);
  const f = feedbackEvent("cutout", "helpful");
  const report = quality(
    [
      q,
      { ...q },
      f,
      { ...f },
      checkEvent("cutout", "cutout_edges", -1, 0),
      checkEvent("cutout", "cutout_edges", 1.5, 0),
      checkEvent("cutout", "cutout_edges", 5, 1_000_001),
      checkEvent("cutout", "cutout_edges", "5", 0),
      checkEvent("cutout", "cutout_edges", 5, 0, { action: "other" }),
      feedbackEvent("cutout", "neutral"),
      checkEvent("cutout", "cutout_edges", 5, 0, {}, { timestamp: "not a date" }),
      checkEvent("cutout", "cutout_edges", 5, 0, { distinct_id: id() }),
      { event: "td_quality", uuid: id(), timestamp: at(1), distinct_id: id(), properties: null },
    ],
    { checks: CHECKS },
  );

  assert.equal(report.totals.checks.events, 1);
  assert.equal(report.totals.feedback.total, 1);
  assert.equal(report.excluded.duplicate_events, 2);
  assert.equal(report.excluded.invalid, 9);
});

test("enforces tool and check allowlists and leaks no ids or free-form strings", () => {
  const secret = "jane@example.com secret invoice";
  const visit = id();
  const eventId = id();
  const report = quality(
    [
      checkEvent("cutout", "cutout_edges", 2, 0, { text: secret, run: id() }, { uuid: eventId, distinct_id: visit }),
      checkEvent("made-up-tool", "cutout_edges", 2, 0),
      checkEvent("home", "cutout_edges", 2, 0),
      checkEvent("__proto__", "cutout_edges", 2, 0),
      checkEvent("cutout", "canary_check", 2, 0),
      checkEvent("cutout", "constructor", 2, 0),
      feedbackEvent("made-up-tool", "helpful"),
      feedbackEvent("cutout", "unhelpful", { note: secret }),
    ],
    { checks: CHECKS },
  );

  assert.equal(report.checks.length, 1);
  assert.equal(report.feedback.length, 1);
  assert.equal(report.excluded.unlisted_tool, 4);
  assert.equal(report.excluded.unlisted_check, 2);

  const json = JSON.stringify(report);
  for (const leak of [secret, visit, eventId, "made-up-tool", "canary_check", "constructor", "__proto__", "2026-12"])
    assert.ok(!json.includes(leak), leak);
});

test("uses eventSchema.options.check by default and respects narrower allowlists", () => {
  assert.ok(LIVE_TOOLS.length > 0 && !LIVE_TOOLS.includes("home"));
  const schemaChecks = eventSchema.options.check;
  if (Array.isArray(schemaChecks) && schemaChecks.length > 0) {
    const r = quality([
      checkEvent("cutout", schemaChecks[0], 3, 1),
      checkEvent("cutout", "not_in_schema_check", 3, 1),
    ]);
    assert.equal(r.checks.length, 1);
    assert.equal(r.checks[0].check, schemaChecks[0]);
    assert.equal(r.excluded.unlisted_check, 1);
  } else {
    const r = quality([checkEvent("cutout", "cutout_edges", 3, 1)]);
    assert.deepEqual(r.checks, []);
    assert.equal(r.excluded.unlisted_check, 1);
  }

  const narrow = quality(
    [checkEvent("cutout", "cutout_edges", 2, 0), feedbackEvent("upscale", "helpful")],
    { tools: ["cutout"], checks: CHECKS },
  );
  assert.equal(narrow.checks.length, 1);
  assert.deepEqual(narrow.feedback, []);
  assert.equal(narrow.excluded.unlisted_tool, 1);

  assert.deepEqual(quality(null), {
    checks: [],
    feedback: [],
    totals: { checks: { events: 0, with_issues: 0, items: 0, issues: 0 }, feedback: { helpful: 0, unhelpful: 0, total: 0 } },
    excluded: { invalid: 0, duplicate_events: 0, unlisted_tool: 0, unlisted_check: 0 },
  });
});
