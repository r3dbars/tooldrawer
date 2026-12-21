// Local wrapper for the opt-in latency pass: a longer server start on a busy machine.
import base from "../playwright.config.mjs";
import { fileURLToPath } from "node:url";
export default { ...base, testDir: fileURLToPath(new URL(".", import.meta.url)), testIgnore: [],
  webServer: { ...base.webServer, timeout: 600_000 } };
