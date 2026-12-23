// Shared helpers for unit tests. Not a test file itself, so `npm test`
// (tests/*.test.mjs) does not run it directly.
import { readFileSync } from "node:fs";
import { setImmediate as nextTurn } from "node:timers/promises";

export const REPO = new URL("../", import.meta.url);

/** Text of a file, by path from the repository root. */
export const read = (path) => readFileSync(new URL(path, REPO), "utf8");

/** Parsed JSON of a file, by path from the repository root. */
export const readJson = (path) => JSON.parse(read(path));

const CONTEXT = 80;
const MAX_LINE = 2 * CONTEXT;

function clip(line, at = 0) {
  if (line.length <= MAX_LINE) return line;
  const start = Math.max(0, at - CONTEXT);
  const end = Math.min(line.length, at + CONTEXT);
  return (start ? "…" : "") + line.slice(start, end) + (end < line.length ? "…" : "");
}

/**
 * A readable line diff of two texts: "  " for kept lines, "- " for removed and
 * "+ " for added ones. Long lines (JSON replies are one line) are cut to a
 * window around the first character that differs from the paired line.
 */
export function lineDiff(before, after) {
  const a = before.split("\n"), b = after.split("\n");
  // Longest common subsequence table, filled from the end.
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push("  " + clip(a[i]));
      i++, j++;
      continue;
    }
    // Collect one changed run, up to the next kept line.
    const removed = [], added = [];
    while ((i < a.length || j < b.length) && !(i < a.length && j < b.length && a[i] === b[j])) {
      if (j >= b.length || (i < a.length && lcs[i + 1][j] >= lcs[i][j + 1])) removed.push(a[i++]);
      else added.push(b[j++]);
    }
    for (let k = 0; k < Math.max(removed.length, added.length); k++) {
      const old = removed[k], next = added[k];
      let at = 0;
      if (old !== undefined && next !== undefined) while (at < old.length && old[at] === next[at]) at++;
      if (old !== undefined) out.push("- " + clip(old, at));
      if (next !== undefined) out.push("+ " + clip(next, at));
    }
  }
  return out.join("\n");
}

/**
 * Runs the work on a mock clock. Resolves to its outcome and the milliseconds it
 * took. `each`, if given, gets the time before every step.
 */
export async function clock(t, work, each) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const hashes = t.mock.method(crypto.subtle, "digest");
  let outcome, waited = 0, checked = 0;
  try {
    work().then(value => { outcome = { value }; }, error => { outcome = { error }; });
    for (; waited <= 120000; waited += 100) {
      // Only network waits advance the clock. A real digest can take any
      // number of event loop turns, and its result can start another digest.
      await nextTurn();
      while (checked < hashes.mock.callCount()) {
        await hashes.mock.calls[checked++].result;
        await nextTurn();
      }
      if (outcome) break;
      each?.(waited);
      t.mock.timers.tick(100);
    }
  } finally {
    hashes.mock.restore();
    t.mock.timers.reset();
  }
  if (!outcome) throw Error("still waiting");
  return { ...outcome, waited };
}

/** Named text records as "### <name>\n<text>" blocks, as MCP_SNAPSHOT_DUMP writes them. */
export const formatDump = (entries) => Object.entries(entries).map(([k, v]) => "### " + k + "\n" + v).join("\n\n");

/** Reads formatDump output back into { name: text }. */
export function parseDump(text) {
  const out = {};
  for (const block of ("\n\n" + text).split(/\n\n### /).slice(1)) {
    const end = block.indexOf("\n");
    out[end < 0 ? block : block.slice(0, end)] = end < 0 ? "" : block.slice(end + 1);
  }
  return out;
}
