// `npm run qa`: Playwright with the QA config. `--list --json` prints the flow listing from
// scripts/qa/flows.mjs instead (tags for tools, surfaces, hosts, backends and devices, plus the
// exact command for each flow). Every other argument goes to Playwright unchanged.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { ROOT, CONFIG, buildListing } from "./flows.mjs";

const args = process.argv.slice(2);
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
