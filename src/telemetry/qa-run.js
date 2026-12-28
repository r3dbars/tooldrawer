// A QA run id: a short random label a test runner sets once, so every event its
// synthetic traffic produces can be joined back to that run. Ten random base-36
// characters, optionally followed by one host suffix (fleet jobs). It is never a
// name, path or anything a person typed, and the collector accepts it only on
// audit-marked traffic. See docs/telemetry.md#qa-traffic-one-run-id-per-test-run.
export const QA_RUN_RE = /^[a-z0-9]{10}(?:-[a-z0-9]{2,16})?$/;
// A host suffix comes from a machine alias, lowercased with everything else removed.
export const QA_RUN_SUFFIX_RE = /^[a-z0-9]{2,16}$/;

export const validQaRun = value => typeof value === "string" && QA_RUN_RE.test(value);

// A registered audit connector may send the person to a separate browser.
// Copy only the explicit audit mark and a validated run, never the connector query.
export function handoffQuery(search) {
  if (!search) return "";
  const query = new URLSearchParams(search);
  if (query.get("td_probe") !== "audit") return "";
  const run = query.get("td_qa_run");
  return "?td_probe=audit" + (validQaRun(run) ? "&td_qa_run=" + run : "");
}

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

// A new random id. `suffix` names a fleet host and must already be a clean label.
export function newQaRun(suffix) {
  // 252 = 7 * 36: drop the biased tail so every character is uniform.
  let id = "";
  while (id.length < 10)
    for (const b of crypto.getRandomValues(new Uint8Array(16)))
      if (b < 252 && id.length < 10) id += ALPHABET[b % 36];
  return suffix === undefined ? id : withHost(id, suffix);
}

// One id per fleet job, then one per host: "<job id>-<host suffix>".
export function withHost(run, host) {
  const base = typeof run === "string" ? run.split("-")[0] : "";
  const suffix = String(host ?? "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16);
  if (!/^[a-z0-9]{10}$/.test(base) || !QA_RUN_SUFFIX_RE.test(suffix)) throw Error("Invalid QA run or host");
  return base + "-" + suffix;
}
