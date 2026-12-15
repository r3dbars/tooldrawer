// Offline aggregation of same-visit tool transitions and return bands from
// exported PostHog event rows: { event, properties, timestamp, uuid, distinct_id }.
// Output holds aggregate counts and allowlisted catalog tool ids, surfaces and
// return bands only. Visit ids, event uuids, timestamps and free text never leave
// this module.
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { eventSchema } from "../../src/worker/observability.js";
import { eventTime, DEDUPED_UUIDS } from "./journeys.mjs";

export const LIVE_TOOLS = Object.freeze(TOOLS_CATALOG.filter((t) => t.status === "live").map((t) => t.id));
export const SURFACES = Object.freeze([...eventSchema.options.surface]);
export const RETURN_BANDS = Object.freeze(["first", "same_day", "week", "month", "later", "unknown"]);

const DEFAULT_TOOLS_SET = new Set(LIVE_TOOLS);
const SURFACE_SET = new Set(SURFACES);
const BAND_SET = new Set(RETURN_BANDS);

const nonEmpty = (v) => (typeof v === "string" && v.length > 0 ? v : undefined);
const emptyBands = () => ({ first: 0, same_day: 0, week: 0, month: 0, later: 0, unknown: 0 });

/**
 * @param {Array<{event:string, properties:object, timestamp:string, uuid?:string, distinct_id:string}>} events
 * @param {{tools?: Iterable<string>}} [options]
 */
export function navigation(events, { tools = LIVE_TOOLS } = {}) {
  const allowedTools = tools === LIVE_TOOLS ? DEFAULT_TOOLS_SET : new Set(tools);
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

  const listIn = Array.isArray(events) ? events : [];
  const seen = listIn[DEDUPED_UUIDS] === true ? null : new Set();
  const visitsBySurface = new Map();
  for (let i = 0; i < SURFACES.length; i++) visitsBySurface.set(SURFACES[i], new Map());

  for (let idx = 0; idx < listIn.length; idx++) {
    const row = listIn[idx];
    if (!row || typeof row !== "object") {
      excluded.invalid++;
      continue;
    }
    const kind = row.event;
    if (kind !== "td_tool_opened" && kind !== "td_page_viewed") continue;

    const p = row.properties;
    const rowVisit = nonEmpty(row.distinct_id);
    const propVisit = p && typeof p === "object" && !Array.isArray(p) ? nonEmpty(p.distinct_id) : undefined;
    const visit = rowVisit ?? propVisit;
    const hasUuid = row.uuid !== undefined && row.uuid !== null;
    const uuid = hasUuid ? nonEmpty(row.uuid) : undefined;
    let time = NaN;

    if (
      !p ||
      typeof p !== "object" ||
      Array.isArray(p) ||
      !visit ||
      (row.distinct_id !== undefined && !rowVisit) ||
      (p.distinct_id !== undefined && (!propVisit || propVisit !== visit)) ||
      (hasUuid && !uuid) ||
      !SURFACE_SET.has(p.surface) ||
      typeof row.timestamp !== "string" ||
      !Number.isFinite((time = eventTime(row)))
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

    if (seen && uuid) {
      if (seen.has(uuid)) {
        excluded.duplicate_events++;
        continue;
      }
      seen.add(uuid);
    }

    const surface = p.surface;
    const surfVisits = visitsBySurface.get(surface);
    let v = surfVisits.get(visit);
    if (!v) surfVisits.set(visit, (v = { opens: null, firstPvTime: Infinity, firstPvBand: null, pvAmbiguous: false }));

    if (kind === "td_tool_opened") {
      if (!v.opens) v.opens = [];
      v.opens.push({ time, tool: p.tool });
      by_surface[surface].tool_opens++;
    } else {
      const band = p.return_band;
      if (time < v.firstPvTime) {
        v.firstPvTime = time;
        v.firstPvBand = band;
        v.pvAmbiguous = false;
      } else if (time === v.firstPvTime && band !== v.firstPvBand) {
        v.pvAmbiguous = true;
      }
    }
  }

  const transitionCounts = new Map();

  for (const [surface, surfVisits] of visitsBySurface) {
    const summary = by_surface[surface];
    for (const v of surfVisits.values()) {
      summary.visits++;
      const opens = v.opens;
      if (opens) {
        const oLen = opens.length;
        if (oLen > 1) {
          let sorted = true;
          const t0Tool = opens[0].tool;
          let multi = false;
          for (let i = 1; i < oLen; i++) {
            if (opens[i - 1].time > opens[i].time) sorted = false;
            if (opens[i].tool !== t0Tool) multi = true;
          }
          if (!sorted) opens.sort((a, b) => a.time - b.time);
          if (multi) summary.multi_tool_visits++;
        }

        let prev = null;
        for (let i = 0; i < oLen; ) {
          const t = opens[i].time;
          const tool0 = opens[i].tool;
          let sameTool = true;
          i++;
          while (i < oLen && opens[i].time === t) {
            if (opens[i].tool !== tool0) sameTool = false;
            i++;
          }
          if (!sameTool) {
            excluded.ambiguous_order++;
            prev = null;
            continue;
          }
          if (prev && prev !== tool0) {
            const tk = surface + "\u0000" + prev + "\u0000" + tool0;
            let pair = transitionCounts.get(tk);
            if (!pair) transitionCounts.set(tk, (pair = { surface, from: prev, to: tool0, count: 0 }));
            pair.count++;
            summary.transitions++;
          }
          prev = tool0;
        }
      }

      if (v.firstPvBand !== null) {
        if (!v.pvAmbiguous) {
          return_bands[v.firstPvBand]++;
          summary.return_bands[v.firstPvBand]++;
        } else {
          excluded.ambiguous_return_band++;
        }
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
