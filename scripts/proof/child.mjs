// One proof run in its own process, started by run.mjs. Running each proof in a child process
// lets the runner kill it on timeout even when it blocks (spawnSync, a busy loop), stop anything
// it left running, and keep the proof's own console output out of the report on stdout.
//
//   node scripts/proof/child.mjs <job.json>
//
// job: { file, mutation (id or null), root, outDir, result }. Writes { checks, evidence } or
// { error } to `result`, then exits.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const job = JSON.parse(readFileSync(process.argv[2], "utf8"));
let out;
try {
  const { proof } = await import(pathToFileURL(job.file).href);
  // The proof's own mutation object, so a mutation may carry functions the proof applies itself.
  const mutation = job.mutation ? (proof.mutations || []).find(m => m.id === job.mutation) : null;
  if (job.mutation && !mutation) throw Error("No mutation " + job.mutation);
  const ctx = { root: job.root, outDir: job.outDir, mutation,
    log: (...a) => process.stderr.write("    " + a.join(" ") + "\n"),
    env: { ...process.env, ...(mutation?.env || {}) } };
  const result = await proof.run(ctx);
  out = { checks: result?.checks, evidence: result?.evidence };
  JSON.stringify(out);
} catch (e) {
  out = { error: String(e?.message || e).split("\n")[0].slice(0, 400) || "proof threw" };
}
try { writeFileSync(job.result, JSON.stringify(out)); }
catch (e) { writeFileSync(job.result, JSON.stringify({ error: "result is not JSON: " + String(e?.message || e).slice(0, 200) })); }
// Exit even if the proof left timers, sockets or servers open; the runner stops leftover processes.
process.exit(0);
