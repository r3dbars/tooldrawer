// End-to-end proof contract. Each proof lives in scripts/proof/proofs/<id>.mjs and exports `proof`:
//
//   export const proof = {
//     id: "field-regression",            // kebab-case, matches the file name
//     title: "Planted field regression", // one line for the report
//     needs: ["slot"],                   // any of: slot (heavy job), network, production, iphone, keychain
//     mutations: [{                      // ways to break the feature the proof covers
//       id: "no-reopen",
//       describe: "The triage runner never reopens a fixed finding",
//       patch: [{ file: "scripts/loop/triage.mjs", find: "...", replace: "..." }], // applied in a scratch worktree
//       env: { SOME_FLAG: "1" },          // optional, for proofs whose target is outside the repo
//     }],
//     async run(ctx) { return { checks: [...], evidence: {...} } },
//   };
//
// ctx: { root, outDir, mutation, log, env }. `root` is the checkout to exercise: the repo itself, or a
// scratch worktree with the mutation's patch applied. `mutation` is null on a normal run, else the
// mutation object (so a proof whose target is production or a phone can apply its own break).
//
// A check is { name, pass, expected, observed }. expected and observed are short strings or numbers
// taken from the real output: a transcript, a sample count, a ledger status, never "done".
// A proof passes only when it returns at least one check and every check passes. Throwing fails it.
// Evidence holds labels, numbers and local file paths only: no user content, tokens or device ids.

export const NEEDS = ["slot", "network", "production", "iphone", "keychain"];

export function check(name, pass, expected, observed) {
  return { name, pass: !!pass, expected: short(expected), observed: short(observed) };
}

function short(v) {
  if (v === undefined) return null;
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > 400 ? s.slice(0, 397) + "..." : s;
}

export function validateProof(p, file) {
  const where = file ? " in " + file : "";
  if (!p || typeof p !== "object") throw Error("No `proof` export" + where);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(p.id || "")) throw Error("Bad proof id" + where);
  if (typeof p.title !== "string" || !p.title) throw Error("Missing title" + where);
  if (typeof p.run !== "function") throw Error("Missing run()" + where);
  for (const n of p.needs || []) if (!NEEDS.includes(n)) throw Error("Unknown need " + n + where);
  const ids = new Set();
  for (const m of p.mutations || []) {
    if (!/^[a-z0-9-]+$/.test(m.id || "") || ids.has(m.id)) throw Error("Bad or repeated mutation id" + where);
    ids.add(m.id);
    if (!m.describe) throw Error("Mutation " + m.id + " needs describe" + where);
    for (const e of m.patch || []) if (!e.file || typeof e.find !== "string" || typeof e.replace !== "string" || e.find === e.replace)
      throw Error("Mutation " + m.id + " has a bad patch entry" + where);
  }
  return p;
}

// A result passes only with at least one check and every check passing.
export function verdict(result) {
  const checks = result?.checks || [];
  return checks.length > 0 && checks.every(c => c.pass) ? "pass" : "fail";
}
