// One temp folder for a whole test run, removed when the run ends. Many tests make folders and never
// remove them, and those add up to gigabytes. npm test and check:fast pass this to --test-global-setup.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let dir;
export function globalSetup() { dir = process.env.TMPDIR = mkdtempSync(join(tmpdir(), "td-test-")); }
// A process that a test started can still be writing for a moment, so this tries again. An error here would
// fail a run in which every test passed, and node would not print it.
export function globalTeardown() {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
  catch (error) { console.error(`Could not remove this run's temp folder (${error.code}). Delete it by hand: ${dir}`); }
}
