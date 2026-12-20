// Start once in the hourly smoke process. Keep this environment local to its
// CLI and stdio children so unrelated suites never inherit this receipt ID.
import { newQaRun, qaRunHeaders, validQaRun } from "../loop/qa-run.mjs";

export function hourlyAudit(env = process.env) {
  if (env.TOOLDRAWER_DIAGNOSTICS !== "1" || env.DO_NOT_TRACK === "1") return null;
  const qa_run = newQaRun();
  return {
    qa_run,
    headers: qaRunHeaders(qa_run),
    childEnv: { QA_RUN: qa_run, TOOLDRAWER_QA_RUN: qa_run },
  };
}

// For the hourly runner's existing local-events shim on older installed CLIs.
// Only decorate its own diagnostics POST, never arbitrary child requests.
export function hourlyProbe(url, init, env = process.env) {
  if (url !== "https://tooldrawer.app/api/local-events" || init?.method !== "POST") return init;
  if (env.TOOLDRAWER_DIAGNOSTICS !== "1" || env.DO_NOT_TRACK === "1")
    throw Error("Hourly diagnostics disabled");
  if (!validQaRun(env.QA_RUN) || env.QA_RUN !== env.TOOLDRAWER_QA_RUN)
    throw Error("Missing or conflicting hourly QA run");
  const headers = new Headers(init.headers);
  for (const [name, value] of Object.entries(qaRunHeaders(env.QA_RUN))) {
    if (headers.has(name) && headers.get(name) !== value) throw Error("Conflicting hourly probe headers");
    headers.set(name, value);
  }
  return { ...init, headers, redirect: "error" };
}
