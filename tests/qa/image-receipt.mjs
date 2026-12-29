import { appendFile } from "node:fs/promises";

// A refused batch can be retried with the same IDs. Keep events captured
// between steps or before a failed assertion, even without a step label.
export async function writeImageReceipt(path, info, reports) {
  if (!path) return;
  const rows = [], refused = new Map();
  for (const { label, events, status } of reports) for (const e of events) {
    const row = JSON.stringify({ label: label ?? info.title.slice(0, 60), status: info.status,
      id: e.id, event: "td_" + e.event, action: e.action, tool: e.tool, visit: e.visit,
      basic: !!e.basic, surface: e.surface, ttfv_ms: e.ttfv_ms, model_id: e.model_id });
    if (status === 429 || status === 503) refused.set(e.id, row);
    else {
      refused.delete(e.id);
      rows.push(row);
    }
  }
  rows.push(...refused.values());
  if (rows.length) await appendFile(path, rows.join("\n") + "\n", { mode: 0o600 });
}
