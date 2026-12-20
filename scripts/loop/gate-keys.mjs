// Every score key the gates write, and whether each has measured noise (docs/agent-loop.md,
// "Noise"). `npm run score -- noise missing --all` reads the last stored run of each check a gate
// in GATES writes (dist/scores and the durable store), lists every key in it, and names the ones
// with fewer than MIN_REPEATS repeats in noise.json. `--write` keeps that list in GATE_KEYS_FILE,
// so tests/noise-gates.test.mjs can hold the committed table to it without the durable store.
//
// A key without measured noise needs an entry in EXEMPT with a reason; a paid one also needs the
// owner's recorded decision. Counts that never moved in five repeats are stored as exact in
// noise.json like any other key: they need no exemption.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GATES } from "./gate-scores.mjs";
import { MIN_REPEATS, withoutSkippedQa, storedKey, runtimeKey } from "./noise.mjs";
import { GUARD_TASKS } from "../bench/guards.mjs";
import { SHIPPED } from "../bench/tool-metrics.mjs";
import { flowLabel, specFiles } from "../qa/flows.mjs";

export const GATE_KEYS_FILE = fileURLToPath(new URL("./gate-keys.json", import.meta.url));

const matches = (pattern, check) => pattern.endsWith("*") ? check.startsWith(pattern.slice(0, -1)) && check.length > pattern.length - 1 : check === pattern;
export const gateOf = (check, gates = GATES) => gates.find(g => g.checks.some(p => matches(p, check)))?.id ?? null;
// A key without its host: noise measured on one machine stands for the same key on another
// (compare scales it by relative sigma).
export const keyOf = r => `${r.check}|${r.tool ?? "-"}|${r.metric}`;

// Gates with no stored run to list, and why. A gate here that starts writing records gets its keys
// listed by --write and must then be measured or exempted like the rest.
export const NO_RUNS = {
  fleet: { why: "Runs suites on the tailnet test machines, which this Mac cannot reach today; its records are the same qa.<flow> results under fleet.<host>.",
    measure: "npm run score:repeat -- 5 -- npm run qa:fleet -- <suite> <host>" },
  "voice-qa": { why: "Written by the voice sweeps inside qa:voice:loop; no stored run on this machine yet.",
    measure: "npm run score:repeat -- 5 voice-loop" },
  "voice-gate": { why: "Written by the voice gate inside qa:voice:loop; no stored run on this machine yet.",
    measure: "npm run score:repeat -- 5 voice-loop" },
};

// Keys a gate writes that are not measured from repeats, each with the kind and the reason.
//   derived  computed from other stored records, so the same inputs always give the same value;
//            repeating it would mean repeating the gate's whole outside effect
//   blocked  the gate cannot run on this machine; measure where it can
//   paid     each repeat spends money or credits; needs `decision` (the owner's answer and date)
export const EXEMPT = [
  { gate: "release", check: "release", kind: "derived",
    why: "Counts from score compare over stored records (compared, missing, regressed, required_missing, score_gate). The same records give the same counts, and a repeat is a production release.",
    measure: "Re-run the score gate on stored records: npm run score -- compare <base> <head> --json" },
  // Its step records are the other gates' runs (check, three qa:voice passes, the voice gate). Those
  // qa:voice passes write qa.<flow> records for every spec with a voice test, filtered by --grep, at
  // the loop's commit; noise build pools every record of a key at one commit, so five loops at the
  // commit of the full-spec QA repeats would mix two populations. Measure it at a commit of its own,
  // before the next full QA repeats (so theirs stay the newest), in one slot of about 1.5 hours.
  { gate: "voice-loop", check: "voice-loop", kind: "blocked",
    why: "Each repeat runs npm run check and three qa:voice passes, whose grep-filtered qa.<flow> records would pool with the full-spec QA repeats at one commit. Needs a commit of its own, ahead of the next QA repeats.",
    measure: "QA_PORT=<port> npm run score:repeat -- 5 voice-loop (at its own commit, then repeat the QA specs at a later one)" },
];
const KINDS = ["derived", "blocked", "paid"];

const fitsExempt = (x, k) => x.gate === k.gate && (!x.check || matches(x.check, k.check)) && (!x.tool || x.tool === k.tool) && (!x.metric || matches(x.metric, k.metric));
export const exemptionFor = (k, list = EXEMPT) => list.find(x => fitsExempt(x, k)) ?? null;

export function exemptionProblems(list = EXEMPT) {
  const out = [];
  for (const x of list) {
    const label = `${x.gate} ${x.check ?? "*"}|${x.tool ?? "*"}|${x.metric ?? "*"}`;
    if (!KINDS.includes(x.kind)) out.push(`${label}: kind must be one of ${KINDS.join(", ")}`);
    if (!(typeof x.why === "string" && x.why.length >= 20)) out.push(`${label}: needs a reason (why)`);
    if (!x.measure) out.push(`${label}: needs the command that would measure it (measure)`);
    if (x.kind === "paid" && !(x.decision && x.decision.date && x.decision.answer)) out.push(`${label}: a paid key needs the owner's recorded decision { date, answer }`);
  }
  return out;
}

// Is a check still written by today's code? Old bench candidates (an adapter that is now the
// shipped one, or a task that is gone) and QA flows whose spec was removed are not.
export function currentCheck(check, { shipped = SHIPPED, flows = currentFlows() } = {}) {
  if (check.startsWith("guard.bench.")) return GUARD_TASKS.includes(check.slice("guard.bench.".length));
  if (check.startsWith("bench.")) {
    const name = check.slice(6), task = Object.keys(shipped).filter(t => name === t || name.startsWith(t + ".")).sort((a, b) => b.length - a.length)[0];
    if (!task) return false;
    if (name === task) return true;
    const adapter = name.slice(task.length + 1);
    return adapter !== String(shipped[task]).toLowerCase().replace(/[^a-z0-9_.:-]+/g, "-");
  }
  if (check.startsWith("qa.")) return flows.has(check.slice(3));
  return true;
}

let flowCache = null;
export function currentFlows() {
  flowCache ??= new Set(specFiles().map(f => flowLabel(f)));
  return flowCache;
}

// The last stored run of each check a gate writes, and every key the gate wrote there. The store
// is shared by every branch on this machine, so the run comes from a commit in this checkout's
// history (`ancestors`, from git rev-list HEAD) when there is one: another branch's gate may write
// keys this code does not. Among those, the newest clean run wins; a dirty one only when the check
// has no clean run. Returns { gates: { id: { key: { check, tool, metric, unit, commit, at, ours } } },
// other, stale, skipped (QA flows whose last run skipped every test), unmeasured (null keys) }.
export function lastRuns(records, { gates = GATES, current = c => currentCheck(c), ancestors = null } = {}) {
  const skipped = new Set(records.filter(r => r.check.startsWith("qa.") && r.tool == null && r.metric === "passed" && r.value === null).map(r => r.check));
  records = withoutSkippedQa(records);
  const byCheck = new Map();
  const ours = c => !ancestors || ancestors.has(c);
  for (const r of records) {
    skipped.delete(r.check);
    const x = byCheck.get(r.check) ?? new Map();
    const id = r.commit + (r.dirty ? "*" : "");
    if (r.at > (x.get(id)?.at ?? "")) x.set(id, { commit: r.commit, dirty: !!r.dirty, at: r.at, rank: (ours(r.commit) ? 2 : 0) + (r.dirty ? 0 : 1) });
    byCheck.set(r.check, x);
  }
  const pick = new Map();
  for (const [check, x] of byCheck) {
    const best = [...x.values()].sort((a, b) => b.rank - a.rank || (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))[0];
    pick.set(check, best);
  }
  const out = { gates: Object.fromEntries(gates.map(g => [g.id, {}])), other: {}, stale: new Set(), skipped, unmeasured: new Set() };
  const last = records.filter(r => { const p = pick.get(r.check); return r.commit === p.commit && !!r.dirty === p.dirty; });
  for (const r of last) {
    const gate = gateOf(r.check, gates);
    if (gate && !current(r.check)) { out.stale.add(r.check); continue; }
    // A null value is a skip, not a measurement: no noise to hold it to.
    if (r.value === null) { out.unmeasured.add(keyOf(r)); continue; }
    const into = gate ? out.gates[gate] : (out.other[r.check.split(".")[0]] ??= {});
    const k = keyOf(r);
    if (!into[k] || r.at > into[k].at) into[k] = { check: r.check, tool: r.tool ?? null, metric: r.metric, unit: r.unit, commit: r.commit.slice(0, 10), at: r.at, ours: ours(r.commit) };
  }
  return out;
}

// Keys with n >= MIN_REPEATS in the noise table, host stripped.
export function measuredKeys(table) {
  const out = new Map();
  for (const e of Object.values(table.entries)) {
    if (!Number.isInteger(e.n) || e.n < MIN_REPEATS) continue;
    const k = keyOf(e), have = out.get(k);
    if (!have || e.n > have.n) out.set(k, e);
  }
  return out;
}

// Each gate's keys against the table: measured, exempt (with its exemption) or missing.
export function classify(keysByGate, table, { exempt = EXEMPT } = {}) {
  const measured = measuredKeys(table), rows = [];
  for (const [gate, keys] of Object.entries(keysByGate)) for (const k of keys) {
    const [check, tool, metric] = k.split("|");
    const key = { gate, check, tool: tool === "-" ? null : tool, metric, id: k };
    const e = measured.get(k);
    if (e) rows.push({ ...key, status: "measured", n: e.n, exact: !!e.exact });
    else { const x = exemptionFor(key, exempt); rows.push({ ...key, status: x ? "exempt" : "missing", exemption: x }); }
  }
  return rows;
}

// How to fill a missing key: the gate's repeat command for that check.
export function fillFor(gate, check) {
  if (gate === "parity") return `npm run score:repeat -- ${MIN_REPEATS} -- npm run parity -- --port <port>`;
  if (gate === "bench" && check.startsWith("guard.bench."))
    return `QA_PORT=<port> npm run bench:models -- --run ${check.slice("guard.bench.".length)} --repeat ${MIN_REPEATS} --guard`;
  if (gate === "bench") {
    const name = check.slice(6), task = Object.keys(SHIPPED).filter(t => name === t || name.startsWith(t + ".")).sort((a, b) => b.length - a.length)[0] ?? name;
    return `QA_PORT=<port> npm run bench:models -- --run ${task} --repeat ${MIN_REPEATS}${name === task ? " --shipped" : " --candidates"}`;
  }
  if (gate === "voice-qa" || gate === "voice-gate") return NO_RUNS[gate].measure;
  if (gate === "fleet") return NO_RUNS.fleet.measure;
  if (gate === "qa") {
    const flow = check.slice(3), file = [...specFiles()].find(f => flowLabel(f) === flow) ?? flow.replace(/:/g, "/") + ".spec.mjs";
    return `QA_PORT=<port> npm run score:repeat -- ${MIN_REPEATS} qa -- tests/qa/${file}`;
  }
  return `npm run score:repeat -- ${MIN_REPEATS} ${gate}`;
}

// The committed list: { v, gates: { id: [key, ...] } }, sorted.
export function inventoryOf(runs) {
  return { v: 1, gates: Object.fromEntries(Object.entries(runs.gates).map(([g, keys]) => [g, Object.keys(keys).sort()])) };
}

export function loadInventory(file = GATE_KEYS_FILE) {
  if (!existsSync(file)) return { v: 1, gates: {} };
  const t = JSON.parse(readFileSync(file, "utf8"));
  if (t?.v !== 1 || typeof t.gates !== "object") throw Error(`Invalid gate key list ${file}`);
  for (const keys of Object.values(t.gates)) if (Array.isArray(keys)) keys.forEach((key, i) => { keys[i] = runtimeKey(key); });
  return t;
}

// One key per line keeps the diff of a refresh readable.
export function writeInventory(inv, file = GATE_KEYS_FILE) {
  const gates = Object.entries(inv.gates).map(([g, keys]) => `    ${JSON.stringify(g)}: [${keys.length ? "\n" + keys.map(k => "      " + JSON.stringify(storedKey(k))).join(",\n") + "\n    " : ""}]`);
  writeFileSync(file, `{\n  "v": ${inv.v},\n  "gates": {\n${gates.join(",\n")}\n  }\n}\n`);
}

// A store with no receipts must never make the coverage check vacuously green.
export function inventoryProblems({ gates }, release) {
  const problems = exemptionProblems();
  for (const { id } of GATES) {
    const keys = gates[id], reason = NO_RUNS[id];
    if (!Array.isArray(keys)) problems.push(`Missing gate: ${id}`);
    else if (!keys.length && !(reason?.why && reason.measure)) problems.push(`No stored run: ${id}`);
  }
  const records = [];
  for (const [gate, keys] of Object.entries(gates)) {
    if (!GATES.some(g => g.id === gate)) problems.push(`Unknown gate: ${gate}`);
    if (!Array.isArray(keys)) continue;
    if (new Set(keys).size !== keys.length) problems.push(`Duplicate keys: ${gate}`);
    for (const key of keys) {
      const [check, tool, metric, extra] = key.split("|");
      if (!tool || !metric || extra !== undefined || gateOf(check) !== gate) {
        problems.push(`Invalid key for ${gate}: ${key}`);
        continue;
      }
      records.push({ check, tool: tool === "-" ? null : tool, metric });
    }
  }
  for (const task of Object.keys(SHIPPED)) {
    if (!records.some(r => r.check === "bench." + task && r.metric === "completed")) problems.push(`Missing shipped task: ${task}`);
  }
  for (const flow of currentFlows()) {
    if (flow.startsWith("e2e-") && !gates.qa?.includes(`qa.${flow}|-|passed`)) problems.push(`Missing QA flow: ${flow}`);
  }
  for (const c of release) {
    // Existence only. has() uses a non-null value to distinguish a recorded metric from a skip.
    if (!records.some(r => r.check === c.check && (c.tool == null || c.tool === r.tool) && c.has({ ...r, value: true }, records)))
      problems.push(`Missing release check: ${c.id}`);
  }
  return problems;
}
