// Save every dashboard definition in scripts/*dashboard*.mjs, analytics/voice-dashboard.mjs,
// app-health.mjs and analytics/voice-health.mjs to PostHog. Idempotent: dashboards and insights are matched by
// name, updated in place and never duplicated. Nothing is deleted.
//
//   node scripts/posthog-publish.mjs            list the plan offline, no network
//   node scripts/posthog-publish.mjs --check    run every query and compare, read only
//   node scripts/posthog-publish.mjs --apply    run every query, then create or update
//   node scripts/posthog-publish.mjs --apply --prune   also take parked charts off the managed dashboards
//
// A definition with `parked: "<reason>"` is kept in code but not published: its query cannot
// return production data today (see docs/telemetry-reference.md#dashboards). --check lists it and says
// whether a saved copy still sits on a managed dashboard. Only --apply --prune takes that copy off
// the dashboard; the insight itself is never deleted.
//
// --check and --apply read a personal API key from POSTHOG_PERSONAL_API_KEY (scopes:
// insight, dashboard and query read and write). Pass it inline from a keychain and
// never write it down. The key is only sent in the Authorization header and never printed.
import { pathToFileURL } from "node:url";
import * as usage from "./telemetry-dashboard.mjs";
import * as mcp from "./mcp-dashboard.mjs";
import * as outcomes from "./outcomes-dashboard.mjs";
import * as people from "./people-dashboard.mjs";
import { voiceDashboard } from "./analytics/voice-dashboard.mjs";
import { health as voiceHealth } from "./analytics/voice-health.mjs";
import { health, diagnostics, ttfv } from "./app-health.mjs";

export const PROJECT = "817129";
export const HOST = "https://us.posthog.com";
// app-health.mjs pins the live dashboard IDs. Resolve them to names so a fresh project still works.
const PINNED = { 2504998: usage.dashboard.name, 2505016: mcp.dashboard.name, 2505563: outcomes.dashboard.name };

// Every dashboard with the insights it shows, in tile order for the top dashboard.
export function plan() {
  const voice = voiceDashboard();
  const boards = [people.dashboard, usage.dashboard, mcp.dashboard, outcomes.dashboard, voice.dashboard];
  const items = new Map();
  const parked = new Map();
  const add = (def, board) => {
    if (def.parked) {
      if (typeof def.parked !== "string" || !def.parked.trim()) throw Error("A parked chart needs a reason: " + def.name);
      parked.set(def.name, { name: def.name, reason: def.parked, query: def.query, dashboards: [board] });
      return;
    }
    // PostHog refuses longer insight descriptions.
    if (def.description.length > 400) throw Error("Description over 400 characters: " + def.name);
    const known = items.get(def.name);
    if (known && JSON.stringify(known.query) !== JSON.stringify(def.query)) throw Error("Two definitions named " + def.name);
    const item = known || { name: def.name, description: def.description, query: def.query, dashboards: [] };
    if (!item.dashboards.includes(board)) item.dashboards.push(board);
    items.set(def.name, item);
  };
  for (const def of usage.insights) add(def, usage.dashboard.name);
  for (const def of mcp.insights) add(def, mcp.dashboard.name);
  for (const def of outcomes.insights) add(def, outcomes.dashboard.name);
  for (const def of [...voice.insights, ...voiceHealth]) add(def, voice.dashboard.name);
  for (const def of [...health, ...diagnostics, ...ttfv]) {
    const board = PINNED[def.dashboards?.[0]];
    if (!board || def.dashboards.length !== 1) throw Error("Unknown dashboard for " + def.name);
    add(def, board);
  }
  for (const def of people.insights) add(def, people.dashboard.name);
  for (const name of people.shared) {
    if (!items.has(name)) throw Error("The top dashboard shows a chart nobody defines: " + name);
    items.get(name).dashboards.push(people.dashboard.name);
  }
  for (const name of parked.keys()) if (items.has(name)) throw Error("A chart is both parked and published: " + name);
  return { boards, insights: [...items.values()], parked: [...parked.values()], order: { [people.dashboard.name]: people.order } };
}

export function client(key, { host = HOST, project = PROJECT, fetch = globalThis.fetch } = {}) {
  if (!key) throw Error("Set POSTHOG_PERSONAL_API_KEY for --check or --apply");
  const base = `${host}/api/projects/${project}/`;
  return async function api(method, path, body) {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(path.startsWith("http") ? path : base + path, {
        method,
        headers: { Authorization: "Bearer " + key, ...(body && { "Content-Type": "application/json" }) },
        body: body && JSON.stringify(body),
      });
      if (res.status === 429 && attempt < 4) {
        await new Promise(r => setTimeout(r, Number(res.headers?.get?.("retry-after")) * 1000 || 5000 * (attempt + 1)));
        continue;
      }
      const text = await res.text();
      let data;
      try { data = text ? JSON.parse(text) : {}; } catch { data = { detail: text.slice(0, 200) }; }
      if (!res.ok) {
        const err = Error(`${method} ${path.split("?")[0]} ${res.status}: ${data.detail || data.error || data.code || "failed"}`);
        err.status = res.status;
        throw err;
      }
      return data;
    }
  };
}

async function all(api, path) {
  const out = [];
  for (let next = path; next; ) {
    const page = await api("GET", next);
    out.push(...(page.results || []));
    next = page.next;
  }
  return out;
}

// Runs a definition's query over its own window. Returns the rows or series, how many rows or
// points carry a non-zero value, and `events`: for a trend, the events behind the chart (the same
// series counted with math total), for a table its row count. A chart is dead when events is 0.
// A p90 or sum over events that all read 0 has events but no non-zero point: it shows a flat zero.
export async function sample(api, query) {
  const source = query.source || query;
  const r = await api("POST", "query/", { query: source, refresh: "blocking" });
  const rows = r.results || [];
  if (source.kind === "HogQLQuery") {
    const withData = rows.filter(row => row.some(v => typeof v === "number" && v > 0)).length;
    return { rows: rows.length, withData, events: rows.length };
  }
  const nonZero = res => res.reduce((n, s) => n + (s.data || []).filter(v => v > 0).length, 0);
  const total = res => res.reduce((n, s) => n + (s.data || []).reduce((a, v) => a + (Number(v) || 0), 0), 0);
  const counted = source.series?.every(s => !s.math || s.math === "total");
  let events = counted ? total(rows) : undefined;
  if (!counted && Array.isArray(source.series)) {
    const series = source.series.map(({ math, math_property, math_hogql, ...s }) => ({ ...s, math: "total" }));
    const c = await api("POST", "query/", { query: { ...source, series }, refresh: "blocking" });
    events = total(c.results || []);
  }
  return { rows: rows.length, withData: nonZero(rows), events };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// PostHog stores trends inside an InsightVizNode and fills in defaults, so a saved
// query matches when it contains every value the definition sets.
export const saveable = query => query.kind === "DataVisualizationNode" || query.kind === "InsightVizNode"
  ? query : { kind: "InsightVizNode", source: query };
export function contains(saved, wanted) {
  if (Array.isArray(wanted))
    return Array.isArray(saved) && saved.length === wanted.length && wanted.every((w, i) => contains(saved[i], w));
  if (wanted && typeof wanted === "object")
    return !!saved && typeof saved === "object" && Object.keys(wanted).every(k => contains(saved[k], wanted[k]));
  return saved === wanted;
}

// Why a saved chart differs from its definition, in the order the publisher compares them.
function differences(current, query, description, dashboards) {
  const why = [];
  if (!contains(current.query, query)) why.push("query");
  if (current.description !== description) why.push("description");
  if (!same([...current.dashboards].sort((a, b) => a - b), dashboards)) why.push("dashboards");
  return why;
}

export async function publish({ key, apply = false, prune = false, validate = true, log = console.log, ...options }) {
  const api = client(key, options);
  const { boards, insights, parked, order } = plan();
  const report = { dashboards: {}, insights: [], parked: [] };

  const existingBoards = (await all(api, "dashboards/?limit=200")).filter(d => !d.deleted);
  const boardIds = {};
  for (const board of boards) {
    const found = existingBoards.filter(d => d.name === board.name).sort((a, b) => a.id - b.id)[0];
    let id = found?.id;
    if (!found && apply) id = (await api("POST", "dashboards/", board)).id;
    else if (found && apply && found.description !== board.description)
      await api("PATCH", `dashboards/${id}/`, { description: board.description });
    boardIds[board.name] = id;
    report.dashboards[board.name] = { id, action: found ? "kept" : apply ? "created" : "would create" };
  }

  const saved = (await all(api, "insights/?limit=200&saved=true")).filter(i => !i.deleted);
  for (const item of insights) {
    const matches = saved.filter(i => i.name === item.name).sort((a, b) => a.id - b.id);
    const current = matches[0];
    const entry = { name: item.name, dashboards: item.dashboards, id: current?.id };
    if (matches.length > 1) entry.duplicates = matches.slice(1).map(i => i.id);
    if (validate) {
      try { Object.assign(entry, await sample(api, item.query)); }
      catch (err) { entry.error = err.message; }
    }
    const targets = item.dashboards.map(name => boardIds[name]).filter(Boolean);
    const dashboards = [...new Set([...(current?.dashboards || []), ...targets])].sort((a, b) => a - b);
    const query = saveable(item.query);
    const body = { name: item.name, description: item.description, query, dashboards };
    const why = current ? differences(current, query, item.description, dashboards) : [];
    if (entry.error) entry.action = "skipped: query failed";
    else if (!current) entry.action = apply ? "created" : "would create";
    else if (!why.length) entry.action = "unchanged";
    else { entry.action = apply ? "updated" : "would update"; entry.why = why; }
    if (apply && entry.action === "created") entry.id = (await api("POST", "insights/", { ...body, saved: true })).id;
    else if (apply && entry.action === "updated") await api("PATCH", `insights/${current.id}/`, body);
    report.insights.push(entry);
  }

  // Parked charts: say why, and take a saved copy off the managed dashboards only with --prune.
  const managed = new Set(Object.values(boardIds).filter(Boolean));
  for (const item of parked) {
    const matches = saved.filter(i => i.name === item.name);
    const on = [...new Set(matches.flatMap(i => (i.dashboards || []).filter(d => managed.has(d))))].sort((a, b) => a - b);
    const entry = { name: item.name, reason: item.reason, ids: matches.map(i => i.id), on };
    if (validate) {
      try { Object.assign(entry, await sample(api, item.query)); }
      catch (err) { entry.error = err.message; }
    }
    if (!on.length) entry.action = "parked";
    else if (!(apply && prune)) entry.action = "would detach";
    else {
      for (const i of matches) {
        const keep = (i.dashboards || []).filter(d => !managed.has(d));
        if (keep.length !== (i.dashboards || []).length) await api("PATCH", `insights/${i.id}/`, { dashboards: keep });
      }
      entry.action = "detached";
    }
    report.parked.push(entry);
  }

  // Lay out ordered dashboards in two columns, in definition order.
  for (const [name, names] of Object.entries(order)) {
    const id = boardIds[name];
    if (!apply || !id) continue;
    const board = await api("GET", `dashboards/${id}/`);
    const tiles = (board.tiles || []).filter(t => t.insight && !t.deleted);
    const rank = t => { const i = names.indexOf(t.insight.name); return i < 0 ? names.length : i; };
    tiles.sort((a, b) => rank(a) - rank(b) || a.id - b.id);
    const layouts = tiles.map((t, i) => ({ id: t.id, layouts: {
      sm: { x: (i % 2) * 6, y: Math.floor(i / 2) * 5, w: 6, h: 5 },
      xs: { x: 0, y: i * 5, w: 1, h: 5 },
    } }));
    try { await api("PATCH", `dashboards/${id}/`, { tiles: layouts }); report.dashboards[name].layout = "ordered"; }
    catch (err) { report.dashboards[name].layout = "unchanged: " + err.message; }
  }

  for (const [name, d] of Object.entries(report.dashboards))
    log(`${d.action.padEnd(12)} dashboard ${d.id ?? "-"}  ${name}${d.layout ? "  (" + d.layout + ")" : ""}`);
  const state = i => i.error ? "error" : i.events === 0 || (i.events === undefined && !i.withData) ? "empty" : i.withData ? "data" : "zero";
  const data = i => i.error ? "error " + i.error : !validate ? "" : {
    empty: "empty", data: `${i.withData} with data`, zero: `${i.events} events, all 0`,
  }[state(i)] + (i.events !== undefined && state(i) === "data" ? ` (${i.events} ev)` : "");
  for (const i of report.insights)
    log(`${i.action.padEnd(12)} ${String(i.id ?? "-").padEnd(9)} ${data(i).padEnd(22)} ${i.name}${i.why ? "  [" + i.why.join(", ") + "]" : ""}${i.duplicates ? "  duplicates " + i.duplicates : ""}`);
  for (const p of report.parked)
    log(`${p.action.padEnd(12)} ${String(p.ids.join(",") || "-").padEnd(9)} ${data(p).padEnd(22)} ${p.name}${p.on.length ? "  on " + p.on.join(",") : ""}  (${p.reason})`);
  if (validate) {
    const count = s => report.insights.filter(i => state(i) === s).length;
    report.summary = { tiles: report.insights.length, data: count("data"), zero: count("zero"), empty: count("empty"), error: count("error"),
      parked: report.parked.length, on_dashboards: report.parked.filter(p => p.on.length && p.action !== "detached").length };
    const s = report.summary;
    log(`${s.tiles} published charts: ${s.data} with data, ${s.zero} all zero, ${s.empty} empty, ${s.error} failed. ` +
      `${s.parked} parked, ${s.on_dashboards} still on a dashboard${s.on_dashboards && !prune ? " (--apply --prune takes them off)" : ""}.`);
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const mode = args.find(a => a === "--check" || a === "--apply");
  if (args.some(a => !["--check", "--apply", "--no-validate", "--prune"].includes(a)) || (args.includes("--prune") && mode !== "--apply")) {
    console.error("Usage: node scripts/posthog-publish.mjs [--check | --apply [--prune]] [--no-validate]");
    process.exit(1);
  }
  if (!mode) {
    const { boards, insights, parked } = plan();
    for (const b of boards) {
      console.log(b.name);
      for (const i of insights.filter(i => i.dashboards.includes(b.name))) console.log("  " + i.name);
    }
    for (const p of parked) console.log(`parked  ${p.name}  (${p.reason})`);
    console.log(`${insights.length} insights on ${boards.length} dashboards, ${parked.length} parked. Add --check or --apply with POSTHOG_PERSONAL_API_KEY.`);
  } else {
    publish({
      key: process.env.POSTHOG_PERSONAL_API_KEY,
      apply: mode === "--apply",
      prune: args.includes("--prune"),
      validate: !args.includes("--no-validate"),
      project: process.env.POSTHOG_PROJECT_ID || PROJECT,
      host: process.env.POSTHOG_HOST || HOST,
    }).then(r => {
      if (r.insights.some(i => i.error)) process.exitCode = 1;
    }, err => {
      console.error(err.message);
      process.exitCode = 1;
    });
  }
}
