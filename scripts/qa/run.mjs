// Run browser tests in Playwright with the QA config.
//
//   npm run qa -- tests/qa/voice.spec.mjs --grep "@voice"    a file, a tag, or both
//   npm run qa -- --list          name the tests, run none
//   npm run qa -- --list --json   the flows from flows.mjs: tags for tools, surfaces, hosts, backends
//                                 and devices, and the exact command for each
//
// Bare, it runs every test. What to pick: docs/browser-qa.md. Any other flag goes to Playwright
// unchanged; `npx playwright test --help` lists them.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { guardArgs } from "../args.mjs";
import { preflight, preflightError } from "../loop/preflight.mjs";
import { ROOT, CONFIG, buildListing } from "./flows.mjs";

guardArgs("qa", import.meta);
const args = process.argv.slice(2);
// The specs import the built page. A real run builds it when it starts the site, but a listing starts none.
const missing = args.includes("--list") ? preflight(ROOT, { needs: ["page"] }) : [];
if (missing.length) {
  console.error(preflightError(missing, "npm run qa -- --list").message);
  process.exit(1);
}
if (args.includes("--list") && args.includes("--json")) {
  try {
    const listing = await buildListing(args.filter(a => a !== "--list" && a !== "--json"));
    process.stdout.write(JSON.stringify(listing, null, 2) + "\n");
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
} else {
  const cli = join(ROOT, "node_modules/@playwright/test/cli.js");
  const child = spawn(process.execPath, [cli, "test", "--config=" + CONFIG, ...args], { cwd: ROOT, stdio: "inherit" });
  // Always as SIGINT: on any other signal Playwright ends and leaves its local server running.
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => child.kill("SIGINT"));
  child.on("exit", (code, signal) => process.exit(signal ? 1 : code ?? 1));
}
