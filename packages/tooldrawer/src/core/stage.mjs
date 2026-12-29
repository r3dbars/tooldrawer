// Which step a command is in, so a failed run's diagnostics row can name the
// step that failed (`stage`, an ERROR_STAGES label from the web app's
// src/telemetry/vocab.js; the repo's tests check that). Only a fixed label is
// kept, in memory, for the one command that is running. Nothing here reads or
// keeps arguments, paths or contents.
import { AsyncLocalStorage } from "node:async_hooks";

// Every stage this package can report. `run` is the command's own work when no
// narrower step is under way.
export const LOCAL_STAGES = Object.freeze([
  "model_fetch", "model_session", "model_infer", "input_read", "output", "run",
]);

// { holder, stage }: the command's holder and the step the code runs inside.
const scope = new AsyncLocalStorage();
// The innermost step each error came out of. Edit Video loads many models at
// once, so by the time one failure is reported another step may have finished.
const failedIn = new WeakMap();

// Track the steps of one command. `holder.stage` is the step under way.
export function trackStages(holder, run) {
  return scope.run({ holder }, run);
}

// Synchronous engines and browser jobs can confirm inference without an
// asynchronous model_infer step.
export function noteInference() {
  scope.getStore()?.holder.onInference?.();
}

// Run `fn` as `stage`. If it throws, the stage stays, so the failure names it;
// if it returns, the step around it is restored, whatever ran beside it.
export async function step(stage, fn) {
  const around = scope.getStore();
  if (!around || !LOCAL_STAGES.includes(stage)) return fn();
  const { holder } = around;
  if (stage === "model_infer") holder.onInference?.();
  holder.stage = stage;
  let out;
  try {
    out = await scope.run({ holder, stage }, fn);
  } catch (err) {
    if (err && typeof err === "object" && !failedIn.has(err)) failedIn.set(err, stage);
    holder.stage = failedStage(err) ?? stage;
    throw err;
  }
  holder.stage = around.stage;
  return out;
}

// The step an error came out of, or undefined if it was thrown outside one.
export const failedStage = (err) => failedIn.get(err);

// Record a step that ran in the MCP server's child process, or the one a
// caught error came out of.
export function noteStage(stage) {
  const holder = scope.getStore()?.holder;
  if (holder && LOCAL_STAGES.includes(stage)) holder.stage = stage;
}
