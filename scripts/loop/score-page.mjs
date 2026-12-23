#!/usr/bin/env node
// A private one-page view of score history (docs/agent-loop.md, "Score history and baselines").
//
//   npm run score:page [-- --ref origin/dev] [--out dist/score-page/index.html] [--window 40] [--json]
//
// Reads the durable store and dist/scores along the first-parent line of --ref (default
// origin/dev), marks live-* release tags, and writes one self-contained HTML file: inline CSS, no
// scripts, no external requests. It never fetches: run `git fetch origin --tags` first.
//
// The page shows only labels, numbers, commit ids and times from the records, plus a GitHub link
// to each tool's fixture generator. Lines that fail validateScore() are skipped and counted, never
// shown. buildModel() and renderPage() are pure so tests can feed them fixture records.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { scoreKey, validateScore } from "./contracts.mjs";
import { gitRunner, RELEASE_TAGS, storeDir } from "./history.mjs";
import { scoresDir } from "./gate-scores.mjs";
import { BUDGETS, meets } from "./budgets.mjs";
import { compareGroup, headFailures, median, robustSigma } from "./score-cli.mjs";
import { requiredChecks, gated } from "./release-scores.mjs";
import { PENDING, TOOL_METRICS } from "../bench/tool-metrics.mjs";

export const REPO_BLOB = "https://github.com/r3dbars/tooldrawer-dev/blob/";
export const DEFAULT_OUT = "dist/score-page/index.html";
const SHA = /^[0-9a-f]{7,40}$/;
const PATH = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/;

// ---------- grouping ----------

// Group one commit's records by scoreKey(). Repeats give a median and a robust spread. A record
// whose unit or direction disagrees with the first one for its key is dropped, not fatal.
export function groupCommit(records) {
  const groups = new Map();
  for (const r of records) {
    const key = scoreKey(r);
    const g = groups.get(key);
    if (!g) groups.set(key, { key, records: [r] });
    else if (g.records[0].unit === r.unit && g.records[0].better === r.better) g.records.push(r);
  }
  for (const g of groups.values()) {
    const last = g.records.reduce((a, b) => (Date.parse(b.at) >= Date.parse(a.at) ? b : a));
    const values = g.records.map(r => r.value).filter(v => v !== null);
    Object.assign(g, { check: last.check, tool: last.tool, metric: last.metric, unit: last.unit, better: last.better,
      host: last.env.host ?? last.env.os, n: g.records.length, values, median: median(values), sigma: robustSigma(values),
      threshold: last.threshold ?? null, verdict: last.verdict, at: last.at });
  }
  return groups;
}

const groupFails = g => headFailures(g, null).length > 0;
// Timings and sizes: shown apart from quality so a slower run never hides a worse result.
export const isCost = r => ["ms", "bytes", "mib"].includes(r.unit) || /(^|\.)(first_ms|repeat_ms|cold_bytes|duration_ms|rss_delta_mib)$/.test(r.metric);

// ---------- model ----------

// commits: first-parent commits of the ref, newest first: { sha, date, records, carried? }.
// releases: { tag, sha, pos } where pos is the first-parent index of the first commit that holds it.
export function buildModel({ ref = "origin/dev", commits, releases = [], metrics = TOOL_METRICS, pending = PENDING,
  budgets = BUDGETS, window = 40, generatedAt = new Date().toISOString(), invalid = 0, dirtySkipped = 0 }) {
  const head = commits[0] ?? null;
  const fp = new Map(commits.map((c, i) => [c.sha, i]));
  const scored = commits.map((c, i) => ({ ...c, pos: i })).filter(c => c.records.length);
  const groupsAt = new Map(scored.map(c => [c.sha, groupCommit(c.records)]));
  // The shared time axis: the newest `window` scored commits, oldest first.
  const axis = scored.slice(0, window).reverse().map((c, x) => ({ sha: c.sha, date: c.date, pos: c.pos, x, carried: !!c.carried }));
  const xOfPos = pos => {
    if (!axis.length) return null;
    const exact = axis.find(a => a.pos === pos);
    if (exact) return exact.x;
    if (pos < axis[axis.length - 1].pos) return axis.length - 0.5; // released after the newest scored commit
    if (pos > axis[0].pos) return null; // older than the window
    const older = axis.find(a => a.pos > pos && (axis[a.x + 1]?.pos ?? -1) < pos);
    return older ? older.x + 0.5 : null;
  };
  const marks = releases.map(r => ({ ...r, x: xOfPos(r.pos) })).filter(r => r.x != null);
  const latestRelease = [...releases].sort((a, b) => a.pos - b.pos)[0] ?? null;

  // Every scored value of one key across the axis, oldest first.
  const seriesOf = match => {
    const hosts = new Map();
    for (const c of scored) for (const g of groupsAt.get(c.sha).values()) if (match(g)) hosts.set(g.host, (hosts.get(g.host) ?? 0) + 1);
    const host = [...hosts].sort((a, b) => b[1] - a[1])[0]?.[0];
    const all = [];
    for (const c of scored) {
      const g = [...groupsAt.get(c.sha).values()].find(x => match(x) && x.host === host);
      if (g) all.push({ sha: c.sha, date: c.date, pos: c.pos, median: g.median, sigma: g.sigma, n: g.n, verdict: g.verdict, group: g });
    }
    return { host: host ?? null, hosts: hosts.size, all }; // all is newest first
  };

  const tools = [];
  for (const [tool, entry] of Object.entries(metrics)) {
    const row = { tool, same: entry.same ?? null, info: entry.info ?? null, reference: entry.reference ?? null, metrics: [], status: "pass", link: null };
    for (const [task, gates] of Object.entries(entry.thresholds ?? {})) {
      for (const [metric, threshold] of Object.entries(gates)) {
        const s = seriesOf(g => g.check === "bench." + task && g.metric === metric && (g.tool == null || g.tool === tool));
        const latest = s.all[0] ?? null;
        const pass = v => v != null && meets(v, threshold);
        const status = !latest || latest.median == null ? "missing" : pass(latest.median) ? "pass" : "fail";
        let since = null;
        if (status === "fail") {
          let i = 0;
          while (i + 1 < s.all.length && s.all[i + 1].median != null && !pass(s.all[i + 1].median)) i++;
          since = { sha: s.all[i].sha, date: s.all[i].date, passedBefore: s.all[i + 1]?.median != null ? s.all[i + 1].sha : null };
        }
        const prev = s.all.slice(1).find(p => p.median != null);
        const points = s.all.map(p => ({ ...p, x: axis.find(a => a.sha === p.sha)?.x ?? null, fail: p.median != null && !pass(p.median) }))
          .filter(p => p.x != null).reverse();
        row.metrics.push({ task, metric, check: "bench." + task, threshold, host: s.host, status, since, points,
          latest: latest && { sha: latest.sha, date: latest.date, median: latest.median, sigma: latest.sigma, n: latest.n, age: latest.pos,
            unit: latest.group.unit, better: latest.group.better },
          change: latest?.median != null && prev ? { delta: latest.median - prev.median, sha: prev.sha } : null });
      }
    }
    row.status = row.same ? "same" : !row.metrics.length ? "info"
      : row.metrics.some(m => m.status === "fail") ? "fail" : row.metrics.some(m => m.status === "missing") ? "missing" : "pass";
    const measured = row.metrics.map(m => m.latest).filter(Boolean).sort((a, b) => a.age - b.age)[0];
    const sha = measured?.sha ?? head?.sha;
    if (row.reference && PATH.test(row.reference) && !row.reference.includes("..") && sha && SHA.test(sha))
      row.link = REPO_BLOB + sha + "/" + row.reference;
    tools.push(row);
  }
  const ORDER = ["fail", "missing", "pass", "info", "same"];
  tools.sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));

  // Regressions: the release gate's keys, newest dev value against the newest value at or before
  // the last release. The release commit's own records are used when it has them.
  const regressions = { release: latestRelease, baselineStored: false, compared: 0, rows: [], improved: 0, note: null };
  if (!latestRelease) regressions.note = "No live-* release on this line yet.";
  else if (latestRelease.pos === 0) regressions.note = "Dev is the last release: nothing to compare.";
  else {
    const required = requiredChecks(metrics);
    const atRelease = scored.find(c => c.pos === latestRelease.pos);
    regressions.baselineStored = !!atRelease;
    const newest = new Map(), base = new Map();
    for (const c of scored) {
      const gs = groupCommit(gated(c.records, required, { baseline: c.pos >= latestRelease.pos }));
      for (const [k, g] of gs) {
        if (!newest.has(k)) newest.set(k, { c, g });
        if (c.pos >= latestRelease.pos && !base.has(k)) base.set(k, { c, g });
      }
    }
    for (const [k, h] of newest) {
      const b = base.get(k);
      if (!b || b.c.sha === h.c.sha) continue;
      let row;
      try { row = compareGroup(b.g, h.g, budgets); } catch { continue; }
      regressions.compared++;
      if (row.status === "improved") regressions.improved++;
      if (row.status === "regressed") regressions.rows.push({ ...row, baseSha: b.c.sha, headSha: h.c.sha, headDate: h.c.date });
    }
    if (!base.size) regressions.note = `No stored scores at or before ${latestRelease.tag}. Seed it: npm run score:seed -- --baseline --port <port>.`;
    else if (!atRelease) regressions.note = `${latestRelease.tag} has no stored scores of its own, so each key is compared with its newest value stored before that release.`;
    regressions.rows.sort((a, b) => a.key.localeCompare(b.key));
  }

  // Gate health: the latest run of each gate on this line and a run strip on the shared axis.
  const checks = new Set(scored.flatMap(c => c.records.map(r => r.check)));
  const families = [...checks].filter(c => /^qa\.e2e-/.test(c)).sort();
  if (!families.length) families.push("qa.e2e-*"); // no family on this line yet: one row says so
  const GATES = [
    { id: "check", label: "npm run check", match: c => c === "check" },
    { id: "check-fast", label: "check:fast", match: c => c === "check-fast" },
    { id: "discovery", label: "Discovery", match: c => c === "discovery" },
    ...families.map(f => ({ id: f, label: f === "qa.e2e-*" ? "E2E families" : "E2E " + f.slice(7), match: c => c === f })),
    { id: "qa-other", label: "Other browser flows", match: c => c.startsWith("qa.") && !/^qa\.e2e-/.test(c) },
    { id: "voice-gate", label: "Voice gate", match: c => c === "voice-gate" },
    { id: "voice-qa", label: "Voice QA", match: c => c === "voice-qa" },
    { id: "local-package", label: "Local package", match: c => c === "local-package" },
    { id: "mcp-perf", label: "MCP perf", match: c => c === "mcp-perf" },
    { id: "fleet", label: "Fleet", match: c => c.startsWith("fleet.") },
    { id: "parity", label: "Parity", match: c => c === "parity" || c.startsWith("parity.") },
    { id: "release", label: "Release gate", match: c => c === "release" },
  ];
  const known = c => c.startsWith("bench.") || GATES.some(g => g.match(c));
  for (const c of [...checks].filter(c => !known(c)).sort()) GATES.push({ id: c, label: c, match: x => x === c });
  const gates = GATES.map(g => {
    const runs = [];
    for (const c of scored) {
      const list = [...groupsAt.get(c.sha).values()].filter(x => g.match(x.check));
      if (!list.length) continue;
      const failing = list.filter(groupFails);
      runs.push({ sha: c.sha, date: c.date, pos: c.pos, total: list.length, failing: failing.length,
        skipped: list.filter(x => x.median == null && !groupFails(x)).length,
        failingKeys: failing.map(x => x.metric + (x.check.includes(".") && g.id === "qa-other" ? " (" + x.check.slice(3) + ")" : "")).slice(0, 6) });
    }
    const latest = runs[0] ?? null;
    return { id: g.id, label: g.label, status: !latest ? "missing" : latest.failing ? "fail" : "pass", latest,
      dots: runs.map(r => ({ x: axis.find(a => a.sha === r.sha)?.x ?? null, fail: r.failing > 0, sha: r.sha, total: r.total, failing: r.failing }))
        .filter(d => d.x != null) };
  });

  const metricRows = tools.flatMap(t => t.metrics);
  const newestAt = scored.flatMap(c => c.records.map(r => r.at)).sort().pop() ?? null;
  return {
    ref, generatedAt, head: head && { sha: head.sha, date: head.date }, axis, releases: marks, latestRelease, tools,
    pending: [...pending], regressions, gates, invalid, dirtySkipped,
    summary: {
      redMetrics: metricRows.filter(m => m.status === "fail").length,
      redTools: tools.filter(t => t.status === "fail").length,
      redGates: gates.filter(g => g.status === "fail").length,
      missing: metricRows.filter(m => m.status === "missing").length,
      gatedMetrics: metricRows.length,
      regressions: regressions.note && !regressions.compared ? null : regressions.rows.length,
      newestAt, scoredCommits: scored.length,
    },
  };
}

// ---------- rendering ----------

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ESC[c]);
const short = sha => esc(String(sha ?? "").slice(0, 7));
const when = iso => { const d = iso ? String(iso) : ""; return esc(d.replace("T", " ").slice(0, 16)); };
export function fmt(v, unit) {
  if (v == null || !Number.isFinite(v)) return "–";
  const n = Number.isInteger(v) ? String(v) : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : String(+v.toPrecision(3));
  const u = { ms: " ms", db: " dB", bytes: " B", x: "×" }[unit] ?? "";
  return n + u;
}
const op = o => ({ ">=": "≥", "<=": "≤", "==": "=" }[o] ?? esc(o));
const STATUS = {
  pass: ["✓", "Pass"], fail: ["✕", "Fail"], missing: ["?", "Not measured"], info: ["i", "No gate"], same: ["=", "Shared"],
};
const badge = s => `<span class="st st-${esc(s)}"><span class="ic" aria-hidden="true">${STATUS[s][0]}</span>${STATUS[s][1]}</span>`;

const W = 132, H = 30, PAD = 4;
const xPix = (x, n) => n <= 1 ? W / 2 : PAD + (x / (n - 1)) * (W - 2 * PAD);

function spark(m, model) {
  const n = model.axis.length;
  const pts = m.points.filter(p => p.median != null);
  const vals = [...pts.flatMap(p => [p.median - (p.sigma ?? 0), p.median + (p.sigma ?? 0)]), m.threshold.value];
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.12; lo -= pad; hi += pad;
  const y = v => (H - PAD - ((v - lo) / (hi - lo)) * (H - 2 * PAD)).toFixed(1);
  const ticks = model.releases.map(r => `<line class="rel" x1="${xPix(r.x, n).toFixed(1)}" x2="${xPix(r.x, n).toFixed(1)}" y1="0" y2="${H}"><title>${esc(r.tag)}</title></line>`).join("");
  const thr = `<line class="thr" x1="0" x2="${W}" y1="${y(m.threshold.value)}" y2="${y(m.threshold.value)}"/>`;
  const line = pts.length > 1 ? `<polyline class="ln" points="${pts.map(p => xPix(p.x, n).toFixed(1) + "," + y(p.median)).join(" ")}"/>` : "";
  const dots = pts.map((p, i) => {
    const cx = xPix(p.x, n).toFixed(1), last = i === pts.length - 1;
    const whisk = p.sigma ? `<line class="wh" x1="${cx}" x2="${cx}" y1="${y(p.median - p.sigma)}" y2="${y(p.median + p.sigma)}"/>` : "";
    return `${whisk}<circle class="pt${p.fail ? " bad" : ""}" cx="${cx}" cy="${y(p.median)}" r="${last ? 3 : 2}"><title>${short(p.sha)} ${when(p.date)} · ${fmt(p.median, m.latest?.unit)}${p.sigma ? " ± " + fmt(p.sigma, m.latest?.unit) : ""} · ${p.n} run${p.n === 1 ? "" : "s"}</title></circle>`;
  }).join("");
  const label = pts.length ? `${pts.length} measured commit${pts.length === 1 ? "" : "s"}, latest ${fmt(pts[pts.length - 1].median, m.latest?.unit)}` : "no measurements";
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(label)}">${ticks}${thr}${line}${dots}</svg>`;
}

function strip(g, model) {
  const n = model.axis.length;
  const ticks = model.releases.map(r => `<line class="rel" x1="${xPix(r.x, n).toFixed(1)}" x2="${xPix(r.x, n).toFixed(1)}" y1="0" y2="14"><title>${esc(r.tag)}</title></line>`).join("");
  const base = `<line class="base" x1="${PAD}" x2="${W - PAD}" y1="7" y2="7"/>`;
  const dots = g.dots.map(d => `<circle class="pt${d.fail ? " bad" : " ok"}" cx="${xPix(d.x, n).toFixed(1)}" cy="7" r="3.5"><title>${short(d.sha)} · ${d.failing} of ${d.total} keys failing</title></circle>`).join("");
  return `<svg class="spark" viewBox="0 0 ${W} 14" width="${W}" height="14" role="img" aria-label="${g.dots.length} runs in view">${ticks}${base}${dots}</svg>`;
}

function metricLabel(m) {
  const [name, tier] = m.metric.split(/\.(.+)/);
  return `<span class="mname">${esc(name)}</span>${tier ? ` <span class="tier">${esc(tier)}</span>` : ""}`;
}

function toolRows(t, model) {
  const fixture = t.link ? `<a href="${esc(t.link)}">fixture</a>` : "";
  const name = `<th scope="rowgroup" rowspan="${Math.max(1, t.metrics.length)}" class="tool">${esc(t.tool)}</th>`;
  if (!t.metrics.length) {
    const note = t.same ? `Covered by <b>${esc(t.same)}</b>'s metric` : t.info ? "Reported without a gate" : "No gated metric";
    return `<tbody class="g g-${t.status}"><tr>${name}<td colspan="4" class="muted" data-label="Metric">${note}</td><td data-label="Status">${badge(t.status)}</td><td data-label="Fixture">${fixture}</td></tr></tbody>`;
  }
  return `<tbody class="g g-${t.status}">` + t.metrics.map((m, i) => {
    const l = m.latest;
    let latest = `<span class="muted">never on this line</span>`;
    if (l) {
      latest = l.median == null ? `<span class="muted">no value at ${short(l.sha)}</span>`
        : `<b>${fmt(l.median, l.unit)}</b>${l.sigma ? ` <span class="muted">± ${fmt(l.sigma, l.unit)}</span>` : ""} <span class="muted">n ${l.n}</span>`;
      latest += `<div class="sub">at ${short(l.sha)}${l.age ? ` · ${l.age} commit${l.age === 1 ? "" : "s"} behind` : " · head"}</div>`;
      if (m.change && Math.abs(m.change.delta) > 1e-12)
        latest += `<div class="sub">${m.change.delta > 0 ? "+" : "−"}${fmt(Math.abs(m.change.delta), l.unit)} since ${short(m.change.sha)}</div>`;
    }
    let status = badge(m.status);
    if (m.since) status += `<div class="sub">since ${short(m.since.sha)} ${when(m.since.date).slice(0, 10)}${m.since.passedBefore ? `; passed at ${short(m.since.passedBefore)}` : ""}</div>`;
    return `<tr class="r-${m.status}">${i ? "" : name}<td data-label="Metric">${metricLabel(m)}${m.task === t.tool ? "" : `<div class="sub">${esc(m.task)}</div>`}</td>` +
      `<td data-label="Trend">${spark(m, model)}</td><td data-label="Threshold" class="num">${op(m.threshold.op)} ${fmt(m.threshold.value, l?.unit)}</td>` +
      `<td data-label="Latest" class="num">${latest}</td><td data-label="Status">${status}</td><td data-label="Fixture">${i ? "" : fixture}</td></tr>`;
  }).join("") + `</tbody>`;
}

const CSS = `
:root{color-scheme:light dark;--bg:#fbfbfa;--surface:#ffffff;--line:#e4e4e2;--text:#191919;--text2:#666666;--series:#257de0;
--good:#0a7d1d;--goodbg:#e8f5ea;--crit:#c42f30;--critbg:#fdecec;--warn:#8a5a00;--warnbg:#fdf3dc;--rel:#9a9a9a}
@media (prefers-color-scheme:dark){:root{--bg:#121212;--surface:#191919;--line:#2e2e2e;--text:#efefef;--text2:#9c9c9c;--series:#338ced;
--good:#3cc552;--goodbg:#13301a;--crit:#f07172;--critbg:#3a1718;--warn:#f2b63a;--warnbg:#3a2c0c;--rel:#6a6a6a}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1120px;margin:0 auto;padding:24px 20px 48px}h1{font-size:20px;margin:0 0 2px}h2{font-size:16px;margin:32px 0 8px}
p{margin:4px 0}.muted,.sub{color:var(--text2)}.sub{font-size:12px}a{color:var(--series)}
.strip{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:16px 0 8px}
.tile{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:12px 14px}
.tile .k{font-size:12px;color:var(--text2)}.tile .v{font-size:28px;font-weight:600;line-height:1.2;font-variant-numeric:tabular-nums}
.tile .v.small{font-size:18px;padding-top:6px}.tile.red{border-color:var(--crit)}.tile.red .v{color:var(--crit)}
table{width:100%;border-collapse:collapse;background:var(--surface);border:1px solid var(--line);border-radius:10px;overflow:hidden}
th,td{text-align:left;padding:7px 10px;vertical-align:top;border-top:1px solid var(--line)}thead th{font-size:12px;font-weight:500;color:var(--text2);border-top:0}
tbody.g>tr:first-child>*{border-top:2px solid var(--line)}th.tool{font-weight:600;white-space:nowrap}
.num{font-variant-numeric:tabular-nums;white-space:nowrap}.tier{font-size:12px;padding:0 5px;border-radius:4px;border:1px solid var(--line);color:var(--text2)}
.st{display:inline-flex;gap:5px;align-items:center;font-size:12px;font-weight:600;padding:1px 7px;border-radius:999px;white-space:nowrap}
.st .ic{font-weight:700}.st-pass{color:var(--good);background:var(--goodbg)}.st-fail{color:var(--crit);background:var(--critbg)}
.st-missing{color:var(--warn);background:var(--warnbg)}.st-info,.st-same{color:var(--text2);border:1px solid var(--line)}
svg.spark{display:block;overflow:visible}.ln{fill:none;stroke:var(--series);stroke-width:2;stroke-linejoin:round;stroke-linecap:round}
.pt{fill:var(--series);stroke:var(--surface);stroke-width:1.5}.pt.bad{fill:var(--crit)}.pt.ok{fill:var(--good)}
.wh{stroke:var(--series);stroke-width:1;opacity:.55}.thr{stroke:var(--text2);stroke-width:1;stroke-dasharray:3 3}
.rel{stroke:var(--rel);stroke-width:1;stroke-dasharray:1 2}.base{stroke:var(--line);stroke-width:1}
.key{display:flex;flex-wrap:wrap;gap:4px 16px;font-size:12px;color:var(--text2);margin:6px 0 10px}
.key i{display:inline-block;vertical-align:middle;margin-right:5px}.k-ln{width:16px;height:2px;background:var(--series)}
.k-thr{width:16px;border-top:1px dashed var(--text2)}.k-rel{height:12px;border-left:1px dotted var(--rel)}.k-bad{width:8px;height:8px;border-radius:50%;background:var(--crit)}
ul.plain{margin:4px 0;padding-left:18px}.chips{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0}.chips span{border:1px solid var(--line);border-radius:6px;padding:1px 7px;background:var(--surface);font-size:13px}
details{margin-top:8px}summary{cursor:pointer;color:var(--text2);padding:6px 0}details table{margin-top:6px}
footer{margin-top:32px;font-size:12px;color:var(--text2)}code{font:12px ui-monospace,SFMono-Regular,Menlo,monospace}
@media (max-width:720px){main{padding:16px 12px 40px}.strip{grid-template-columns:repeat(2,minmax(0,1fr))}.tile .v{font-size:24px}
table,thead,tbody{display:block}thead{display:none}table{border:0;background:none}
tbody.g{background:var(--surface);border:1px solid var(--line);border-radius:10px;margin:0 0 8px;overflow:hidden}
tr{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 10px;padding:8px 12px;border-top:1px solid var(--line)}
tbody.g>tr:first-child{border-top:0}th,td{display:block;padding:0;border:0!important}td:empty{display:none}
th.tool{grid-area:n;font-size:15px;padding-bottom:2px}tr.r-fail{box-shadow:inset 3px 0 0 var(--crit)}
table.tools tr{grid-template-areas:"n n" "m s" "t l" "h f"}
.tools td[data-label=Metric]{grid-area:m}.tools td[data-label=Status]{grid-area:s;text-align:right}
.tools td[data-label=Trend]{grid-area:t;align-self:center}.tools td[data-label=Latest]{grid-area:l;text-align:right}
.tools td[data-label=Threshold]{grid-area:h;font-size:12px;color:var(--text2)}.tools td[data-label=Threshold]::before{content:"threshold "}
.tools td[data-label=Fixture]{grid-area:f;text-align:right;font-size:12px}
table.gates tr{grid-template-areas:"n s" "t l"}.gates td[data-label=Status]{grid-area:s;text-align:right}
.gates td[data-label=Runs]{grid-area:t;align-self:center}.gates td[data-label=Latest]{grid-area:l;text-align:right}
table.regs tr{grid-template-columns:repeat(3,minmax(0,1fr));grid-template-areas:"n n n" "b d c" "w w w"}
.regs td[data-label="Release side"]{grid-area:b}.regs td[data-label=Dev]{grid-area:d}.regs td[data-label=Change]{grid-area:c}
.regs td[data-label=Why]{grid-area:w;font-size:12px;color:var(--text2)}
.regs td::before{content:attr(data-label);display:block;font-size:11px;color:var(--text2)}.regs td[data-label=Why]::before{display:none}}
`;

export function renderPage(model) {
  const s = model.summary, rg = model.regressions, rel = model.latestRelease;
  const red = s.redMetrics + s.redGates;
  const tiles = [
    `<div class="tile${red ? " red" : ""}"><div class="k">Red now</div><div class="v">${red}</div><div class="sub">${s.redMetrics} tool metric${s.redMetrics === 1 ? "" : "s"} in ${s.redTools} tool${s.redTools === 1 ? "" : "s"} · ${s.redGates} gate${s.redGates === 1 ? "" : "s"}</div></div>`,
    `<div class="tile${s.regressions ? " red" : ""}"><div class="k">Regressions since ${rel ? esc(rel.tag) : "last release"}</div><div class="v${s.regressions == null ? " small" : ""}">${s.regressions == null ? "No baseline" : s.regressions}</div><div class="sub">${s.regressions == null ? "not a pass" : `${rg.rows.filter(r => !isCost(r)).length} quality · ${rg.rows.filter(isCost).length} time or size · ${rg.improved} improved`}</div></div>`,
    `<div class="tile"><div class="k">Not measured</div><div class="v">${s.missing}</div><div class="sub">of ${s.gatedMetrics} gated tool metrics</div></div>`,
    `<div class="tile"><div class="k">Last updated</div><div class="v small">${when(s.newestAt) || "–"}</div><div class="sub">${esc(model.ref)} at ${short(model.head?.sha)} · ${when(model.head?.date)}</div></div>`,
  ].join("");

  const axisNote = model.axis.length
    ? `Trend runs over the ${model.axis.length} newest commit${model.axis.length === 1 ? "" : "s"} on ${esc(model.ref)} with stored scores, oldest ${short(model.axis[0].sha)} (${when(model.axis[0].date).slice(0, 10)}) to newest ${short(model.axis[model.axis.length - 1].sha)}. Values are the median of repeats; whiskers show their spread. Hover a point for its commit.`
    : `No commit on ${esc(model.ref)} has stored scores yet.`;
  const relNote = model.releases.length ? `Releases in view: ${model.releases.map(r => `${esc(r.tag)}`).join(", ")}.` : rel ? `Last release ${esc(rel.tag)} is older than the trend window.` : "No release in view.";

  const regRows = rows => `<table class="regs"><thead><tr><th>Key</th><th>Release side</th><th>Dev</th><th>Change</th><th>Why</th></tr></thead>` +
    rows.map(r => `<tbody class="g"><tr><th scope="row" class="tool">${esc(r.check)}${r.tool ? " · " + esc(r.tool) : ""}<div class="sub">${esc(r.metric)}</div></th>` +
      `<td data-label="Release side" class="num">${fmt(r.base, r.unit)}<div class="sub">at ${short(r.baseSha)}</div></td>` +
      `<td data-label="Dev" class="num">${fmt(r.head, r.unit)}<div class="sub">at ${short(r.headSha)} ${when(r.headDate).slice(0, 10)}</div></td>` +
      `<td data-label="Change" class="num">${r.delta == null ? "–" : (r.delta > 0 ? "+" : "−") + fmt(Math.abs(r.delta), r.unit)}</td>` +
      `<td data-label="Why">${esc(r.reason)}</td></tr></tbody>`).join("") + `</table>`;
  const quality = rg.rows.filter(r => !isCost(r)), cost = rg.rows.filter(isCost);
  const regTable = !rg.rows.length ? `<p class="muted">${s.regressions == null ? "Nothing to compare yet." : "No key the release gate checks got worse."}</p>`
    : (quality.length ? regRows(quality) : `<p class="muted">No quality or pass/fail key got worse.</p>`) +
      (cost.length ? `<details><summary>${cost.length} time and size regression${cost.length === 1 ? "" : "s"}</summary>${regRows(cost)}</details>` : "");

  const gateTable = `<table class="gates"><thead><tr><th>Gate</th><th>Runs</th><th>Latest run</th><th>Status</th></tr></thead>` + model.gates.map(g => {
    const l = g.latest;
    const latest = l ? `${l.failing ? `<b>${l.failing}</b> of ${l.total} keys failing` : `${l.total - l.skipped} keys pass`}${l.skipped ? ` · ${l.skipped} not measured` : ""}<div class="sub">at ${short(l.sha)} · ${when(l.date)}${l.pos ? ` · ${l.pos} commit${l.pos === 1 ? "" : "s"} behind` : ""}</div>` +
      (l.failing ? `<div class="sub">${l.failingKeys.map(esc).join(", ")}${l.failing > l.failingKeys.length ? ", …" : ""}</div>` : "")
      : `<span class="muted">${g.id === "parity" ? "not set up yet" : "no run stored on this line"}</span>`;
    return `<tbody class="g g-${g.status}"><tr class="r-${g.status}"><th scope="row" class="tool">${esc(g.label)}</th><td data-label="Runs">${strip(g, model)}</td><td data-label="Latest">${latest}</td><td data-label="Status">${badge(g.status)}</td></tr></tbody>`;
  }).join("") + `</table>`;

  const notes = [
    model.invalid ? `${model.invalid} stored line${model.invalid === 1 ? "" : "s"} failed validation and were left out.` : "",
    model.dirtySkipped ? `${model.dirtySkipped} record${model.dirtySkipped === 1 ? "" : "s"} from uncommitted trees were left out.` : "",
  ].filter(Boolean);

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>ToolDrawer scores</title><style>${CSS}</style></head>
<body><main>
<h1>ToolDrawer scores</h1>
<p class="muted">${esc(model.ref)} at ${short(model.head?.sha)} · generated ${when(model.generatedAt)} UTC · ${s.scoredCommits} commit${s.scoredCommits === 1 ? "" : "s"} with stored scores</p>
<section class="strip" aria-label="Summary">${tiles}</section>
<h2>Tools</h2>
<p class="muted">Each tool's gated metrics from <code>TOOL_METRICS</code>, worst first. ${axisNote} ${relNote}</p>
<div class="key"><span><i class="k-ln"></i>median of repeats</span><span><i class="k-thr"></i>threshold</span><span><i class="k-rel"></i>release</span><span><i class="k-bad"></i>below threshold</span></div>
<table class="tools"><thead><tr><th>Tool</th><th>Metric</th><th>Trend</th><th>Threshold</th><th>Latest</th><th>Status</th><th>Fixture</th></tr></thead>
${model.tools.map(t => toolRows(t, model)).join("\n")}
</table>
<h2>Regressions since ${rel ? esc(rel.tag) : "the last release"}</h2>
<p class="muted">The keys the release gate checks, newest value on ${esc(model.ref)} against the newest stored value at or before the release, with the same budgets as <code>npm run score -- compare</code>.${rg.note ? " " + esc(rg.note) : ""}</p>
${regTable}
<h2>Gate health</h2>
<p class="muted">Latest stored run of each gate on ${esc(model.ref)}; the strip shows its runs on the same commits as the trends.</p>
${gateTable}
<h2>No metric yet</h2>
<p class="muted">Pending tools have only pass/fail sample checks, so nothing here says whether they got better or worse.</p>
<div class="chips">${model.pending.map(p => `<span>${esc(p)}</span>`).join("")}</div>
<footer><p>Generated by <code>npm run score:page</code> from the durable score store and <code>dist/scores</code>. Records hold labels and numbers only.</p>${notes.map(n => `<p>${n}</p>`).join("")}</footer>
</main></body></html>
`;
}

// ---------- loading ----------

// Valid records in dir for a commit (short or full file names). Invalid lines are counted, not thrown.
export function readCommit(dir, sha, names, tally) {
  const out = [];
  for (const name of names.get(dir) ?? []) {
    if (!(name.startsWith(sha) || sha.startsWith(name))) continue;
    for (const line of readFileSync(join(dir, name + ".jsonl"), "utf8").split("\n")) {
      if (!line.trim()) continue;
      try { out.push(validateScore(JSON.parse(line))); } catch { tally.invalid++; }
    }
  }
  return out;
}

const listNames = dir => existsSync(dir) ? readdirSync(dir).filter(f => /^[0-9a-f]{7,40}\.jsonl$/.test(f)).map(f => f.slice(0, -6)) : [];

// TOOL_METRICS and PENDING as the ref has them, so the page describes dev even from another
// branch. Falls back to this checkout's copy.
export async function metricsAt(ref, { git = gitRunner() } = {}) {
  try {
    const src = git("show", ref + ":scripts/bench/tool-metrics.mjs");
    if (/^\s*import\s/m.test(src)) throw Error("imports");
    const mod = await import("data:text/javascript;base64," + Buffer.from(src).toString("base64"));
    if (mod.TOOL_METRICS) return { metrics: mod.TOOL_METRICS, pending: mod.PENDING ?? [], from: ref };
  } catch { /* fall through */ }
  return { metrics: TOOL_METRICS, pending: PENDING, from: "checkout" };
}

export function loadLine({ ref = "origin/dev", scan = 1000, git = gitRunner(), cwd = process.cwd(), store = storeDir(), dist = scoresDir() } = {}) {
  const log = git("log", "--first-parent", "--format=%H %cI", "-n", String(scan), ref).split("\n").filter(Boolean);
  const commits = log.map(l => { const [sha, date] = l.split(" "); return { sha, date, records: [] }; });
  const tally = { invalid: 0, dirty: 0 };
  const dirs = [dist, store];
  const names = new Map(dirs.map(d => [d, listNames(d)]));
  const clean = list => { const keep = list.filter(r => !r.dirty); tally.dirty += list.length - keep.length; return keep; };
  const dedupe = list => { const seen = new Set(); return list.filter(r => { const k = JSON.stringify(r); return seen.has(k) ? false : (seen.add(k), true); }); };
  for (const c of commits) c.records = clean(dedupe(dirs.flatMap(d => readCommit(d, c.sha, names, tally))));
  // A merge with the identical tree to a scored branch head carries that head's clean records
  // (what `score:history -- save-merge` does).
  const stored = [...new Set([...names.values()].flat())];
  const need = commits.filter(c => !c.records.length).map(c => c.sha);
  if (need.length && stored.length) {
    const all = [...need, ...stored];
    let lines = [];
    try {
      lines = execFileSync("git", ["cat-file", "--batch-check=%(objectname) %(objecttype)"], { cwd, encoding: "utf8",
        input: all.map(c => c + "^{tree}").join("\n") + "\n", stdio: ["pipe", "pipe", "ignore"] }).split("\n").filter(Boolean);
    } catch { lines = []; }
    const tree = new Map();
    lines.forEach((l, i) => { const [id, type] = l.split(" "); if (type === "tree") tree.set(all[i], id); });
    const byTree = new Map();
    for (const s of stored) { const t = tree.get(s); if (t) byTree.set(t, [...(byTree.get(t) ?? []), s]); }
    for (const c of commits.filter(c => !c.records.length)) {
      const from = byTree.get(tree.get(c.sha)) ?? [];
      const recs = clean(dedupe(from.flatMap(s => dirs.flatMap(d => readCommit(d, s, names, tally)))));
      if (recs.length) { c.records = recs.map(r => ({ ...r, commit: c.sha })); c.carried = true; }
    }
  }
  // Release tags: the first-parent commit that first holds each one.
  const pos = new Map(commits.map((c, i) => [c.sha, i]));
  const releases = [];
  let tags = [];
  try { tags = git("tag", "--list", RELEASE_TAGS, "--merged", ref).split("\n").filter(Boolean); } catch {}
  for (const tag of tags) {
    const sha = git("rev-list", "-n", "1", tag);
    let p = pos.get(sha);
    if (p == null) {
      let path = [];
      try { path = git("rev-list", "--first-parent", "--ancestry-path", sha + ".." + ref).split("\n").filter(Boolean); } catch {}
      p = path.length ? pos.get(path[path.length - 1]) : undefined;
    }
    if (p != null) releases.push({ tag, sha, pos: p });
  }
  releases.sort((a, b) => a.pos - b.pos || b.tag.localeCompare(a.tag));
  return { commits, releases, invalid: tally.invalid, dirtySkipped: tally.dirty };
}

function parseArgs(argv) {
  const a = { ref: "origin/dev", out: DEFAULT_OUT, window: 40, scan: 1000, json: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--json") a.json = true;
    else if (["--ref", "--out", "--window", "--scan"].includes(k)) { if (argv[i + 1] == null) throw Error(k + " needs a value."); a[k.slice(2)] = argv[++i]; }
    else throw Error("Unknown option " + k);
  }
  a.window = Number(a.window); a.scan = Number(a.scan);
  if (!Number.isInteger(a.window) || a.window < 2) throw Error("--window needs a whole number of at least 2.");
  if (!Number.isInteger(a.scan) || a.scan < 1) throw Error("--scan needs a positive whole number.");
  return a;
}

const USAGE = "Usage: npm run score:page -- [--ref origin/dev] [--out dist/score-page/index.html] [--window 40] [--scan 1000] [--json]";

export async function main(argv = process.argv.slice(2), { git = gitRunner(), env = process.env, out = console.log, err = console.error } = {}) {
  let args;
  try { args = parseArgs(argv); } catch (e) { err(e.message + "\n" + USAGE); return 2; }
  try {
    const { metrics, pending, from } = await metricsAt(args.ref, { git });
    const line = loadLine({ ref: args.ref, scan: args.scan, git, store: storeDir(env) });
    const model = buildModel({ ref: args.ref, ...line, metrics, pending, window: args.window });
    const html = renderPage(model);
    const file = resolve(args.out);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, html);
    const s = model.summary;
    const text = `Wrote ${file} (${Buffer.byteLength(html)} bytes). ${args.ref} at ${model.head?.sha.slice(0, 7)}: ` +
      `${s.redMetrics} red tool metrics, ${s.redGates} red gates, ${s.missing} not measured, ` +
      `${s.regressions == null ? "no release baseline" : s.regressions + " regressions"} since ${model.latestRelease?.tag ?? "-"}; ` +
      `${s.scoredCommits} scored commits; metrics from ${from}.`;
    out(args.json ? JSON.stringify({ file, bytes: Buffer.byteLength(html), summary: s, metricsFrom: from }, null, 2) : text);
    return 0;
  } catch (e) { err(e.message); return 2; }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) process.exitCode = await main();
