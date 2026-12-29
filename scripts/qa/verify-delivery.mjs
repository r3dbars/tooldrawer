// Compare the receipt of a live browser run (E2E_AUDIT_LOG, docs/browser-qa.md) with PostHog: every
// event must have arrived once, as audit traffic of that run, and none may count as use. Events are
// looked up by ID alone, so one that leaked into the usage counts is found too.
//
//   --release <sha>  every event must also come from this deployed commit
//   --cells          for a receipt of tests/qa/e2e-delivery.spec.mjs: say whether a run, a failure, a
//                    retry and a save arrived for each surface and tool, and fail when one did not
//   --all            with --cells, also fail when a live tool or surface is not in the receipt
import { readFileSync } from "node:fs";
import { isMain } from "../args.mjs";
import { eventSchema, isUuidV4 } from "../../src/worker/event-schema.js";
import { reportableTool } from "../../src/telemetry/run-schema.js";
import { imageGenerator } from "../../src/tools/image-generator-meta.js";
import { validQaRun } from "../../src/telemetry/qa-run.js";
import { FAILURE, liveTools, SUCCESS, validSequence } from "./telemetry-coverage.mjs";
import { ADOPTION_SQL, AUDIT_SQL } from "../posthog-scope.mjs";
import { posthogKey, hogql } from "../telemetry-pull.mjs";
import { client } from "../posthog-publish.mjs";

export const CELLS = ["run", "failure", "retry", "export"];
const SAVED = ["browser_started", "host_confirmed"];

// What arrived, by "surface tool". A retry is `linked` when the new run names the failed one
// (detailed reports only), or `after_failure` when a later run in the same view follows it.
export function deliveryCells(arrived) {
  const out = {};
  const failed = arrived.filter(e => e.event === "td_run_finished" && FAILURE.includes(e.action));
  for (const e of arrived) {
    if (!["td_run_started", "td_run_finished", "td_export"].includes(e.event)) continue;
    const cell = out[e.surface + " " + e.tool] ??= { run: false, failure: false, retry: false, export: false };
    if (!validSequence(e.seq)) continue;
    if (e.event === "td_run_finished" && SUCCESS.includes(e.action)) cell.run = true;
    if (e.event === "td_run_finished" && FAILURE.includes(e.action)) cell.failure = true;
    if (e.event === "td_export" && SAVED.includes(e.action)) cell.export = true;
    if (e.event !== "td_run_started" || !isUuidV4(e.view) || !isUuidV4(e.run)) continue;
    // A matching ID alone cannot establish order. Use the browser sequence
    // within one view, independent of batch or PostHog arrival order.
    const before = failed.filter(f => f.tool === e.tool && f.surface === e.surface &&
      f.view === e.view && isUuidV4(f.run) && f.run !== e.run && validSequence(f.seq) && f.seq < e.seq);
    if (e.retry_of && before.some(f => f.run === e.retry_of)) cell.retry = "linked";
    // Only a missing link permits inference from order. A contradictory link is evidence against it.
    else if (e.retry_of == null && before.length) cell.retry ||= "after_failure";
  }
  return out;
}

// The cells that should have arrived and did not, as "surface tool: cell". The website sends
// detailed reports, so its retry must name the failed run. A Text to Speech card never makes
// speech in this check, so it has no finished run and no save.
export function missingCells(rows, cells, { all = false } = {}) {
  const names = new Set(rows.filter(r => r.event === "td_run_started" || r.event === "td_run_finished").map(r => r.surface + " " + r.tool));
  if (all) for (const { id } of liveTools()) names.add("web " + id).add("panel " + id);
  if (!names.size) return ["no tool runs in receipt"];
  return [...names].flatMap(name => CELLS
    .filter(cell => !(name === "panel voice" && ["run", "export"].includes(cell)))
    .filter(cell => cell === "retry" && name.startsWith("web ") ? cells[name]?.retry !== "linked" : !cells[name]?.[cell])
    .map(cell => name + ": " + cell));
}

// `release` also requires that deployed commit. `arrived` receives the matched events.
export async function verifyDelivery(rows, run, query, { release, arrived } = {}) {
  if (release !== undefined && !/^[a-f0-9]{40}$/.test(release)) throw Error("Expected a full release commit");
  if (!validQaRun(run) || !rows.length) throw Error("Expected a QA run and a nonempty E2E_AUDIT_LOG");
  const expected = new Map();
  for (const row of rows) {
    if (row?.status !== "passed" || !isUuidV4(row.id) || expected.has(row.id))
      throw Error("Expected passed tests with distinct event IDs");
    const event = typeof row.event === "string" && row.event.startsWith("td_") && row.event.slice(3);
    if (!event || !Object.hasOwn(eventSchema.actions, event) || !eventSchema.actions[event].includes(row.action) ||
        !["web", "panel"].includes(row.surface) ||
        // The collector accepts the website-only beta too, whatever this build includes.
        (!reportableTool(row.tool, row.surface === "panel") && (row.surface !== "web" || row.tool !== imageGenerator.id)))
      throw Error("Expected known browser event, action, surface and tool");
    expected.set(row.id, row);
  }
  const ids = [...expected.keys()];
  const counts = { expected: ids.length, matched: 0, missing: 0, mismatched: 0, adoption: 0 };
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    const sql = `SELECT toString(uuid), event, properties.surface, properties.tool, properties.action,
      if((${AUDIT_SQL}) AND properties.qa_run = '${run}'${release ? ` AND properties.audit_release = '${release}'` : ""}, 1, 0), if(${ADOPTION_SQL}, 1, 0),
      properties.run, properties.retry_of, properties.view_id, properties.seq
      FROM events WHERE timestamp > now() - INTERVAL 2 DAY
      AND uuid IN (${batch.map(id => "toUUID('" + id + "')").join(",")}) LIMIT 101`;
    const result = await query(sql);
    if (result.hasMore || result.results.length > batch.length) throw Error("Unexpected duplicate or truncated results");
    for (const [id, event, surface, tool, action, audit, adopted, runId, retryOf, view, seq] of result.results) {
      const row = expected.get(id);
      if (!row || !batch.includes(id)) throw Error("Unexpected event ID");
      expected.delete(id);
      if (adopted === 1) counts.adoption++;
      if (audit === 1 && adopted === 0 && row.event === event && row.surface === surface &&
          row.tool === tool && row.action === action) {
        counts.matched++;
        // PostHog may return a decimal string. Never coerce other values into ordering evidence.
        const n = typeof seq === "string" && /^[1-9]\d{0,9}$/.test(seq) ? Number(seq) : seq;
        arrived?.push({ event, surface, tool, action, run: runId, retry_of: retryOf, view, seq: validSequence(n) ? n : NaN });
      }
      else counts.mismatched++;
    }
  }
  counts.missing = expected.size;
  return counts;
}

if (isMain(import.meta)) {
  const [path, run, ...rest] = process.argv.slice(2);
  const cells = rest.includes("--cells"), at = rest.indexOf("--release"), release = at < 0 ? undefined : rest[at + 1] ?? "";
  const all = rest.includes("--all"), known = (cells ? 1 : 0) + (all ? 1 : 0) + (at < 0 ? 0 : 2);
  if (!validQaRun(run) || rest.length !== known || (all && !cells)) {
    console.error("Usage: node scripts/qa/verify-delivery.mjs <E2E_AUDIT_LOG file> <QA run id> [--release <full commit>] [--cells [--all]]\nExits 1 when an event is missing, wrong or counted as use, 2 when it could not check.");
    process.exit(2);
  }
  try {
    const rows = readFileSync(path, "utf8").trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    const api = client(posthogKey({ env: process.env }));
    const arrived = [];
    const counts = await verifyDelivery(rows, run, sql => hogql(api, sql), { release, arrived });
    console.log(counts);
    if (cells) {
      const found = deliveryCells(arrived), missing = missingCells(rows, found, { all });
      for (const [name, cell] of Object.entries(found))
        console.log(name + ": " + CELLS.map(c => c + " " + (cell[c] === true ? "yes" : cell[c] || "no")).join(", "));
      for (const cell of missing) console.log("missing " + cell);
      if (missing.length) process.exitCode = 1;
    }
    if (counts.expected !== counts.matched) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
