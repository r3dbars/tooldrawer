// Offline aggregation of same-visit tool transitions and return bands from
// exported PostHog event rows: { event, properties, timestamp, uuid, distinct_id }.
// Output holds aggregate counts and allowlisted catalog tool ids, surfaces and
// return bands only. Visit ids, event uuids, timestamps and free text never leave
// this module.
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { eventSchema } from "../../src/worker/observability.js";

export const LIVE_TOOLS = Object.freeze(TOOLS_CATALOG.filter((t) => t.status === "live").map((t) => t.id));
export const SURFACES = Object.freeze([...eventSchema.options.surface]);
export const RETURN_BANDS = Object.freeze(["first", "same_day", "week", "month", "later", "unknown"]);

const SURFACE_SET = new Set(SURFACES);
const BAND_SET = new Set(RETURN_BANDS);

const nonEmpty = (v) => (typeof v === "string" && v.length > 0 ? v : undefined);
const emptyBands = () => Object.fromEntries(RETURN_BANDS.map((b) => [b, 0]));

/**
 * @param {Array<{event:string, properties:object, timestamp:string, uuid?:string, distinct_id:string}>} events
 * @param {{tools?: Iterable<string>}} [options]
 */
export function navigation(events, { tools = LIVE_TOOLS } = {}) {
  const allowedTools = new Set(tools);
  const excluded = {
    invalid: 0,
    duplicate_events: 0,
    missing_return_band: 0,
    ambiguous_order: 0,
    ambiguous_return_band: 0,
  };
  const return_bands = emptyBands();
  const by_surface = Object.fromEntries(
    SURFACES.map((surface) => [
      surface,
      { visits: 0, multi_tool_visits: 0, tool_opens: 0, transitions: 0, return_bands: emptyBands() },
    ]),
  );

  const seen = new Set();
  const visits = new Map();

  for (const row of Array.isArray(events) ? events : []) {
    if (!row || typeof row !== "object") {
      excluded.invalid++;
      continue;
    }
    const kind = row.event;
    if (kind !== "td_tool_opened" && kind !== "td_page_viewed") continue;

    const p = row.properties;
    const time = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : NaN;
    const rowVisit = nonEmpty(row.distinct_id);
    const propVisit = p && typeof p === "object" && !Array.isArray(p) ? nonEmpty(p.distinct_id) : undefined;
    const visit = rowVisit ?? propVisit;
    const hasUuid = row.uuid !== undefined && row.uuid !== null;
    const uuid = hasUuid ? nonEmpty(row.uuid) : undefined;

    if (
      !p ||
      typeof p !== "object" ||
      Array.isArray(p) ||
      !visit ||
      (row.distinct_id !== undefined && !rowVisit) ||
      (p.distinct_id !== undefined && (!propVisit || propVisit !== visit)) ||
      (hasUuid && !uuid) ||
      !Number.isFinite(time) ||
      !SURFACE_SET.has(p.surface)
    ) {
      excluded.invalid++;
      continue;
    }

    if (kind === "td_tool_opened") {
      if (!allowedTools.has(p.tool)) {
        excluded.invalid++;
        continue;
      }
    } else if (p.return_band === undefined) {
      excluded.missing_return_band++;
      continue;
    } else if (!BAND_SET.has(p.return_band)) {
      excluded.invalid++;
      continue;
    }

    if (uuid) {
      if (seen.has(uuid)) {
        excluded.duplicate_events++;
        continue;
      }
      seen.add(uuid);
    }

    const surface = p.surface;
    const key = visit + "\u0000" + surface;
    let v = visits.get(key);
    if (!v) visits.set(key, (v = { surface, opens: [], pageViews: [] }));

    if (kind === "td_tool_opened") {
      v.opens.push({ time, tool: p.tool });
      by_surface[surface].tool_opens++;
    } else {
      v.pageViews.push({ time, band: p.return_band });
    }
  }

  const transitionCounts = new Map();

  for (const { surface, opens, pageViews } of visits.values()) {
    const summary = by_surface[surface];
    summary.visits++;

    if (opens.length) {
      opens.sort((a, b) => a.time - b.time);
      if (new Set(opens.map((o) => o.tool)).size >= 2) summary.multi_tool_visits++;

      let prev = null;
      for (let i = 0; i < opens.length; ) {
        const t = opens[i].time;
        const atTime = new Set();
        while (i < opens.length && opens[i].time === t) {
          atTime.add(opens[i].tool);
          i++;
        }
        if (atTime.size > 1) {
          excluded.ambiguous_order++;
          prev = null;
          continue;
        }
        const [tool] = atTime;
        if (prev && prev !== tool) {
          const tk = surface + "\u0000" + prev + "\u0000" + tool;
          let pair = transitionCounts.get(tk);
          if (!pair) transitionCounts.set(tk, (pair = { surface, from: prev, to: tool, count: 0 }));
          pair.count++;
          summary.transitions++;
        }
        prev = tool;
      }
    }

    if (pageViews.length) {
      pageViews.sort((a, b) => a.time - b.time);
      const firstTime = pageViews[0].time;
      const firstBands = new Set();
      for (const pv of pageViews) {
        if (pv.time !== firstTime) break;
        firstBands.add(pv.band);
      }
      if (firstBands.size === 1) {
        const [band] = firstBands;
        return_bands[band]++;
        summary.return_bands[band]++;
      } else {
        excluded.ambiguous_return_band++;
      }
    }
  }

  const transitions = [...transitionCounts.values()].sort(
    (a, b) =>
      a.surface.localeCompare(b.surface) ||
      b.count - a.count ||
      a.from.localeCompare(b.from) ||
      a.to.localeCompare(b.to),
  );

  return { transitions, return_bands, by_surface, excluded };
}
