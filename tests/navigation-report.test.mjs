import test from "node:test";
import assert from "node:assert/strict";
import { navigation, LIVE_TOOLS, SURFACES, RETURN_BANDS } from "../scripts/analytics/navigation.mjs";

let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const at = (sec) => new Date(Date.UTC(2026, 11, 1, 10, 0, sec)).toISOString();

const open = (visit, sec, tool, surface = "web", props = {}, extra = {}) => ({
  event: "td_tool_opened",
  uuid: id(),
  timestamp: at(sec),
  distinct_id: visit,
  properties: { tool, surface, action: "switch", distinct_id: visit, ...props },
  ...extra,
});

const view = (visit, sec, return_band, surface = "web", props = {}, extra = {}) => ({
  event: "td_page_viewed",
  uuid: id(),
  timestamp: at(sec),
  distinct_id: visit,
  properties: { tool: "home", surface, action: surface === "panel" ? "panel" : "home", return_band, distinct_id: visit, ...props },
  ...extra,
});

test("counts same-visit tool transitions ordered by timestamp and grouped by surface", () => {
  const v1 = id(), v2 = id(), v3 = id();
  const result = navigation([
    // Out-of-order timestamps in v1: transcribe -> voice -> cutout
    open(v1, 20, "cutout", "web"),
    open(v1, 0, "transcribe", "web"),
    open(v1, 10, "voice", "web"),
    // Consecutive duplicate open of transcribe collapses; then transcribe -> voice
    open(v2, 0, "transcribe", "web"),
    open(v2, 5, "transcribe", "web"),
    open(v2, 12, "voice", "web"),
    // Separate surface (panel): voice -> transcribe
    open(v3, 0, "voice", "panel"),
    open(v3, 8, "transcribe", "panel"),
  ]);

  assert.deepEqual(result.transitions, [
    { surface: "panel", from: "voice", to: "transcribe", count: 1 },
    { surface: "web", from: "transcribe", to: "voice", count: 2 },
    { surface: "web", from: "voice", to: "cutout", count: 1 },
  ]);
  assert.equal(result.by_surface.web.visits, 2);
  assert.equal(result.by_surface.web.multi_tool_visits, 2);
  assert.equal(result.by_surface.web.tool_opens, 6);
  assert.equal(result.by_surface.web.transitions, 3);
  assert.equal(result.by_surface.panel.visits, 1);
  assert.equal(result.by_surface.panel.transitions, 1);
});

test("does not create transitions across visits or surfaces", () => {
  const a = id(), b = id();
  const result = navigation([
    open(a, 0, "voice", "web"),
    open(b, 5, "transcribe", "web"),
    open(a, 10, "cutout", "panel"),
  ]);
  assert.deepEqual(result.transitions, []);
  assert.equal(result.by_surface.web.visits, 2);
  assert.equal(result.by_surface.web.multi_tool_visits, 0);
  assert.equal(result.by_surface.panel.visits, 1);
});

test("counts return_band on td_page_viewed once per visit using earliest timestamp", () => {
  const v1 = id(), v2 = id(), v3 = id();
  const result = navigation([
    // v1 arrives out of order: earliest view is week, later view in same visit is same_day
    view(v1, 15, "same_day", "web"),
    view(v1, 0, "week", "web"),
    open(v1, 20, "voice", "web"),
    view(v2, 0, "first", "panel"),
    view(v3, 0, "later", "web"),
  ]);

  assert.deepEqual(result.return_bands, {
    first: 1,
    same_day: 0,
    week: 1,
    month: 0,
    later: 1,
    unknown: 0,
  });
  assert.equal(result.by_surface.web.return_bands.week, 1);
  assert.equal(result.by_surface.web.return_bands.later, 1);
  assert.equal(result.by_surface.web.return_bands.same_day, 0);
  assert.equal(result.by_surface.panel.return_bands.first, 1);
  // v1 had both page_viewed and tool_opened on web; counted as one visit
  assert.equal(result.by_surface.web.visits, 2);
});

test("deduplicates repeated uuids and drops ambiguous timestamp ties", () => {
  const v1 = id(), v2 = id(), v3 = id();
  const dup = open(v1, 0, "voice", "web");
  const result = navigation([
    dup,
    { ...dup },
    open(v1, 10, "transcribe", "web"),
    // v2 has simultaneous opens of different tools at t=10
    open(v2, 0, "voice", "web"),
    open(v2, 10, "transcribe", "web"),
    open(v2, 10, "upscale", "web"),
    open(v2, 20, "cutout", "web"),
    // v3 has conflicting return_bands at the exact same earliest timestamp
    view(v3, 0, "first", "web"),
    view(v3, 0, "month", "web"),
  ]);

  assert.deepEqual(result.transitions, [
    { surface: "web", from: "voice", to: "transcribe", count: 1 },
  ]);
  assert.equal(result.excluded.duplicate_events, 1);
  assert.equal(result.excluded.ambiguous_order, 1);
  assert.equal(result.excluded.ambiguous_return_band, 1);
  assert.equal(result.return_bands.first, 0);
  assert.equal(result.return_bands.month, 0);
});

test("enforces catalog, surface and return_band allowlists and never outputs ids or free text", () => {
  const secretVisit = "visit-secret-jane@example.com";
  const secretUuid = "uuid-secret-9999";
  const secretText = "private-medical-record";
  const v = id();

  const result = navigation([
    // Valid transitions and page view with secret visit/uuid and extra free-text props
    {
      event: "td_page_viewed",
      uuid: secretUuid,
      timestamp: at(0),
      distinct_id: secretVisit,
      properties: { surface: "web", return_band: "month", note: secretText },
    },
    {
      event: "td_tool_opened",
      uuid: id(),
      timestamp: at(5),
      distinct_id: secretVisit,
      properties: { tool: "voice", surface: "web", query: secretText },
    },
    // Home library open is not a catalog tool and is skipped without breaking voice -> cutout
    open(secretVisit, 8, "home", "web"),
    open(secretVisit, 12, "cutout", "web"),
    // Invalid / unallowlisted rows
    open(v, 0, "made-up-tool", "web"),
    open(v, 1, "voice", "desktop"),
    view(v, 2, "forever", "web"),
    view(v, 3, undefined, "web"),
    { event: "td_tool_opened", uuid: id(), timestamp: "not-a-date", distinct_id: v, properties: { tool: "voice", surface: "web" } },
    { event: "td_tool_opened", uuid: id(), timestamp: at(4), distinct_id: v, properties: { tool: "voice", surface: "web", distinct_id: id() } },
    // Unrelated PostHog events are ignored, not invalid
    { event: "td_run_started", uuid: id(), timestamp: at(5), distinct_id: v, properties: { tool: "voice", surface: "web" } },
    null,
  ]);

  assert.deepEqual(result.transitions, [
    { surface: "web", from: "voice", to: "cutout", count: 1 },
  ]);
  assert.equal(result.return_bands.month, 1);
  assert.equal(result.excluded.invalid, 7);
  assert.equal(result.excluded.missing_return_band, 1);

  const serialized = JSON.stringify(result);
  for (const forbidden of [secretVisit, secretUuid, secretText, v, "made-up-tool", "desktop", "forever", "home", "2026-12"]) {
    assert.ok(!serialized.includes(forbidden), `leaked ${forbidden}`);
  }
});

test("uses live catalog allowlist by default and tolerates non-array input", () => {
  assert.ok(LIVE_TOOLS.length > 0);
  assert.ok(LIVE_TOOLS.includes("voice") && LIVE_TOOLS.includes("transcribe"));
  assert.ok(!LIVE_TOOLS.includes("home"));
  assert.deepEqual(SURFACES, ["web", "panel"]);
  assert.deepEqual(RETURN_BANDS, ["first", "same_day", "week", "month", "later", "unknown"]);

  const v = id();
  assert.deepEqual(
    navigation([open(v, 0, "voice"), open(v, 5, "transcribe")], { tools: ["voice"] }).transitions,
    [],
  );
  assert.deepEqual(navigation(null).transitions, []);
  assert.deepEqual(navigation(undefined).return_bands.first, 0);
});
