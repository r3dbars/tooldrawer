import { setTimeout as delay } from "node:timers/promises";

// Count each HTTPS request started during the cold run exactly once. Keep
// failed attempts in the ledger even when a later fallback delivers a model.
export function trackTransfers(context) {
  const pending = new Set();
  const sizes = [];
  let failed = 0;
  function start(req) {
    if (new URL(req.url()).protocol === "https:") pending.add(req);
  }
  function finish(req) {
    if (!pending.delete(req)) return;
    sizes.push(Promise.resolve().then(() => req.sizes()).then(s => s.responseBodySize).catch(() => null));
  }
  function fail(req) {
    if (pending.delete(req)) failed++;
  }
  context.on("request", start);
  context.on("requestfinished", finish);
  context.on("requestfailed", fail);

  function detach() {
    context.off("request", start);
    context.off("requestfinished", finish);
    context.off("requestfailed", fail);
  }

  async function read(offline, wait = delay) {
    context.off("request", start);
    for (let i = 0; pending.size && i < 20; i++) await wait(50);
    // Freeze all three sets before awaiting sizes. Otherwise a late finish
    // can empty pending after Promise.all has already copied the old list.
    detach();
    const requests = sizes.length + failed + pending.size;
    let measuredBytes = 0, unavailable = 0;
    for (const n of await Promise.all(sizes)) {
      if (Number.isSafeInteger(n) && n >= 0) measuredBytes += n;
      else unavailable++;
    }
    const complete = !failed && !pending.size && !unavailable && (requests || offline);
    const result = { requests, coldBytes: complete ? measuredBytes : null };
    if (!complete) result.transferGaps = { failed, pending: pending.size, unavailable, measuredBytes };
    return result;
  }
  return { read, detach };
}

// A partial total is only a lower bound. It can prove a budget violation,
// but can never certify that a transfer stayed within budget.
export function checkTransferBudget(row, limit = 120e6) {
  const known = row.coldBytes ?? row.transferGaps?.measuredBytes;
  if (known > limit) throw Error("Unexpected cold transfer over " + limit / 1e6 + " MB");
}
