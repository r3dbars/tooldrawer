import { TOOL_IDS, eventTime, DEDUPED_UUIDS, UUID_V4_VALID } from "./journeys.mjs";
import { eventSchema, MCP_CLIENT_NAMES } from "../../src/worker/observability.js";
import { isDiagnostic } from "./diagnostic-events.mjs";
import { CALL_LINKS } from "../../src/telemetry/vocab.js";

// Aggregate the MCP hand-off funnel from exported PostHog events:
// panel offered by the server -> host.result in the panel with the same call_id
// -> run_started bound to that call_id -> run_finished -> export or host context.
// A Voice panel that opts in after the result reports no host.result. Its first
// run then arrives with host.linked naming the call and that run; that stands in
// for the result only beside that exact run, never alongside a host.result.
// Output holds counts only. Any join that is ambiguous, out of order or across
// tools is dropped and counted under `dropped`, never guessed.

// The MCP protocol distinguishes individual clients within host families.
// Every label the Worker can record (src/worker/observability.js MCP_CLIENT_NAMES).
const mcpClients = new Set([...eventSchema.options.client, ...MCP_CLIENT_NAMES]);
export const mcpClient = name => mcpClients.has(name) ? name : "unknown";

export const MAX_EVENTS = 200_000;
const ENDINGS = ["ready", "empty", "cancelled", "failed", "timeout", "blocked", "step_complete"];
const EXPORTS = eventSchema.actions.export;
const CONTEXT = ["context_sent", "context_failed"];
const ENDING_SET = new Set(ENDINGS);
const EXPORT_BIT = new Map(EXPORTS.map((k, i) => [k, 1 << i]));
const HOST_CONFIRMED_BIT = EXPORT_BIT.get("host_confirmed");
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const toolId = /^[a-z0-9_-]{1,64}$/;
const LINK_TOOLS = new Set(["voice"]);
// host.linked is queued with its run_started; a split or retried batch can land apart.
export const LINK_SKEW_MS = 10_000;
// Why a card run has, or lacks, its call ID (`call_link` on td_run_started).
// `not_sent`: a card build from before the label; `invalid`: not a known label.
const CALL_LINK_SET = new Set(CALL_LINKS);
export const linkReason = v => v === undefined || v === null ? "not_sent" : CALL_LINK_SET.has(v) ? v : "invalid";

const validUuid = (v) => (typeof v === "string" && v.length === 36 && uuid.test(v) ? v : undefined);
const validTool = (v) => (typeof v === "string" && v.length >= 1 && v.length <= 64 && toolId.test(v) ? v : undefined);

function bump(obj, key, n = 1) {
  if (n) obj[key] = (obj[key] || 0) + n;
}

const CALL_DUP_OFFER = 1;
const CALL_DUP_RESULT = 2;
const CALL_DUP_LINK = 4;
const CALL_DUP_START = 8;
const RUN_DUP_START = 1;
const RUN_DUP_END = 2;

function getCallSlot(byCall, call) {
  let slot = byCall.get(call);
  if (!slot) {
    slot = { offer: null, result: null, link: null, start: null, dups: 0 };
    byCall.set(call, slot);
  }
  return slot;
}

function getRunSlot(byRun, run) {
  let slot = byRun.get(run);
  if (!slot) {
    slot = { start: null, end: null, exports: null, contexts: null, dups: 0 };
    byRun.set(run, slot);
  }
  return slot;
}

export function handoffs(events) {
  const out = {
    events: 0,
    skipped: 0,
    truncated: false,
    offered: 0,
    result: 0,
    linked: 0,
    run_started: 0,
    ended: 0,
    endings: { ready: 0, empty: 0, cancelled: 0, failed: 0, timeout: 0, blocked: 0, step_complete: 0 },
    exported: 0,
    exports: Object.fromEntries(EXPORTS.map(action => [action, 0])),
    context: 0,
    contexts: { context_sent: 0, context_failed: 0 },
    dropped: {},
    by_client_tool: [],
    // Every card run start, with or without a call ID, and the unlinked ones by
    // the card's own reason. Counts only.
    card_runs: { started: 0, with_call_id: 0, unlinked: {} },
  };
  if (!Array.isArray(events)) return out;

  const deduped = events[DEDUPED_UUIDS] === true;
  const seen = deduped ? null : new Set();
  const validVisits = new Set();
  const validTools = new Set();
  const checkVisit = (v) => {
    if (typeof v !== "string" || v.length !== 36) return undefined;
    if (validVisits.has(v)) return v;
    if (uuid.test(v)) { validVisits.add(v); return v; }
    return undefined;
  };
  const checkTool = (v) => {
    if (typeof v !== "string") return undefined;
    if (TOOL_IDS.has(v) || validTools.has(v)) return v;
    if (v.length >= 1 && v.length <= 64 && toolId.test(v)) { validTools.add(v); return v; }
    return undefined;
  };

  // Unified call-keyed and run-keyed tables collapse 14 separate Maps/Sets to 2.
  const byCall = new Map();
  const byRun = new Map();
  let offerDups = 0, resultDups = 0, linkDups = 0, startDups = 0;
  const offerSlots = [];
  const firstRun = new Map();
  const allStartList = [];
  const boundStarts = [];
  let hasUnboundStart = false;
  const exportEvents = [];
  const scopedContextEvents = [];
  const unscopedContexts = new Map();
  const maxUnscopedTime = new Map();

  for (let idx = 0; idx < events.length; idx++) {
    // Diagnostic events are never hand-off steps. Skip them before the budget so a busy window
    // of control taps or model stages cannot truncate the hand-offs.
    if (isDiagnostic(events[idx]?.event)) continue;
    if (out.events >= MAX_EVENTS) {
      out.truncated = true;
      return out;
    }
    out.events++;
    const raw = events[idx];
    if (!raw || typeof raw !== "object" || typeof raw.event !== "string") {
      out.skipped++;
      continue;
    }
    const t = eventTime(raw);
    if (!Number.isFinite(t)) {
      out.skipped++;
      continue;
    }
    if (seen) {
      const eid = raw[UUID_V4_VALID] === true ? raw.uuid : validUuid(raw.uuid);
      if (eid) {
        if (seen.has(eid)) {
          out.skipped++;
          continue;
        }
        seen.add(eid);
      }
    }

    const rawEvent = raw.event;
    const ev = rawEvent.startsWith("td_") ? rawEvent.slice(3) : rawEvent;
    const p = raw.properties && typeof raw.properties === "object" ? raw.properties : null;
    if (!p) continue;

    if (ev === "$mcp_tool_call") {
      if (p.outcome !== "panel_offered") continue;
      const tool = checkTool(p.tool);
      if (!tool) continue;
      const rawCall = p.call_id;
      let cSlot = byCall.get(rawCall);
      if (!cSlot) {
        if (!validUuid(rawCall)) continue;
        cSlot = { offer: null, result: null, link: null, start: null, dups: 0 };
        byCall.set(rawCall, cSlot);
      }
      if (cSlot.dups & CALL_DUP_OFFER) continue;
      if (cSlot.offer) {
        cSlot.offer = null;
        cSlot.dups |= CALL_DUP_OFFER;
        offerDups++;
      } else {
        cSlot.offer = { t, tool, client: mcpClient(p.$mcp_client_name) };
        offerSlots.push(cSlot);
      }
    } else if (ev === "host") {
      const action = p.action;
      if (action === "result") {
        const visit = checkVisit(raw.distinct_id ?? p.distinct_id);
        if (!visit) continue;
        const tool = checkTool(p.tool);
        if (!tool) continue;
        const rawCall = p.call_id;
        let cSlot = byCall.get(rawCall);
        if (!cSlot) {
          if (!validUuid(rawCall)) continue;
          cSlot = { offer: null, result: null, link: null, start: null, dups: 0 };
          byCall.set(rawCall, cSlot);
        }
        if (cSlot.dups & CALL_DUP_RESULT) continue;
        if (cSlot.result) {
          cSlot.result = null;
          cSlot.dups |= CALL_DUP_RESULT;
          resultDups++;
        } else {
          cSlot.result = { t, visit, tool };
        }
      } else if (action === "linked") {
        const visit = checkVisit(raw.distinct_id ?? p.distinct_id);
        if (!visit) continue;
        const tool = checkTool(p.tool);
        if (!tool) continue;
        const rawRun = p.run;
        const run = byRun.has(rawRun) ? rawRun : validUuid(rawRun);
        if (!run) continue;
        const rawCall = p.call_id;
        let cSlot = byCall.get(rawCall);
        if (!cSlot) {
          if (!validUuid(rawCall)) continue;
          cSlot = { offer: null, result: null, link: null, start: null, dups: 0 };
          byCall.set(rawCall, cSlot);
        }
        if (cSlot.dups & CALL_DUP_LINK) continue;
        if (cSlot.link) {
          cSlot.link = null;
          cSlot.dups |= CALL_DUP_LINK;
          linkDups++;
        } else {
          cSlot.link = { t, visit, tool, run };
        }
      } else if (action === "context_sent" || action === "context_failed") {
        const visit = checkVisit(raw.distinct_id ?? p.distinct_id);
        if (!visit) continue;
        const tool = checkTool(p.tool);
        if (!tool) continue;
        const rawRun = p.run;
        const rSlot = byRun.get(rawRun);
        const run = rSlot ? rawRun : validUuid(rawRun);
        if (run) {
          const rawWf = p.workflow;
          const workflow = rawWf === run ? run : (rawWf !== undefined ? validUuid(rawWf) : undefined);
          scopedContextEvents.push({ t, visit, tool, run, rSlot: rSlot ?? null, workflow, action });
        } else {
          const key = visit + "|" + tool;
          let arr = unscopedContexts.get(key);
          if (!arr) {
            arr = [];
            unscopedContexts.set(key, arr);
            maxUnscopedTime.set(key, t);
          } else if (t > maxUnscopedTime.get(key)) {
            maxUnscopedTime.set(key, t);
          }
          arr.push({ t, action });
        }
      }
    } else if (ev === "run_started") {
      if (p.surface === "panel") {
        out.card_runs.started++;
        if (validUuid(p.call_id)) out.card_runs.with_call_id++;
        else bump(out.card_runs.unlinked, linkReason(p.call_link));
      }
      const visit = checkVisit(raw.distinct_id ?? p.distinct_id);
      const tool = checkTool(p.tool);
      const rawRun = p.run;
      let rSlot = byRun.get(rawRun);
      const run = rSlot ? rawRun : validUuid(rawRun);
      const rawCall = p.call_id;
      let cSlot = rawCall !== undefined ? byCall.get(rawCall) : undefined;
      const call = cSlot ? rawCall : (rawCall !== undefined ? validUuid(rawCall) : undefined);
      const rawWf = p.workflow;
      const workflow = rawWf === run ? run : (rawWf !== undefined ? validUuid(rawWf) : undefined);
      const entry = { t, visit, tool, call, run, rSlot: null, workflow, _owner: undefined, _hasOwner: false };
      if (visit && tool) allStartList.push(entry);
      if (run) {
        if (!rSlot) rSlot = getRunSlot(byRun, run);
        entry.rSlot = rSlot;
        if (!(rSlot.dups & RUN_DUP_START)) {
          if (rSlot.start) {
            rSlot.start = null;
            rSlot.dups |= RUN_DUP_START;
          } else {
            rSlot.start = entry;
          }
        }
        if (visit) {
          const f = firstRun.get(visit);
          if (!f || t < f.t) firstRun.set(visit, { t, run });
          else if (t === f.t && run !== f.run) f.run = undefined;
        }
        if (visit && tool) {
          if (call) {
            if (!cSlot) cSlot = getCallSlot(byCall, call);
            if (!(cSlot.dups & CALL_DUP_START)) {
              if (cSlot.start) {
                cSlot.start = null;
                cSlot.dups |= CALL_DUP_START;
                startDups++;
              } else {
                cSlot.start = entry;
              }
            }
            boundStarts.push(entry);
          } else {
            hasUnboundStart = true;
          }
        }
      }
    } else if (ev === "run_finished") {
      const action = p.action;
      if (typeof action !== "string" || !ENDING_SET.has(action)) continue;
      const rawRun = p.run;
      let rSlot = byRun.get(rawRun);
      if (!rSlot) {
        if (!validUuid(rawRun)) continue;
        rSlot = getRunSlot(byRun, rawRun);
      }
      if (rSlot.dups & RUN_DUP_END) continue;
      if (rSlot.end) {
        rSlot.end = null;
        rSlot.dups |= RUN_DUP_END;
      } else {
        rSlot.end = {
          t,
          visit: checkVisit(raw.distinct_id ?? p.distinct_id),
          tool: checkTool(p.tool),
          action,
        };
      }
    } else if (ev === "export") {
      const action = p.action;
      const bit = typeof action === "string" ? EXPORT_BIT.get(action) : undefined;
      if (!bit) continue;
      const rawRun = p.run;
      const rSlot = byRun.get(rawRun);
      const run = rSlot ? rawRun : validUuid(rawRun);
      if (!run) continue;
      const rawWf = p.workflow;
      const workflow = rawWf === run ? run : (rawWf !== undefined ? validUuid(rawWf) : undefined);
      exportEvents.push({
        t,
        visit: checkVisit(raw.distinct_id ?? p.distinct_id),
        tool: checkTool(p.tool),
        run,
        rSlot: rSlot ?? null,
        workflow,
        bit,
      });
    }
  }

  // Lazy indexes: only build `bound` if an unbound run_started exists, and only build
  // `runsPerVisitTool` if unscoped context acknowledgments exist.
  let bound = null;
  if (hasUnboundStart && boundStarts.length) {
    bound = new Map();
    for (let i = 0; i < boundStarts.length; i++) {
      const s = boundStarts[i];
      const ck = s.visit + "|" + s.tool + "|" + (s.workflow || s.run);
      let list = bound.get(ck);
      if (!list) bound.set(ck, (list = []));
      list.push(s);
    }
  }

  let runsPerVisitTool = null;
  if (unscopedContexts.size) {
    runsPerVisitTool = new Map();
    for (let i = 0; i < allStartList.length; i++) {
      const s = allStartList[i];
      const k = s.visit + "|" + s.tool;
      runsPerVisitTool.set(k, (runsPerVisitTool.get(k) || 0) + 1);
    }
  }

  bump(out.dropped, "offer_duplicate_call", offerDups);
  bump(out.dropped, "result_duplicate_call", resultDups);
  bump(out.dropped, "linked_duplicate_call", linkDups);
  bump(out.dropped, "run_duplicate_call", startDups);

  // Why a host.linked cannot stand in for this call's host.result, if it cannot.
  function linkProblem(link, offer, cSlot) {
    if (!LINK_TOOLS.has(link.tool) || link.tool !== offer.tool) return "linked_tool_mismatch";
    const start = cSlot.start;
    if ((cSlot.dups & CALL_DUP_START) || !start || start.run !== link.run || start.visit !== link.visit ||
        start.tool !== link.tool) return "linked_unmatched_run";
    if (link.t < offer.t || start.t < offer.t) return "linked_before_offer";
    if (Math.abs(start.t - link.t) > LINK_SKEW_MS) return "linked_apart";
    if (firstRun.get(link.visit)?.run !== link.run) return "linked_not_first_run";
  }

  // Retries and later steps keep the workflow of the first run, so one workflow
  // can span several calls when a later call binds a retry or step. A run belongs
  // to the latest call-bound start of its workflow at or before it; when the
  // order is unclear it belongs to none.
  function ownerSlotOf(s) {
    if (s._hasOwner) return s._owner;
    s._hasOwner = true;
    if (s.call) return (s._owner = s.rSlot);
    if (!bound) return undefined;
    const list = bound.get(s.visit + "|" + s.tool + "|" + (s.workflow || s.run));
    if (!list) return undefined;
    let last, tie = false;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (b.t === s.t) return undefined;
      if (b.t > s.t || (last && b.t < last.t)) continue;
      tie = last !== undefined && last.t === b.t;
      last = b;
    }
    return (s._owner = tie ? undefined : last?.rSlot);
  }

  // The call-bound run slot an event is reported for.
  function ownerOf(e) {
    const rSlot = e.rSlot || byRun.get(e.run);
    const start = rSlot?.start;
    if (!start || start.tool !== e.tool || start.visit !== e.visit || start.t > e.t) return undefined;
    if (e.workflow && start.workflow !== e.workflow) return undefined;
    return ownerSlotOf(start);
  }

  for (let i = 0; i < exportEvents.length; i++) {
    const e = exportEvents[i];
    const owner = ownerOf(e);
    if (!owner) continue;
    if (!owner.exports) owner.exports = [e];
    else owner.exports.push(e);
  }

  for (let i = 0; i < scopedContextEvents.length; i++) {
    const e = scopedContextEvents[i];
    const owner = ownerOf(e);
    if (!owner) continue;
    if (!owner.contexts) owner.contexts = [e];
    else owner.contexts.push(e);
  }

  const groups = new Map();
  for (let oIdx = 0; oIdx < offerSlots.length; oIdx++) {
    const cSlot = offerSlots[oIdx];
    const offer = cSlot.offer;
    if (!offer) continue; // duplicated offer
    const tool = TOOL_IDS.has(offer.tool) ? offer.tool : "unknown";
    const group = offer.client + "|" + tool;
    let series = groups.get(group);
    if (!series) {
      series = {
        client: offer.client, tool, offered: 0, result: 0, run_started: 0, ended: 0,
        ready: 0, step_complete: 0, host_confirmed: 0, context_sent: 0,
      };
      groups.set(group, series);
    }
    series.offered++;
    out.offered++;
    if (cSlot.dups & (CALL_DUP_RESULT | CALL_DUP_LINK)) continue;
    const link = cSlot.link;
    let result = cSlot.result;
    if (link && result) {
      bump(out.dropped, "linked_with_result");
      continue;
    }
    if (link) {
      const problem = linkProblem(link, offer, cSlot);
      if (problem) {
        bump(out.dropped, problem);
        continue;
      }
      result = link;
    }
    if (!result) continue;
    if (result.tool !== offer.tool) {
      bump(out.dropped, "result_tool_mismatch");
      continue;
    }
    if (result.t < offer.t) {
      bump(out.dropped, "result_before_offer");
      continue;
    }
    out.result++;
    series.result++;
    if (link) out.linked++;
    if (cSlot.dups & CALL_DUP_START) continue;
    const start = cSlot.start;
    if (!start) continue;
    if (start.visit !== result.visit || start.tool !== result.tool) {
      bump(out.dropped, "run_visit_or_tool_mismatch");
      continue;
    }
    if (!link && start.t < result.t) {
      bump(out.dropped, "run_before_result");
      continue;
    }
    const rSlot = start.rSlot;
    if (rSlot.dups & RUN_DUP_START) {
      bump(out.dropped, "repeated_run");
      continue;
    }
    const sVisit = start.visit, sTool = start.tool, sTime = start.t;
    out.run_started++;
    series.run_started++;

    if (rSlot.dups & RUN_DUP_END) bump(out.dropped, "run_duplicate_ending");
    else {
      const end = rSlot.end;
      if (end) {
        if (end.visit === sVisit && end.tool === sTool && end.t >= sTime) {
          out.ended++;
          series.ended++;
          if (end.action === "ready" || end.action === "step_complete") series[end.action]++;
          out.endings[end.action]++;
        } else {
          bump(out.dropped, "ending_mismatch");
        }
      }
    }

    const exList = rSlot.exports;
    if (exList) {
      let mask = 0;
      for (let i = 0; i < exList.length; i++) {
        const e = exList[i];
        if (e.visit === sVisit && e.tool === sTool && e.t >= sTime) mask |= e.bit;
      }
      if (mask) {
        out.exported++;
        if (mask & HOST_CONFIRMED_BIT) series.host_confirmed++;
        for (let b = 0; b < EXPORTS.length; b++) {
          if (mask & (1 << b)) out.exports[EXPORTS[b]]++;
        }
      }
    }

    // Prefer acknowledgments that name this run. Attribute unscoped ones only
    // when nothing names it and the visit has no other run of this tool.
    let ctxMask = 0;
    const scopedList = rSlot.contexts;
    if (scopedList) {
      for (let i = 0; i < scopedList.length; i++) {
        const e = scopedList[i];
        if (e.visit === sVisit && e.tool === sTool && e.t >= sTime) {
          ctxMask |= e.action === "context_sent" ? 1 : 2;
        }
      }
    }
    if (!ctxMask && runsPerVisitTool) {
      const key = sVisit + "|" + sTool;
      const maxT = maxUnscopedTime.get(key);
      if (maxT !== undefined && maxT >= sTime) {
        if (runsPerVisitTool.get(key) === 1) {
          const uList = unscopedContexts.get(key);
          for (let i = 0; i < uList.length; i++) {
            const e = uList[i];
            if (e.t >= sTime) ctxMask |= e.action === "context_sent" ? 1 : 2;
          }
        } else {
          bump(out.dropped, "context_ambiguous_run");
        }
      }
    }
    if (ctxMask) {
      out.context++;
      if (ctxMask & 1) {
        series.context_sent++;
        out.contexts.context_sent++;
      }
      if (ctxMask & 2) out.contexts.context_failed++;
    }
  }
  out.by_client_tool = [...groups.values()].sort((a,b) => b.offered - a.offered || a.client.localeCompare(b.client) || a.tool.localeCompare(b.tool));
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { readFile } = await import("node:fs/promises");
  const file = process.argv[2];
  if (!file) {
    console.error("usage: node scripts/analytics/handoffs.mjs events.json");
    process.exit(2);
  }
  const data = JSON.parse(await readFile(file, "utf8"));
  console.log(JSON.stringify(handoffs(Array.isArray(data) ? data : data.results), null, 2));
}
