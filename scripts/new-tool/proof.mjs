// Checks saved exports from a tool that has no model, for scripts/new-tool/day.mjs --proof.
// Nothing in the folder runs. The runner reopens the files and compares the bytes itself.
// proof.json names the candidate commit and gives each case one of three outcomes:
//   { "candidate": "<40 hex>", "synthetic": true, "cases": { "receipt": "exact",
//     "scan": { "gap": "Words inside a scanned page are missing." },
//     "locked": { "refused": "A locked PDF saves nothing." } } }
// Files beside it: <case>.input.<ext>, <case>.expected.<ext>, <case>.output.<ext> and
// <case>.receipt.json (what the command printed). Write the expected file from what a
// person sees in the input. A gap must really differ from it, and a refusal has no output.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { copy } from "../../.agents/skills/new-tool/scripts/brief.mjs";

const TEXT = new Set(["txt", "md", "srt", "vtt", "csv", "json"]);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

function lines(bytes) {
  return bytes.toString("utf8").split(/[\n\f]+/).filter(line => line.trim());
}

// Expected lines the export does not contain, counting repeats.
function unmatched(expected, output) {
  const left = lines(output);
  return lines(expected).filter(line => {
    const at = left.indexOf(line);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  }).length;
}

export function checkProof(folder, brief) {
  assert(isAbsolute(folder) && lstatSync(folder).isDirectory(), "Use --proof /absolute/folder");
  const present = name => lstatSync(join(folder, name), { throwIfNoEntry: false });
  const read = name => {
    assert(present(name)?.isFile(), "Expected a regular proof file: " + name);
    return readFileSync(join(folder, name));
  };
  const { candidate, synthetic, cases } = JSON.parse(read("proof.json"));
  assert(typeof candidate === "string" && /^[a-f0-9]{40}$/.test(candidate), "Name the candidate commit in proof.json");
  assert(synthetic === true, "Use synthetic files only and say so with synthetic: true in proof.json");
  assert(cases && typeof cases === "object" && !Array.isArray(cases), "List the proof cases by name");
  const checked = Object.entries(cases).map(([name, claim]) => {
    assert(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name), "Invalid proof case name");
    const [[outcome, words]] = claim === "exact" ? [["exact"]] : Object.entries(claim ?? {}).concat([[]]);
    assert(["exact", "gap", "refused"].includes(outcome) && (claim === "exact" || (outcome !== "exact" && Object.keys(claim).length === 1)),
      "Mark " + name + " as exact, gap or refused");
    const note = outcome === "exact" ? undefined : copy(words, outcome + " for " + name, 200);
    const inputs = brief.input.split(",").map(ext => name + ".input." + ext).filter(present);
    assert.equal(inputs.length, 1, "Expected one input file for " + name);
    const receiptBytes = read(name + ".receipt.json");
    const receipt = JSON.parse(receiptBytes);
    const clean = receipt?.status === "ok" || receipt?.ok === true;
    const status = typeof receipt?.status === "string" && /^[a-z_]{1,40}$/.test(receipt.status) ? receipt.status : undefined;
    const result = { name, outcome, note, status, input: digest(read(inputs[0])), receipt: digest(receiptBytes) };
    const saved = name + ".output." + brief.output;
    if (outcome === "refused") {
      assert(!present(saved), name + " was refused but has a saved file");
      assert(!clean, name + " was refused but its receipt reports success");
      return result;
    }
    const expected = read(name + ".expected." + brief.output), output = read(saved);
    assert(expected.length, "Empty expected file for " + name);
    const same = expected.equals(output);
    if (outcome === "exact") assert(same, name + " does not match its expected file. Fix it or disclose a gap");
    else assert(!same, name + " matches its expected file, so its gap is out of date");
    return { ...result, expected: digest(expected), output: digest(output), bytes: output.length,
      ...(outcome === "gap" && { silent: clean,
        ...(TEXT.has(brief.output) && { lines: lines(expected).length, unmatched: unmatched(expected, output) }) }) };
  });
  for (const outcome of ["exact", "refused"]) {
    assert(checked.some(item => item.outcome === outcome), "Add at least one " + outcome + " case to proof.json");
  }
  return { candidate, scope: "saved files reopened and compared by the runner", cases: checked };
}

// Counts come from the comparison. Words come from the reviewed brief and proof only.
export function launchDraft(file, proof, dependencies) {
  const of = outcome => proof.cases.filter(item => item.outcome === outcome);
  const exact = of("exact").length, saved = exact + of("gap").length;
  const type = file.output.toUpperCase();
  const gap = item => "- " + item.note + (item.lines ? ` In the ${item.name} example, ${item.unmatched} of ${item.lines} expected lines did not match.` : "") +
    (item.silent ? " The command gave no warning." : "");
  return ["# " + file.title, "", "Private draft. Do not post. People cannot use this in ToolDrawer yet.", "",
    file.sentence, "", file.check, "", "## What it misses", "", "- " + file.limit, ...of("gap").map(gap), "",
    "## When it saves nothing", "", ...of("refused").map(item => "- " + item.note), "",
    "## What was checked", "",
    `${exact} of ${saved} saved ${type} examples matched the expected file exactly.${saved > exact ? " The rest show the gaps above." : ""} All examples are synthetic, so this says little about other files.`, "",
    "Needs " + (dependencies.join(", ") || "nothing else") + " on the computer. Candidate commit " + proof.candidate + ".", "",
    "## Before anyone posts this", "",
    "- Read the draft against the examples and rewrite it in your own words.",
    "- Review dependency rights and credits.",
    "- Finish every item in preflight.json, then check the website, chat panel, CLI and local MCP.",
    "- Get explicit approval to release.", ""].join("\n");
}
