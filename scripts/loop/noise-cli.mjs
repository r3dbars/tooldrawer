// `npm run score -- noise <command>` (docs/agent-loop.md, "Noise").
//
//   noise build           measure the stored repeats into noise.json
//   noise show            the entries; the pattern may use * wildcards over the key
//   noise missing         required keys with fewer than 5 measured repeats, and how to fill them
//   noise missing --all   every key the last stored run of each gate wrote (scripts/loop/gate-keys.mjs);
//                         --write keeps that list in gate-keys.json
//   noise budgets         each budget next to the noise its patterns match
//   noise prune           drop removed tools and checks from noise.json and gate-keys.json
import { execFileSync } from "node:child_process";
import { SCORES_DIR } from "./contracts.mjs";
import { storeDir } from "./history.mjs";
import { BUDGETS, UNMEASURED } from "./budgets.mjs";
import { buildEntries, drifts, loadNoise, mergeTable, MIN_REPEATS, NOISE_FILE, readAll, SPREAD_K, writeNoise } from "./noise.mjs";
import { budgetProblems, measuredFor, missingNoise, needsMeasure, releaseRequired, requirements } from "./noise-required.mjs";
import { classify, currentKey, fillFor, GATE_KEYS_FILE, inventoryOf, inventoryProblems, lastRuns, loadInventory, NO_RUNS, writeInventory } from "./gate-keys.mjs";

// What each command takes. Any other option is refused: ignoring one can overwrite the committed files.
const COMMANDS = {
  build: `[--min ${MIN_REPEATS}] [--dir dist/scores] [--store <dir>] [--out file] [--fresh] [--dry-run] [--json]`,
  show: "[pattern] [--file noise.json] [--json]",
  missing: "[--all [--write]] [--dir dist/scores] [--store <dir>] [--file noise.json] [--keys gate-keys.json] [--json]",
  budgets: "[--file noise.json] [--json]",
  prune: "[--file noise.json] [--keys gate-keys.json] [--dry-run]",
};
export const NOISE_USAGE = Object.entries(COMMANDS).map(([cmd, takes]) => `npm run score -- noise ${cmd} ${takes}`).join("\n       ");
const USAGE = "usage: " + NOISE_USAGE;

function parse(argv) {
  const o = { json: false, fresh: false, dryRun: false, all: false, write: false, min: MIN_REPEATS, dir: SCORES_DIR, store: storeDir(), out: NOISE_FILE, file: NOISE_FILE, keys: GATE_KEYS_FILE }, pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") o.json = true;
    else if (a === "--fresh") o.fresh = true;
    else if (a === "--dry-run") o.dryRun = true;
    else if (a === "--all") o.all = true;
    else if (a === "--write") o.write = true;
    else if (["--min", "--dir", "--store", "--out", "--file", "--keys"].includes(a)) { if (argv[i + 1] == null) throw Error(a + " needs a value"); o[a.slice(2)] = argv[++i]; }
    else if (a.startsWith("--")) throw Error("Unknown option " + a);
    else pos.push(a);
  }
  const stray = argv.find(a => a.startsWith("--") && COMMANDS[pos[0]]?.includes(a) === false);
  if (stray) throw Error(`noise ${pos[0]} does not take ${stray}`);
  o.min = Number(o.min);
  if (!Number.isInteger(o.min) || o.min < 2) throw Error("--min needs a whole number of at least 2");
  return { cmd: pos[0], args: pos.slice(1), o };
}

const num = v => v === null || v === undefined ? "-" : Number.isInteger(v) ? String(v) : Math.abs(v) >= 1000 ? v.toFixed(0) : String(+v.toPrecision(3));
const table = (head, rows) => {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i]).length)));
  return [head, ...rows].map(r => r.map((c, i) => i === r.length - 1 ? c : String(c).padEnd(w[i])).join("  ").trimEnd()).join("\n");
};
const pct = v => v === 0 ? "0%" : (v * 100).toPrecision(2) + "%";
const glob = p => RegExp("^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");

export async function noiseMain(argv, { log = console.log, error = console.error } = {}) {
  let parsed;
  try { parsed = parse(argv); } catch (e) { error(e.message + "\n" + USAGE); return 2; }
  const { cmd, args, o } = parsed;
  try {
    if (cmd === "build") {
      const records = readAll([o.dir, o.store].filter(Boolean));
      // The store still holds the runs of removed tools and checks.
      const entries = Object.fromEntries(Object.entries(buildEntries(records, { min: o.min })).filter(([k]) => currentKey(k)));
      const { table: t, added, replaced, kept } = mergeTable(loadNoise(o.out), entries, { fresh: o.fresh });
      if (!o.dryRun) writeNoise(t, o.out);
      const n = Object.keys(t.entries).length;
      const msg = `${records.length} clean records read; ${Object.keys(entries).length} keys have ${o.min}+ repeats at one commit. ` +
        `${o.dryRun ? "Would write" : "Wrote"} ${n} entries to ${o.out} (${added} new, ${replaced} replaced, ${kept} kept).`;
      log(o.json ? JSON.stringify({ records: records.length, measured: Object.keys(entries).length, entries: n, added, replaced, kept, file: o.out }, null, 2) : msg);
      return 0;
    }
    if (cmd === "show") {
      const t = loadNoise(o.file), re = args[0] ? glob(args[0]) : null;
      const rows = Object.entries(t.entries).filter(([k]) => !re || re.test(k));
      if (o.json) { log(JSON.stringify(Object.fromEntries(rows), null, 2)); return 0; }
      const single = e => Math.max(e.sigma, (e.session_rel_sigma ?? 0) * Math.abs(e.median ?? 0));
      log(table(["key", "n", "median", "sigma", "rel", "sessions", "session rel", "tolerance 1v1", "commit", "date"], rows.map(([k, e]) =>
        [k, e.n, num(e.median), e.exact ? "0 exact" : num(e.sigma), e.rel_sigma === null ? "-" : pct(e.rel_sigma),
          e.sessions ?? "-", e.session_rel_sigma == null ? "-" : pct(e.session_rel_sigma),
          num(SPREAD_K * Math.SQRT2 * single(e)), e.commit.slice(0, 7), e.date])) +
        `\n\n${rows.length} keys. tolerance 1v1 = ${SPREAD_K} * sqrt(2) * the larger of sigma and session rel x median: what compare allows for noise alone with one record a side.`);
      return 0;
    }
    if (cmd === "missing" && o.all) return missingAll(o, { log }, await releaseRequired());
    if (cmd === "missing") {
      const t = loadNoise(o.file), miss = missingNoise(t, requirements({ release: await releaseRequired() }));
      if (o.json) { log(JSON.stringify(miss.map(({ id, check, tool, metric, fill }) => ({ id, check, tool, metric, fill })), null, 2)); return miss.length ? 1 : 0; }
      if (!miss.length) { log(`Every required key has ${MIN_REPEATS}+ measured repeats in ${o.file}.`); return 0; }
      const fills = [...new Set(miss.map(m => m.fill))];
      log(`${miss.length} required keys lack ${MIN_REPEATS} measured repeats:\n` + miss.map(m => "  " + m.id).join("\n") +
        `\n\nFill them (heavy: run in a heavy-job slot):\n` + fills.map(f => "  " + f).join("\n"));
      return 1;
    }
    if (cmd === "budgets") {
      const t = loadNoise(o.file);
      const rows = BUDGETS.map((b, i) => ({ i, why: b.why, gate: b.gate, abs: b.abs ?? null, rel: b.rel ?? null, cited: b.measured ?? null,
        now: measuredFor(t, b), problems: budgetProblems(b, t, UNMEASURED), needs: needsMeasure(b) }));
      if (o.json) { log(JSON.stringify(rows, null, 2)); return rows.some(r => r.problems.length) ? 1 : 0; }
      const k = SPREAD_K * Math.SQRT2;
      const tol = r => !r.now ? "-" : r.rel !== null || r.abs === null
        ? "rel " + num(k * Math.max(r.now.rel_sigma_p90 ?? 0, r.now.session_rel_sigma_p90 ?? 0)) : "abs " + num(k * r.now.sigma_p90);
      log(table(["#", "gate", "budget", "keys", "n", "sigma p90", "rel p90", "sessions", "session p90", "noise tol", "why"], rows.map(r => [r.i, r.gate,
        r.abs !== null ? "abs " + num(r.abs) : r.rel !== null ? "rel " + num(r.rel) : "-", r.now?.keys ?? 0, r.now?.n ?? "-",
        num(r.now?.sigma_p90), r.now?.rel_sigma_p90 == null ? "-" : pct(r.now.rel_sigma_p90),
        r.now?.session_keys ? `${r.now.session_keys} keys, ${r.now.sessions}+` : "-",
        r.now?.session_rel_sigma_p90 == null ? "-" : pct(r.now.session_rel_sigma_p90), tol(r), r.why])));
      const bad = rows.filter(r => r.problems.length);
      if (bad.length) log("\nBudgets without a measured source:\n" + bad.flatMap(r => r.problems).map(p => "  " + p).join("\n"));
      log(`\nnoise tol = ${SPREAD_K} * sqrt(2) * the 90th percentile over the keys this budget judges: relative (the larger of repeats and sessions) for a rel budget, absolute sigma for an abs one.`);
      return bad.length ? 1 : 0;
    }
    if (cmd === "prune") {
      const t = loadNoise(o.file), inv = loadInventory(o.keys);
      const size = () => `${Object.keys(t.entries).length} noise entries and ${Object.values(inv.gates).flat().length} gate keys`;
      const before = size();
      // A timing that varies stays: the timing limits in budgets.mjs were measured over all of them.
      t.entries = Object.fromEntries(Object.entries(t.entries).filter(([k, e]) => currentKey(k) || drifts(e)));
      for (const [gate, keys] of Object.entries(inv.gates)) inv.gates[gate] = keys.filter(currentKey);
      if (!o.dryRun) { writeNoise(t, o.file); writeInventory(inv, o.keys); }
      log(`${before} before, ${size()} ${o.dryRun ? "after a real run" : "now"}.`);
      return 0;
    }
    error(USAGE);
    return 2;
  } catch (e) {
    error(e.message);
    return 2;
  }
}

// Every key the last stored run of each gate wrote, measured or not. Exits 1 when a key has neither
// MIN_REPEATS repeats nor an exemption.
function missingAll(o, { log }, release) {
  let ancestors = null;
  try { ancestors = new Set(execFileSync("git", ["rev-list", "HEAD"], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\n").filter(Boolean)); } catch {}
  const runs = lastRuns(readAll([o.dir, o.store].filter(Boolean)), { ancestors });
  const inv = inventoryOf(runs), t = loadNoise(o.file);
  const rows = classify(inv.gates, t), problems = inventoryProblems(inv, release);
  const miss = rows.filter(r => r.status === "missing"), exempt = rows.filter(r => r.status === "exempt");
  const empty = Object.entries(inv.gates).filter(([, keys]) => !keys.length).map(([g]) => g);
  if (o.write && !problems.length) writeInventory(inv, o.keys);
  if (o.json) {
    log(JSON.stringify({ problems, keys: rows.length, measured: rows.length - miss.length - exempt.length, exact: rows.filter(r => r.exact).length,
      missing: miss.map(({ gate, id }) => ({ gate, key: id, fill: fillFor(gate, id.split("|")[0]) })),
      exempt: exempt.map(({ gate, id, exemption }) => ({ gate, key: id, kind: exemption.kind, why: exemption.why })),
      no_run: empty.map(g => ({ gate: g, ...(NO_RUNS[g] ?? { why: null }) })), stale: [...runs.stale].sort(),
      skipped: [...runs.skipped].sort(), unmeasured: [...runs.unmeasured].sort(),
      other: Object.fromEntries(Object.entries(runs.other).map(([f, keys]) => [f, Object.keys(keys).length])) }, null, 2));
    return miss.length || problems.length ? 1 : 0;
  }
  const per = Object.entries(inv.gates).map(([g, keys]) => {
    const rs = rows.filter(r => r.gate === g);
    return [g, keys.length, rs.filter(r => r.status === "measured").length, rs.filter(r => r.exact).length, rs.filter(r => r.status === "exempt").length, rs.filter(r => r.status === "missing").length,
      keys.length ? "" : NO_RUNS[g] ? "no stored run: " + NO_RUNS[g].why : "no stored run"];
  });
  log(table(["gate", "keys", "measured", "exact", "exempt", "missing", "note"], per));
  if (miss.length) {
    const byCheck = new Map();
    for (const m of miss) byCheck.set(m.check, [...(byCheck.get(m.check) ?? []), m]);
    log(`\n${miss.length} keys lack ${MIN_REPEATS} measured repeats:\n` + [...byCheck].map(([c, ms]) => `  ${c} (${ms.length}): ${ms.slice(0, 6).map(m => (m.tool ?? "-") + "|" + m.metric).join(", ")}${ms.length > 6 ? ", ..." : ""}`).join("\n"));
    const fills = [...new Set(miss.map(m => fillFor(m.gate, m.check)))];
    log(`\nFill them (heavy: run in a heavy-job slot):\n` + fills.map(f => "  " + f).join("\n") + "\n  then: npm run score -- noise build");
  }
  if (exempt.length) log(`\n${exempt.length} keys exempt (scripts/loop/gate-keys.mjs EXEMPT):\n` + [...new Set(exempt.map(r => `  ${r.gate} ${r.exemption.kind}: ${r.exemption.why}`))].join("\n"));
  const foreign = [...new Set(rows.filter(r => !runs.gates[r.gate][r.id]?.ours).map(r => r.check))];
  if (ancestors && foreign.length) log(`\nNo run in this checkout's history; listed from another branch's last run: ${foreign.sort().join(", ")}`);
  if (runs.skipped.size) log(`\nNot listed, only skipped runs found: ${[...runs.skipped].sort().join(", ")}`);
  if (runs.unmeasured.size) log(`\nNot listed, null (skipped) in the last run: ${runs.unmeasured.size} keys, such as ${[...runs.unmeasured].slice(0, 3).join(", ")}`);
  if (runs.stale.size) log(`\nNot listed, removed tools and checks: ${[...runs.stale].sort().join(", ")}`);
  const other = Object.entries(runs.other);
  if (other.length) log(`\nStored by gates not in this checkout's GATES (other branches): ${other.map(([f, k]) => `${f} (${Object.keys(k).length} keys)`).join(", ")}`);
  if (o.write && !problems.length) log(`\nWrote ${rows.length} keys to ${o.keys}.`);
  if (problems.length) log(problems.join("\n"));
  log(miss.length || problems.length ? "" : `\nEvery key the gates wrote has ${MIN_REPEATS}+ measured repeats or an exemption.`);
  return miss.length || problems.length ? 1 : 0;
}
