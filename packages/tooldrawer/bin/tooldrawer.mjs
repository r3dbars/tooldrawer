#!/usr/bin/env node
import { EXIT_CODES, serializeError, unsupportedError } from "../src/core/errors.mjs";
import { MIN_NODE, compareVersions } from "../src/version.mjs";

// Older Node versions cannot parse cli.mjs, so check before loading it.
if (compareVersions(process.versions.node, MIN_NODE) < 0) {
  const error = unsupportedError(
    `ToolDrawer needs Node.js ${MIN_NODE} or newer. This is Node.js ${process.versions.node}.`,
    "Install a current Node.js from https://nodejs.org, then try again.",
  );
  if (process.argv.includes("--json")) console.log(JSON.stringify(serializeError(error)));
  else console.error(`Error: ${error.message}\nHint: ${error.hint}`);
  process.exitCode = EXIT_CODES.UNSUPPORTED;
} else {
  const { runCli } = await import("../src/cli.mjs");
  const { releaseModelLocks } = await import("../src/core/model-lock.mjs");
  // Let the next run start its download at once if this one is stopped.
  process.once("exit", releaseModelLocks);
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
      releaseModelLocks();
      process.kill(process.pid, signal);
    });
  }
  // Whoever reads the output can stop early, as in `2>&1 | head`. The job still has to finish and save.
  for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", (err) => {
      if (err.code !== "EPIPE") throw err;
    });
  }
  const code = await runCli(process.argv.slice(2));
  if (typeof code === "number" && code !== 0) {
    process.exitCode = code;
  }
}
