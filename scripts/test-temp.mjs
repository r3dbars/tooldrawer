// One temp folder for a whole test run, removed when the run ends. Many tests make folders and never
// remove them, and those add up to gigabytes. npm test and check:fast pass this to --test-global-setup.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let dir;
export function globalSetup() { dir = process.env.TMPDIR = mkdtempSync(join(tmpdir(), "td-test-")); }
// A process that a test started can still be writing for a moment, so this tries again.
export function globalTeardown() { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
