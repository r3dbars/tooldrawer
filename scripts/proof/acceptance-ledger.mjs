// Print a blank per-tool acceptance ledger as JSON. Run from the checkout to be tested.
//   node scripts/proof/acceptance-ledger.mjs
// Reads declarations only. No tests, devices, reports, network or score writes.
// See docs/tool-quality.md for how to collect the evidence outside Git.
import { compositionFor } from "../../packages/tooldrawer/src/core/composition.mjs";
import { isMain, readArgs } from "../args.mjs";
import { clients, live, surfaces as clientSurfaces, tasks } from "../connector-acceptance.mjs";
import { VARIANTS } from "../parity/cases.mjs";
import { surfaceMatrix } from "../parity/inventory.mjs";
import { coverage } from "../proof-iphone.mjs";
import { JUDGE as fileJudges } from "./proofs/iphone-files.mjs";
import { JUDGE } from "./proofs/iphone-six.mjs";

const extensions = { video: ".mp4", text: ".txt", json: ".json", wav: ".wav", png: ".png" };
const blank = keys => Object.fromEntries(keys.map(key => [key, "not_run"]));

// A shared extension is a candidate handoff. Size, duration and actual readability still need a trial.
function handoffs(contract, commands, parity) {
  return (contract?.next ?? []).map(({ tool, goal }) => {
    const accepts = commands.has(tool) ? compositionFor(tool)?.accepts ?? [] : [];
    const formats = contract.produces.filter(ext => accepts.includes(ext));
    // scripts/parity/package.mjs writes text from a reply itself, bypassing the tool's save path.
    const inLocalParity = parity.some(c => c.output !== "text" && formats.includes(c.format) &&
      c.surfaces.includes("cli") && c.surfaces.includes("local-mcp"));
    return { tool, goal, formats, inLocalParity };
  });
}

export function acceptanceLedger({ matrix = surfaceMatrix(), variants = VARIANTS, phone = coverage,
  judges = JUDGE, review = tasks } = {}) {
  const commands = new Set(matrix.map(row => row.surfaces.cli).filter(Boolean));
  const signedIn = Object.keys(clients).flatMap(client => clientSurfaces.map(surface => client + "." + surface));
  const rows = matrix.map(({ tool, surfaces }) => {
    const contract = compositionFor(surfaces.cli);
    const parity = Object.values(variants).map(group => group[tool]).filter(Boolean)
      .map(c => ({ id: c.id, output: c.output, format: extensions[c.output], surfaces: c.surfaces }));
    const next = handoffs(contract, commands, parity);
    const [format, inspect, reopen] = review[tool] ?? [];
    const iphone = {
      sample: !!phone[tool]?.sample && typeof judges[tool] === "function",
      file: tool === "voice" ? null : !!phone[tool]?.file && typeof fileJudges[tool] === "function",
      retry: !!phone[tool]?.retry,
    };
    const gaps = [];
    for (const s of ["web", "panel", "cli", "local-mcp"]) if (!surfaces[s]) gaps.push("missing " + s);
    for (const s of Object.keys(surfaces)) {
      if (!parity.some(c => c.format && c.surfaces.includes(s))) gaps.push("no parity case for " + s);
    }
    for (const [step, planned] of Object.entries(iphone)) {
      if (planned === false) gaps.push("no private iPhone proof for " + step);
    }
    if (!format || !inspect || !reopen) gaps.push("missing signed-in export check");
    if (!next.some(n => n.formats.length)) gaps.push("no compatible local handoff");
    else if (!next.some(n => n.inLocalParity)) gaps.push("no local parity file for handoff");
    return {
      tool, surfaces, parity, iphone, signedInCheck: { format, inspect, reopen }, next, gaps,
      results: {
        exports: blank(Object.keys(surfaces)),
        privateIphone: blank(Object.keys(iphone).filter(step => iphone[step] !== null)),
        physical: blank(["mac.chrome", "mac.safari", "windows.chrome", "linux.chrome", "android.chrome", "iphone.safari"]),
        signedIn: blank(signedIn),
        checks: blank(["discovery", "invalidCli", "invalidStdio", "retry", "humanReview", "handoff", "batchResume", "auditDelivery"]),
      },
    };
  });
  return {
    kind: "acceptance worksheet", commit: null,
    missingTools: live.filter(t => !matrix.some(r => r.tool === t.id)).map(t => t.id),
    rows,
  };
}

if (isMain(import.meta)) {
  readArgs(null, import.meta);
  console.log(JSON.stringify(acceptanceLedger(), null, 2));
}
