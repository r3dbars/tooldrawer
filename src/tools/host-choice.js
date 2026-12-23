// Which host a model's next download asks first. Delivery (delivery.js) can
// change hosts only before it hands a stream to the loader, so a connection
// that dies halfway fails the load. After two such failures in a row the next
// load asks the pinned source first. If that one dies too, the count starts
// over with our own copies. Kept in memory on the page, because a failed load
// ends its worker.
import { FALLBACK_REASONS } from "../telemetry/vocab.js";

export function hostChoice() {
  let drops = 0, reason;
  return {
    // Why to ask the pinned source first (a FALLBACK_REASONS label), or undefined.
    get backup() { return drops === 2 ? reason : undefined; },
    // `dropped` is what the worker's delivery put in stats.dropped, if anything.
    failed(dropped) {
      if (!FALLBACK_REASONS.includes(dropped)) return;
      reason = dropped;
      drops = (drops + 1) % 3;
    },
    loaded() { drops = 0; },
  };
}
