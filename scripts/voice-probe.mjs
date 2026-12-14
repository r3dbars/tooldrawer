// Explicit production collector probe. No credentials or content. Audit rows only.
// The local manifest contains disposable random IDs, never a user or session ID.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { validEvent } from "../src/worker/observability.js";
import { reconcileSentry } from "./analytics/sentry-receipts.mjs";
import { connectorRows } from "./analytics/export.mjs";

const steps = [
  ["run_started","script"], ["run_finished","ready"], ["playback","blocked"],
  ["playback","started"], ["export","requested"], ["export","declined"],
];
const columns = ["uuid","event","action","release","audit_release"];
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const base = "https://tooldrawer.app";
function validate({ids, release}) {
  if (!Array.isArray(ids) || ids.length !== steps.length || new Set(ids).size !== steps.length ||
      !ids.every(id => typeof id === "string" && uuid.test(id)) ||
      typeof release !== "string" || !/^[a-f0-9]{40}$/.test(release)) throw Error("Invalid probe manifest");
}
export function probeQuery(manifest) {
  validate(manifest);
  return "SELECT uuid, event, properties.action AS action, properties.release AS release, properties.audit_release AS audit_release " +
    "FROM events WHERE timestamp > now() - INTERVAL 24 HOUR AND uuid IN (" +
    manifest.ids.map(id => "'" + id + "'").join(",") + ") LIMIT 20";
}

export async function sendProbe(release, send = fetch) {
  const manifest = {release, ids:steps.map(() => randomUUID())};
  validate(manifest);
  const headers = {"X-ToolDrawer-Probe":"audit"};
  const health = await send(base + "/health",{headers,redirect:"error",signal:AbortSignal.timeout(10000)});
  if (!health.ok || (await health.json()).release !== release) throw Error("Live release mismatch");
  const visit = randomUUID(), run = randomUUID();
  const events = steps.map(([event,action],i) => ({event, action, visit, run, id:manifest.ids[i],
    tool:"voice", surface:"panel", client:"openai", edition:"full"}));
  if (!events.every(validEvent)) throw Error("Probe schema changed");
  const response = await send(base + "/api/events",{method:"POST",redirect:"error",credentials:"omit",
    signal:AbortSignal.timeout(10000), headers:{...headers, "Content-Type":"application/json",
      Origin:"https://tooldrawer-app.web-sandbox.oaiusercontent.com"},body:JSON.stringify(events)});
  if (response.status !== 202 || response.headers.get("X-Accepted-Events") !== String(steps.length))
    throw Error("Incomplete collector acceptance");
  return manifest;
}

export function verifyProbe(manifest, posthog, sentry) {
  validate(manifest);
  const records = typeof posthog?.results === "string" ? connectorRows(posthog.results, columns) : posthog;
  if (!Array.isArray(records) || posthog.next || posthog.hasMore || !Array.isArray(sentry))
    throw Error("Incomplete vendor export");
  const events = records.map(r => ({uuid:r.uuid,event:r.event,properties:r}));
  const matches = steps.filter(([event,action],i) => records.filter(r => r.uuid === manifest.ids[i] &&
    r.event === "td_" + event && r.action === action && r.release === "local" &&
    r.audit_release === manifest.release).length === 1).length;
  const receipt = reconcileSentry(events, sentry, {environment:"audit"});
  return {release:manifest.release, expected:steps.length, matched_posthog:matches, sentry:receipt,
    ok:records.length === steps.length && matches === steps.length && receipt.failures === 1 && receipt.ok};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = "dist/voice-probe-" + randomUUID() + ".json";
  const [cmd, arg, ...extra] = process.argv.slice(2);
  try {
    if (!extra.length && cmd === "--send-audit") {
      mkdirSync("dist", {recursive:true});
      const manifest = await sendProbe(arg);
      writeFileSync(path, JSON.stringify(manifest), {flag:"wx",mode:0o600});
      console.log("Accepted six audit events. Keep the query local. Manifest saved at " + path);
      console.log(probeQuery(manifest));
    } else if (!extra.length && cmd === "--verify" && arg) {
      const {posthog,sentry} = JSON.parse(readFileSync(0,"utf8"));
      const r = verifyProbe(JSON.parse(readFileSync(arg,"utf8")), posthog, sentry);
      console.log(JSON.stringify(r,null,2));
      if (!r.ok) process.exitCode = 1;
    } else throw Error();
  } catch {
    console.error("Probe incomplete. Use --send-audit SHA or --verify MANIFEST with complete vendor receipts on stdin. Check release, acceptance and export format before retrying.");
    process.exitCode = 2;
  }
}
