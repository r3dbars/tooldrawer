// Offline comparison of aggregate missed capabilities from exported PostHog
// events: server-side MCP misses ($mcp_tool_call with missing_capability) and
// opt-in web search misses (td_action_taken with action "search_empty").
// Output holds aggregate counts, shares and allowlisted categories from
// intentCategories only: never uuids, distinct ids, tool ids, timestamps or raw text.
import { pathToFileURL } from "node:url";
import { intentCategories } from "../../src/tools/intent-category.js";

export const CATEGORIES = Object.freeze([...intentCategories]);
export const MISSING_CAPABILITIES = Object.freeze([
  "no_match",
  "unavailable",
  "unknown_tool",
  "unknown_input_key",
]);
export const INTENT_SOURCES = Object.freeze(["query", "tool", "none"]);

const ALLOWED_CATEGORIES = new Set(CATEGORIES);
const ALLOWED_CAPABILITIES = new Set(MISSING_CAPABILITIES);
const ALLOWED_SOURCES = new Set(INTENT_SOURCES);
const WEB_SURFACES = new Set(["web", "panel"]);

const counts = (keys) => Object.fromEntries(keys.map((k) => [k, 0]));
const round = (x) => Math.round(x * 10000) / 10000 || 0;
const categoryOf = (v) => (typeof v === "string" && ALLOWED_CATEGORIES.has(v) ? v : "unknown");
const sourceOf = (v) => (typeof v === "string" && ALLOWED_SOURCES.has(v) ? v : "none");

function classify(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.event !== "string") return;
  const p = raw.properties;
  if (!p || typeof p !== "object" || Array.isArray(p)) return;
  const uuid = typeof raw.uuid === "string" && raw.uuid ? raw.uuid : undefined;

  if (raw.event === "$mcp_tool_call") {
    if (typeof p.missing_capability !== "string" || !ALLOWED_CAPABILITIES.has(p.missing_capability)) return;
    return {
      channel: "mcp",
      uuid,
      category: categoryOf(p.intent),
      capability: p.missing_capability,
      intentSource: sourceOf(p.intent_source),
    };
  }

  if (
    (raw.event === "td_action_taken" || raw.event === "action_taken") &&
    p.action === "search_empty" &&
    (p.surface === undefined || (typeof p.surface === "string" && WEB_SURFACES.has(p.surface)))
  ) {
    return {
      channel: "web",
      uuid,
      category: categoryOf(p.intent),
    };
  }
}

/**
 * Aggregate and compare missed capabilities across MCP calls and opt-in web
 * searches using only allowlisted intentCategories.
 *
 * @param {Array<{event: string, properties: object, uuid?: string}>} events
 */
export function gaps(events) {
  const rows = { total: 0, valid: 0, duplicates: 0, skipped: 0 };
  const mcp = {
    total: 0,
    by_category: counts(CATEGORIES),
    by_capability: counts(MISSING_CAPABILITIES),
    by_intent_source: counts(INTENT_SOURCES),
  };
  const web = {
    total: 0,
    opt_in: true,
    by_category: counts(CATEGORIES),
  };

  const perCategory = new Map(
    CATEGORIES.map((category) => [
      category,
      {
        capabilities: counts(MISSING_CAPABILITIES),
        sources: counts(INTENT_SOURCES),
      },
    ]),
  );

  const seen = new Set();
  const listIn = Array.isArray(events) ? events : [];
  for (let idx = 0; idx < listIn.length; idx++) {
    const raw = listIn[idx];
    rows.total++;
    if (!raw || typeof raw !== "object") {
      rows.skipped++;
      continue;
    }
    const ev = raw.event;
    if (ev === "$mcp_tool_call") {
      const p = raw.properties;
      if (!p || typeof p !== "object" || Array.isArray(p) ||
          typeof p.missing_capability !== "string" || !ALLOWED_CAPABILITIES.has(p.missing_capability)) {
        rows.skipped++;
        continue;
      }
      const uuid = typeof raw.uuid === "string" && raw.uuid ? raw.uuid : undefined;
      if (uuid) {
        if (seen.has(uuid)) { rows.duplicates++; continue; }
        seen.add(uuid);
      }
      rows.valid++;
      const cat = categoryOf(p.intent);
      const cap = p.missing_capability;
      const src = sourceOf(p.intent_source);
      mcp.total++;
      mcp.by_category[cat]++;
      mcp.by_capability[cap]++;
      mcp.by_intent_source[src]++;
      const detail = perCategory.get(cat);
      detail.capabilities[cap]++;
      detail.sources[src]++;
    } else if (ev === "td_action_taken" || ev === "action_taken") {
      const p = raw.properties;
      if (!p || typeof p !== "object" || Array.isArray(p) || p.action !== "search_empty" ||
          (p.surface !== undefined && (typeof p.surface !== "string" || !WEB_SURFACES.has(p.surface)))) {
        rows.skipped++;
        continue;
      }
      const uuid = typeof raw.uuid === "string" && raw.uuid ? raw.uuid : undefined;
      if (uuid) {
        if (seen.has(uuid)) { rows.duplicates++; continue; }
        seen.add(uuid);
      }
      rows.valid++;
      web.total++;
      web.by_category[categoryOf(p.intent)]++;
    } else {
      rows.skipped++;
    }
  }

  const comparison = [];
  for (const category of CATEGORIES) {
    const mcpCount = mcp.by_category[category];
    const webCount = web.by_category[category];
    const total = mcpCount + webCount;
    if (!total) continue;
    const mcpShare = mcp.total ? round(mcpCount / mcp.total) : 0;
    const webShare = web.total ? round(webCount / web.total) : 0;
    const detail = perCategory.get(category);
    comparison.push({
      category,
      total,
      mcp: mcpCount,
      mcp_share: mcpShare,
      web: webCount,
      web_share: webShare,
      share_diff: round(mcpShare - webShare),
      mcp_capabilities: detail.capabilities,
      mcp_intent_sources: detail.sources,
    });
  }

  comparison.sort(
    (a, b) =>
      b.total - a.total ||
      b.mcp - a.mcp ||
      b.web - a.web ||
      (a.category < b.category ? -1 : a.category > b.category ? 1 : 0),
  );

  return { rows, mcp, web, comparison };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { readFile } = await import("node:fs/promises");
  const file = process.argv[2];
  if (!file) {
    console.error("usage: node scripts/analytics/gaps.mjs events.json");
    process.exit(2);
  }
  const data = JSON.parse(await readFile(file, "utf8"));
  console.log(JSON.stringify(gaps(Array.isArray(data) ? data : data.results), null, 2));
}
