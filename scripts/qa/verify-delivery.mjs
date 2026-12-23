// Compare the receipt of a live browser run (E2E_AUDIT_LOG, docs/browser-qa.md) with PostHog: every
// event must have arrived once, as audit traffic of that run, and none may count as use. Events are
// looked up by ID alone, so one that leaked into the usage counts is found too.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { validQaRun } from "../../src/telemetry/qa-run.js";
import { ADOPTION_SQL, AUDIT_SQL } from "../posthog-scope.mjs";
import { posthogKey, hogql } from "../telemetry-pull.mjs";
import { client } from "../posthog-publish.mjs";

export async function verifyDelivery(rows, run, query) {
  if (!validQaRun(run) || !rows.length) throw Error("Expected a QA run and a nonempty E2E_AUDIT_LOG");
  const expected = new Map();
  for (const row of rows) {
    if (row.status !== "passed" || typeof row.id !== "string" ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(row.id) || expected.has(row.id))
      throw Error("Expected passed tests with distinct event IDs");
    expected.set(row.id, row);
  }
  const ids = [...expected.keys()];
  const counts = { expected: ids.length, matched: 0, missing: 0, mismatched: 0, adoption: 0 };
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    const sql = `SELECT toString(uuid), event, properties.surface, properties.tool, properties.action,
      if((${AUDIT_SQL}) AND properties.qa_run = '${run}', 1, 0), if(${ADOPTION_SQL}, 1, 0)
      FROM events WHERE timestamp > now() - INTERVAL 2 DAY
      AND uuid IN (${batch.map(id => "toUUID('" + id + "')").join(",")}) LIMIT 101`;
    const result = await query(sql);
    if (result.hasMore || result.results.length > batch.length) throw Error("Unexpected duplicate or truncated results");
    for (const [id, event, surface, tool, action, audit, adopted] of result.results) {
      const row = expected.get(id);
      if (!row || !batch.includes(id)) throw Error("Unexpected event ID");
      expected.delete(id);
      if (adopted === 1) counts.adoption++;
      if (audit === 1 && adopted === 0 && row.event === event && row.surface === surface &&
          row.tool === tool && row.action === action) counts.matched++;
      else counts.mismatched++;
    }
  }
  counts.missing = expected.size;
  return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [path, run, ...rest] = process.argv.slice(2);
  if (!validQaRun(run) || rest.length) {
    console.error("Usage: node scripts/qa/verify-delivery.mjs <E2E_AUDIT_LOG file> <QA run id>\nExits 1 when an event is missing, wrong or counted as use, 2 when it could not check.");
    process.exit(2);
  }
  try {
    const rows = readFileSync(path, "utf8").trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    const api = client(posthogKey({ env: process.env }));
    const counts = await verifyDelivery(rows, run, sql => hogql(api, sql));
    console.log(counts);
    if (counts.expected !== counts.matched) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
