import { isMainThread } from "node:worker_threads";

// ORT can queue device reports even offline, independently of ToolDrawer.
process.env.ORT_DISABLE_TELEMETRY = "1";

// A library caller's worker normally has a private copy of process.env.
// Check the OS environment in memory before allowing native code to load.
if (!isMainThread && process.report.getReport().environmentVariables?.ORT_DISABLE_TELEMETRY !== "1") {
  throw new Error("Set ORT_DISABLE_TELEMETRY=1 in the parent process before starting a ToolDrawer worker.");
}
