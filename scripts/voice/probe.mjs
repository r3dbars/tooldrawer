// Explicit production collector probe. No credentials or content. Audit rows only.
// The local manifest contains disposable random IDs, never a user or session ID.
//
//   npm run qa:voice:probe -- --send-audit <40-character sha>   send six events, save the manifest, print its query
//   npm run qa:voice:probe -- --query <manifest> [attempt]      print the query again
//   npm run qa:voice:probe -- --verify <manifest>               check the vendor receipts on stdin
//
// docs/voice-verification.md has the whole sequence.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { guardArgs, isMain, refuse } from "../args.mjs";
import { validEvent } from "../../src/worker/event-schema.js";
import { reconcileSentry } from "../analytics/sentry-receipts.mjs";
import { connectorRows } from "../analytics/export.mjs";
import { newQaRun, validQaRun } from "../../src/telemetry/qa-run.js";

const steps = [
  ["run_started","script"], ["run_finished","ready"], ["playback","blocked"],
  ["playback","started"], ["export","requested"], ["export","declined"],
];
// Exports of a manifest without a QA run (older probes) have no qa_run column.
const columns = ["uuid","event","action","release","audit_release"];
const runColumns = [...columns, "qa_run"];
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const base = "https://tooldrawer.app";
// A manifest names its QA run (scripts/loop/qa-run.mjs). Older manifests have none.
function validate({ids, release, sent_at, qa_run}) {
  if (qa_run !== undefined && !validQaRun(qa_run)) throw Error("Invalid QA run");
  if (sent_at !== undefined && (!Number.isSafeInteger(sent_at) || sent_at < 1 || sent_at > 4102444800))
    throw Error("Invalid send time");
  if (!Array.isArray(ids) || ids.length !== steps.length || new Set(ids).size !== steps.length ||
      !ids.every(id => typeof id === "string" && uuid.test(id)) ||
      typeof release !== "string" || !/^[a-f0-9]{40}$/.test(release)) throw Error("Invalid probe manifest");
}
export function probeQuery(manifest, attempt = 0) {
  validate(manifest);
  if (!Number.isInteger(attempt) || attempt < 0 || attempt > 10) throw Error("Invalid query attempt");
  const time = manifest.sent_at;
  // Keep the exact same six IDs and window across delayed ingestion checks.
  // Change the query text on each re-read without changing which rows qualify.
  const window = time == null ? "timestamp > now() - INTERVAL 24 HOUR" :
    "toUnixTimestamp(timestamp) >= " + (time - 60) + " AND toUnixTimestamp(timestamp) < " + (time + 120);
  return "SELECT uuid, event, properties.action AS action, properties.release AS release, properties.audit_release AS audit_release, " +
    "properties.qa_run AS qa_run " +
    "FROM events WHERE " + window + " AND uuid IN (" +
    manifest.ids.map(id => "'" + id + "'").join(",") + ") LIMIT 20 -- read " + attempt;
}

export async function sendProbe(release, send = fetch, qa_run = process.env.QA_RUN || newQaRun()) {
  const manifest = {release, qa_run, ids:steps.map(() => randomUUID())};
  validate(manifest);
  const headers = {"X-ToolDrawer-Probe":"audit", "X-ToolDrawer-QA-Run":qa_run};
  const health = await send(base + "/health",{headers,redirect:"error",signal:AbortSignal.timeout(10000)});
  if (!health.ok || (await health.json()).release !== release) throw Error("Live release mismatch");
  const visit = randomUUID(), run = randomUUID();
  const events = steps.map(([event,action],i) => ({event, action, visit, run, id:manifest.ids[i],
    tool:"voice", surface:"panel", client:"openai", edition:"full"}));
  if (!events.every(validEvent)) throw Error("Probe schema changed");
  manifest.sent_at = Math.floor(Date.now()/1000);
  const response = await send(base + "/api/events",{method:"POST",redirect:"error",credentials:"omit",
    signal:AbortSignal.timeout(10000), headers:{...headers, "Content-Type":"application/json",
      Origin:"https://tooldrawer-app.web-sandbox.oaiusercontent.com"},body:JSON.stringify(events)});
  if (response.status !== 202 || response.headers.get("X-Accepted-Events") !== String(steps.length))
    throw Error("Incomplete collector acceptance");
  return manifest;
}

export function verifyProbe(manifest, posthog, sentry) {
  validate(manifest);
  const records = typeof posthog?.results === "string" ? connectorRows(posthog.results, manifest.qa_run === undefined ? columns : runColumns) : posthog;
  const partial = input => input?.next || input?.hasMore || input?.has_more || input?.offset > 0;
  if (partial(posthog) || partial(sentry)) throw Error("Incomplete vendor export");
  if (Array.isArray(sentry?.results)) {
    // The Sentry search_errors connector returns values.id. Inspect the whole
    // release window, never just a lookup for the one expected failure.
    if (sentry.results.length >= 25 || sentry.notes?.length) throw Error("Incomplete Sentry window");
    sentry = sentry.results.map(({values:v}) => {
      if (!v?.id || (manifest.sent_at && !Number.isFinite(Date.parse(v.timestamp))))
        throw Error("Invalid Sentry row");
      return { event_id:v.id, release:v.release, environment:v.environment, time:Date.parse(v.timestamp)/1000 };
    }).filter(row => !manifest.sent_at || (row.time >= manifest.sent_at - 60 && row.time < manifest.sent_at + 120));
  }
  if (!Array.isArray(records) || !Array.isArray(sentry))
    throw Error("Incomplete vendor export");
  const events = records.map(r => ({uuid:r.uuid,event:r.event,properties:r}));
  const matches = steps.filter(([event,action],i) => records.filter(r => r.uuid === manifest.ids[i] &&
    r.event === "td_" + event && r.action === action && r.release === "local" &&
    r.audit_release === manifest.release && (manifest.qa_run === undefined || r.qa_run === manifest.qa_run)).length === 1).length;
  const receipt = reconcileSentry(events, sentry, {environment:"audit"});
  return {release:manifest.release, qa_run:manifest.qa_run, expected:steps.length, matched_posthog:matches, sentry:receipt,
    ok:records.length === steps.length && matches === steps.length && receipt.failures === 1 && receipt.ok};
}

if (isMain(import.meta)) {
  guardArgs("qa:voice:probe", import.meta);
  const path = "dist/voice-probe-" + randomUUID() + ".json";
  const [cmd, arg, ...extra] = process.argv.slice(2);
  try {
    if (!extra.length && cmd === "--send-audit") {
      mkdirSync("dist", {recursive:true});
      const manifest = await sendProbe(arg);
      writeFileSync(path, JSON.stringify(manifest), {flag:"wx",mode:0o600});
      console.log("Accepted six audit events for QA run " + manifest.qa_run + ". Keep the query local. Manifest saved at " + path);
      console.log(probeQuery(manifest));
    } else if (cmd === "--query" && arg && extra.length <= 1) {
      console.log(probeQuery(JSON.parse(readFileSync(arg,"utf8")), Number(extra[0] ?? 0)));
    } else if (!extra.length && cmd === "--verify" && arg) {
      const {posthog,sentry} = JSON.parse(readFileSync(0,"utf8"));
      const r = verifyProbe(JSON.parse(readFileSync(arg,"utf8")), posthog, sentry);
      console.log(JSON.stringify(r,null,2));
      if (!r.ok) process.exitCode = 1;
    } else throw Error();
  } catch {
    refuse("Probe incomplete. Check the release, its acceptance and the export format before retrying.", import.meta);
  }
}
