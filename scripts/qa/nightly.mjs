// Local browser journeys for the current catalog. Keep the retired tools' specs
// available for historical builds without scheduling them on the five-tool site.
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { spawnSync } from "node:child_process";

const tools = TOOLS_CATALOG.filter(tool => tool.status === "live").map(({ id }) => id).join("|");
const scenarios = [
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
  "(e2e-(audio|images|shell-app|shell-controls|shell-more|shell-panel|video)|audio-controls|embedded|telemetry-basic|atelier-tools)\\.spec\\.mjs$",
  "--grep", scenarios.join("|"), "--workers=2", ...process.argv.slice(2),
], { stdio: "inherit", env: { ...process.env, TD_QA_MATRIX: "1" } });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
