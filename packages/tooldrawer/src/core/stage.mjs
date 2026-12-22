// Which step a command is in, so a failed run's diagnostics row can name the
// step that failed (`stage`, an ERROR_STAGES label from the web app's
// src/telemetry/vocab.js; the repo's tests check that). Only a fixed label is
// kept, in memory, for the one command that is running. Nothing here reads or
// keeps arguments, paths or contents.
import { AsyncLocalStorage } from "node:async_hooks";

// Every stage this package can report. `run` is the command's own work when no
// narrower step is under way.
export const LOCAL_STAGES = Object.freeze([
  "model_fetch", "model_session", "model_infer", "input_read", "output", "network", "run",
]);

const scope = new AsyncLocalStorage();

// Track the steps of one command. `holder.stage` is the step under way.
export function trackStages(holder, run) {
  return scope.run(holder, run);
}

// Run `fn` as `stage`. If it throws, the stage stays, so the failure names it;
// if it returns, the step before it is restored.
export async function step(stage, fn) {
  const holder = scope.getStore();
  if (!holder || !LOCAL_STAGES.includes(stage)) return fn();
  const before = holder.stage;
  holder.stage = stage;
  const out = await fn();
  holder.stage = before;
  return out;
}

// Record a step that ran in the MCP server's child process.
export function noteStage(stage) {
  const holder = scope.getStore();
  if (holder && LOCAL_STAGES.includes(stage)) holder.stage = stage;
}
