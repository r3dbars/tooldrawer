// One QA run id per synthetic test run, so an agent can say which run produced
// which events. A runner calls currentQaRun() once, sends qaRunHeaders() on its
// audit requests (or qaRunUrl() for a native connector URL), writes the id into
// its receipt, and later selects the run's events with qaRunQuery().
//
// The id is a random label (src/telemetry/qa-run.js). The collector accepts it
// only on audit-marked traffic. See docs/telemetry.md, "QA traffic".
import { pathToFileURL } from "node:url";
import { QA_RUN_RE, newQaRun, validQaRun, withHost } from "../../src/telemetry/qa-run.js";

export { QA_RUN_RE, newQaRun, validQaRun, withHost };

const check = run => {
  if (!validQaRun(run)) throw Error("Invalid QA run id");
  return run;
};

// The run id for this process: QA_RUN from the environment, else a new one that
// child processes inherit. A malformed QA_RUN is an error, never silently replaced.
export function currentQaRun(env = process.env) {
  if (env.QA_RUN !== undefined && env.QA_RUN !== "") return check(env.QA_RUN);
  return (env.QA_RUN = newQaRun());
}

// Headers for one audit request. Never send these on real traffic.
export function qaRunHeaders(run = currentQaRun()) {
  return { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": check(run) };
}

// A site page or native connector URL marked as an audit probe for this run.
export function qaRunUrl(url, run = currentQaRun()) {
  const u = new URL(url);
  u.searchParams.set("td_probe", "audit");
  u.searchParams.set("td_qa_run", check(run));
  return u.toString();
}

// HogQL: the condition that selects one run's events. Audit rows only.
export function qaRunWhere(run) {
  return "properties.qa_run = '" + check(run) + "' AND properties.release = 'local'";
}

// HogQL: every event one QA run produced, oldest first. `days` bounds the scan.
export function qaRunQuery(run, { days = 2, limit = 1000 } = {}) {
  if (!Number.isInteger(days) || days < 1 || days > 30) throw Error("days must be 1-30");
  if (!Number.isInteger(limit) || limit < 1 || limit > 10000) throw Error("limit must be 1-10000");
  return "SELECT uuid, event, timestamp, properties.tool AS tool, properties.surface AS surface, " +
    "properties.action AS action, properties.audit_release AS audit_release, properties.qa_run AS qa_run " +
    "FROM events WHERE timestamp > now() - INTERVAL " + days + " DAY AND " + qaRunWhere(run) +
    " ORDER BY timestamp LIMIT " + limit;
}

// node scripts/loop/qa-run.mjs            print a new id
// node scripts/loop/qa-run.mjs --query ID print the HogQL for one run
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, arg] = process.argv.slice(2);
  try {
    if (!cmd) console.log(newQaRun());
    else if (cmd === "--query" && arg) console.log(qaRunQuery(arg));
    else throw Error("Usage: qa-run.mjs [--query ID]");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
