// Diagnostic events describe how the app behaved (errors, model loading stages, panel lifecycle,
// control taps). They are not steps of a run, so the run, hand-off and outcome reports skip them
// even when they carry a run ID, a tool and a surface. They have their own saved insights in
// scripts/telemetry-dashboard.mjs and scripts/app-health.mjs.
export const DIAGNOSTIC_EVENTS = Object.freeze(["td_error", "td_model_load", "td_panel", "td_control"]);
const SET = new Set(DIAGNOSTIC_EVENTS);
export const isDiagnostic = (event) => SET.has(event);
