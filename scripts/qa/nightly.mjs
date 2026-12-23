// Local browser journeys for the current catalog, run on a schedule (docs/browser-qa.md).
//
//   node scripts/qa/nightly.mjs [--list]    run them, or name them and run none
//
// Any other flag goes to Playwright unchanged.
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { spawnSync } from "node:child_process";
import { guardArgs } from "../args.mjs";
import { TAG } from "./required.mjs";

guardArgs(null, import.meta);
const tools = TOOLS_CATALOG.filter(tool => tool.status === "live").map(({ id }) => id).join("|");
const scenarios = [
  TAG + "\\b", // one real job per tool on the website and in a chat panel
  `@e2e (?:@mcp )?@(?:${tools})\\b`,
  "@audio-controls\\b",
  "@host-output @transcribe",
  "@first-result simulated .* opens Transcribe",
  "@telemetry @transcribe\\b",
  "@e2e @telemetry @mcp",
  "@e2e simulated card: browser handoff",
  "@e2e @connectors @voice",
  "@e2e website: connector instructions",
  "@e2e website: setup links and recovering",
  "@e2e website: recover from an unreadable paste",
  "@site @atelier the catalog",
  "@site @atelier /",
];
const result = spawnSync("node_modules/.bin/playwright", [
  "test", "--config=tests/qa/playwright.config.mjs",
  "--grep", scenarios.join("|"), "--workers=2", ...process.argv.slice(2),
], { stdio: "inherit", env: { ...process.env, TD_QA_MATRIX: "1" } });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
