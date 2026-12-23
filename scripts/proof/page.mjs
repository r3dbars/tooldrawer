// npm run proof:page: build one self-contained HTML page from the stored proof reports, so the
// owner can check every proof in a minute: last run, pass or fail, the real values behind each
// check and whether each mutation was caught.
//
//   npm run proof:page [-- --out dist/proof/page.html] [--manual <file.json>] [--max-age-days 7]
//
// Reads every $TOOLDRAWER_LOOP_HOME/proofs/<stamp>.json and <stamp>-<host>.json (default
// ~/.local/share/tooldrawer-loop). For each proof it shows the newest run that included it, the
// newest mutation run, the recent history and the newest result on each host. A report without a
// `host` field ran on this Mac. --manual adds checks a person did by hand, as
// [{ "title", "date", "result": "pass"|"fail"|"waiting", "detail" }]. A run older than
// --max-age-days (default 7) is shown as stale and does not count as passing or caught.
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { guardArgs, isMain } from "../args.mjs";
import { loopHome } from "../loop/history.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export function loadReports(dir = join(loopHome(), "proofs")) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir).filter(f => /^\d{4}-\d{2}-\d{2}T\d{6}Z(-[a-z0-9-]+)?\.json$/.test(f))) {
    try {
      const r = JSON.parse(readFileSync(join(dir, f), "utf8"));
      if (r?.v === 1 && Array.isArray(r.proofs)) out.push(r);
    } catch {}
  }
  // Oldest first by start time: runs from other hosts interleave with this Mac's.
  return out.sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)));
}

// Where a run happened: the fleet label, or "local" for this Mac (and for reports from before
// runs carried a host).
export const hostOf = r => typeof r?.host === "string" && /^[a-z0-9][a-z0-9-]{0,31}$/.test(r.host) ? r.host : "local";
const hostName = h => h === "local" ? "this Mac" : h;

// Newest normal run and newest mutation run per proof, plus up to ten results of history.
export function summarize(reports) {
  const by = new Map();
  for (const r of reports) {
    for (const p of r.proofs) {
      const s = by.get(p.id) || { id: p.id, title: p.title, needs: p.needs || [], last: null, mutate: null, history: [], hosts: {} };
      s.title = p.title;
      const host = hostOf(r);
      if (p.verdict === "pass" || p.verdict === "fail") {
        s.last = { ...p, stamp: r.stamp, at: r.started_at, commit: r.commit, dirty: r.dirty, host };
        s.history.push({ at: r.started_at, verdict: p.verdict, host });
        s.hosts[host] = { ...s.hosts[host], at: r.started_at, verdict: p.verdict };
      }
      if (p.mutations?.length) {
        s.mutate = { at: r.started_at, commit: r.commit, mutations: p.mutations, host };
        s.hosts[host] = { ...s.hosts[host], mutate_at: r.started_at, caught: p.mutations.filter(m => m.caught).length, mutations: p.mutations.length };
      }
      by.set(p.id, s);
    }
  }
  for (const s of by.values()) s.history = s.history.slice(-10);
  return [...by.values()];
}

const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const when = iso => iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " CT" : "never";

export function render(summary, { manual = [], generatedAt = new Date().toISOString(), maxAgeDays = 7 } = {}) {
  const fresh = iso => !!iso && Date.parse(generatedAt) - Date.parse(iso) <= maxAgeDays * 86400000;
  const ran = summary.filter(s => s.last);
  const passing = ran.filter(s => s.last.verdict === "pass" && fresh(s.last.at)).length;
  const caught = summary.filter(s => s.mutate && fresh(s.mutate.at) && s.mutate.mutations.every(m => m.caught)).length;
  const allGood = ran.length === summary.length && passing === summary.length && caught === summary.length && summary.length > 0;
  const headline = !summary.length ? "No proof has run yet"
    : allGood ? `All ${summary.length} proofs pass, and every one fails when its feature is broken`
    : `${passing} of ${summary.length} proofs pass · ${caught} of ${summary.length} catch their mutations`;
  const lamp = ok => `<span class="lamp ${ok ? "ok" : "bad"}">${ok ? "Pass" : "Fail"}</span>`;
  const runLamp = l => !l ? '<span class="lamp bad">Not run</span>' : fresh(l.at) ? lamp(l.verdict === "pass")
    : `<span class="lamp wait" title="Older than ${maxAgeDays} days">Stale ${l.verdict === "pass" ? "pass" : "fail"}</span>`;
  const outcome = m => ({ caught: "Caught", infrastructure: "Not caught (infrastructure)", invalid: "Not caught (invalid mutation)" })[m.outcome || (m.caught ? "caught" : "")] || "Not caught";
  const rows = summary.map(s => {
    const l = s.last;
    const m = s.mutate?.mutations || [];
    const mc = m.filter(x => x.caught).length;
    const mFresh = s.mutate && fresh(s.mutate.at);
    return `<tr><td><a href="#${esc(s.id)}">${esc(s.title)}</a></td><td>${runLamp(l)}</td>
      <td>${l ? l.checks.filter(c => c.pass).length + "/" + l.checks.length : "–"}</td><td>${m.length ? `<span class="${mc === m.length && mFresh ? "" : "warn"}">${mc}/${m.length}${mFresh ? "" : " (stale)"}</span>` : '<span class="warn">none run</span>'}</td><td>${esc(when(l?.at))}${l ? `<br><span class="dim">${esc(hostName(l.host))}</span>` : ""}</td></tr>`;
  }).join("");
  const spark = h => `<span class="spark">${h.map(x => `<i class="${x.verdict === "pass" ? "ok" : "bad"}" title="${esc(when(x.at) + " " + x.verdict + " on " + hostName(x.host || "local"))}"></i>`).join("")}</span>`;
  const details = summary.map(s => {
    const l = s.last;
    const checks = (l?.checks || []).map(c => `<tr><td>${lamp(c.pass)}</td><td>${esc(c.name)}</td><td><code>${esc(c.expected)}</code></td><td><code>${esc(c.observed)}</code></td></tr>`).join("");
    const muts = (s.mutate?.mutations || []).map(m => { const f = m.new_failures || m.failed_checks; const why = m.caught ? "" : m.reason || m.error;
      return `<li><b class="${m.caught ? "okt" : "badt"}">${outcome(m)}</b> ${esc(m.describe)}${m.caught && f?.length ? ` <span class="dim">— failed: ${esc(f.join(", "))}</span>` : ""}${why ? ` <span class="dim">— ${esc(why)}</span>` : ""}</li>`; }).join("");
    const where = Object.entries(s.hosts || {}).map(([h, v]) => `<li><b>${esc(hostName(h))}</b>: ${v.verdict ? `${lamp(v.verdict === "pass")} ${esc(when(v.at))}` : '<span class="dim">no clean run</span>'}${v.mutations ? ` · mutations caught <span class="${v.caught === v.mutations ? "" : "warn"}">${v.caught}/${v.mutations}</span> ${esc(when(v.mutate_at))}` : ""}</li>`).join("");
    const ev = l?.evidence && Object.keys(l.evidence).length ? `<details><summary>Evidence</summary><pre>${esc(JSON.stringify(l.evidence, null, 2))}</pre></details>` : "";
    return `<section id="${esc(s.id)}"><h3>${esc(s.title)} ${l ? runLamp(l) : ""}</h3>
      <p class="dim">Last run ${esc(when(l?.at))}${l ? " on " + esc(hostName(l.host)) : ""} at commit <code>${esc((l?.commit || "").slice(0, 12))}</code>${l?.dirty ? " with local changes" : ""} · ${l ? Math.round(l.ms / 1000) + " s" : ""} · history ${spark(s.history)}</p>
      ${l?.error ? `<p class="badt">${esc(l.error)}</p>` : ""}
      ${where ? `<h4>Where it ran</h4><ul class="hosts">${where}</ul>` : ""}
      <div class="scroll"><table class="stack"><thead><tr><th>Result</th><th>Check</th><th>Expected</th><th>Observed</th></tr></thead><tbody>${checks}</tbody></table></div>
      <h4>When the feature is broken${s.mutate ? ` <span class="dim">(${esc(when(s.mutate.at))} on ${esc(hostName(s.mutate.host))})</span>` : ""}</h4>
      ${muts ? `<ul class="muts">${muts}</ul>` : '<p class="warn">No mutation run yet.</p>'}${ev}</section>`;
  }).join("");
  const man = manual.length ? `<section id="by-hand"><h2>Checked by hand</h2><div class="scroll"><table class="stack"><thead><tr><th>Check</th><th>Result</th><th>Date</th><th>Detail</th></tr></thead><tbody>${manual.map(m =>
    `<tr><td>${esc(m.title)}</td><td>${m.result === "waiting" ? '<span class="lamp wait">Waiting</span>' : lamp(m.result === "pass")}</td><td>${esc(m.date)}</td><td>${esc(m.detail)}</td></tr>`).join("")}</tbody></table></div></section>` : "";
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ToolDrawer proofs</title>
<meta name="claude:search" content="A status board for ToolDrawer's end-to-end proofs. Each row shows whether a proof passed on its last run, the expected and observed values behind every check, and whether the proof failed when its feature was deliberately broken. It reads like a control room readout with pass and fail lamps.">
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@600&family=Inter:wght@400;600&display=swap" rel="stylesheet">
<style>
:root{color-scheme:light dark;--bg:light-dark(#d5dbe0,#16191c);--panel:light-dark(#fff,#20252a);--ink:light-dark(#0b0d0f,#eef1f3);--dim:light-dark(#4a535b,#9aa5ae);--red:#e8251a;--ok:light-dark(#0b7a3b,#3ccf7a);--line:light-dark(#b9c1c8,#323a41)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 Inter,system-ui,sans-serif;overflow-x:clip}
main{max-width:1240px;margin:0 auto;padding:24px 16px 64px}
h1,h2,h3{font-family:"Inter Tight",Inter,sans-serif;font-weight:600;line-height:1.05;margin:0 0 12px}
h1{font-size:clamp(32px,5vw,48px)}h2{font-size:26px;margin-top:40px}h3{font-size:21px;display:flex;gap:12px;align-items:center;flex-wrap:wrap}h4{margin:18px 0 6px;font-size:15px}
.top{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);gap:16px;align-items:stretch}
@media(max-width:760px){.top{grid-template-columns:minmax(0,1fr)}}
.readout{background:${allGood ? "var(--ink)" : "var(--red)"};color:${allGood ? "var(--bg)" : "#fff"};padding:24px;border-radius:6px;display:flex;flex-direction:column;justify-content:space-between;gap:16px}
.readout b{font:600 clamp(56px,9vw,96px)/1 "Inter Tight",sans-serif}
.panel{background:var(--panel);border-radius:6px;padding:16px}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{font-size:13px;color:var(--dim);font-weight:600}
a{color:inherit}code{overflow-wrap:anywhere;font-size:13px}
.lamp{display:inline-block;padding:2px 10px;border-radius:99px;font-size:13px;font-weight:600;color:#fff;background:var(--red)}.lamp.ok{background:var(--ok);color:light-dark(#fff,#0b0d0f)}.lamp.wait{background:var(--dim)}
.okt{color:var(--ok)}.badt,.warn{color:var(--red);font-weight:600}.dim{color:var(--dim);font-size:14px}
section{background:var(--panel);border-radius:6px;padding:18px;margin-top:16px}
.spark{display:inline-flex;gap:3px;vertical-align:middle}.spark i{width:8px;height:14px;border-radius:2px;background:var(--red)}.spark i.ok{background:var(--ok)}
.muts,.hosts{margin:0;padding-left:20px}.hosts li{margin:2px 0}pre{overflow-x:auto;font-size:12px;background:var(--bg);padding:10px;border-radius:4px}
pre,.scroll{overflow-x:auto}
@media(max-width:600px){table{font-size:13px}.stack thead{display:none}.stack tr{display:grid;padding-block:10px}.stack td{display:flow-root;border:0;padding:3px 0;padding-inline-start:8em;text-align:start}.stack td::before{content:attr(data-l);float:inline-start;width:7.5em;margin-inline-start:-8em;white-space:normal;color:var(--dim)}.stack td:empty{display:none}}
</style><script>new MutationObserver(()=>{for(const c of document.querySelectorAll('.stack td:not([data-l])')){let i=0,p=c;while(p=p.previousElementSibling)i+=p.colSpan;c.dataset.l=c.closest('table').rows[0].cells[i]?.textContent||''}}).observe(document,{childList:true,subtree:true})</script></head><body><main>
<h1>${esc(headline)}</h1>
<p class="dim">Built ${esc(when(generatedAt))} from the stored reports of <code>npm run proof</code>. Each check compares a real output with what it should be. Each proof is also run with its feature deliberately broken, and must fail.</p>
<div class="top"><div class="readout"><span>Proofs passing</span><b>${passing}/${summary.length}</b><span>Mutations caught in ${caught} of ${summary.length} proofs</span></div>
<div class="panel scroll"><table class="stack"><thead><tr><th>Proof</th><th>Last run</th><th>Checks</th><th>Broken → fails</th><th>When</th></tr></thead><tbody>${rows}</tbody></table></div></div>
${man}
<h2>Every check, with its real values</h2>${details}
</main></body></html>
`;
}

function parse(argv) {
  const o = { out: join(ROOT, "dist", "proof", "page.html"), manual: null, maxAgeDays: 7 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") o.out = resolve(argv[++i]);
    else if (argv[i] === "--manual") o.manual = resolve(argv[++i]);
    else if (argv[i] === "--max-age-days") { o.maxAgeDays = Number(argv[++i]); if (!(o.maxAgeDays > 0)) throw Error("--max-age-days needs a positive number"); }
    else throw Error("Unknown argument " + argv[i]);
  }
  return o;
}

if (isMain(import.meta)) {
  guardArgs("proof:page", import.meta);
  try {
    const o = parse(process.argv.slice(2));
    const manual = o.manual ? JSON.parse(readFileSync(o.manual, "utf8")) : [];
    const html = render(summarize(loadReports()), { manual, maxAgeDays: o.maxAgeDays });
    mkdirSync(dirname(o.out), { recursive: true });
    writeFileSync(o.out, html);
    console.log(o.out);
  } catch (e) { console.error(e.message); process.exitCode = 2; }
}
