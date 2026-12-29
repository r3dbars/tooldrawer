// Only commands that can run jobs need progress, receipts and model diagnostics.
import { formatBytes } from "./core/io.mjs";

export { formatBytes };
export { ensureReadableFile } from "./core/io.mjs";
export { deliveryFields, measure, noteFailure, reportStopped, trackDelivery } from "./core/diagnostics.mjs";
export { receiptFor, batchItemReceipt, withoutBytes } from "./core/receipt.mjs";

export function createProgressLogger(logErr, quiet) {
  if (quiet) return undefined;
  let lastStage = null;
  let lastStepBucket = -1;
  const downloadBuckets = new Map();

  return (event) => {
    if (!event) return;
    if (typeof event === "string") {
      logErr(event);
      return;
    }

    if (typeof event.modelKey === "string" && typeof event.fileName === "string") {
      const loaded = Number(event.loaded ?? 0);
      const total = Number(event.total ?? 0);
      const key = `${event.modelKey}/${event.fileName}`;
      const pct = total > 0 ? Math.min(100, Math.floor((loaded / total) * 100)) : 0;
      const bucket = pct === 100 ? 4 : Math.floor(pct / 25);
      if (downloadBuckets.get(key) === bucket && pct < 100) return;
      downloadBuckets.set(key, bucket);
      const sizeText =
        total > 0 ? `${formatBytes(loaded)} / ${formatBytes(total)} (${pct}%)` : formatBytes(loaded);
      logErr(`[download] ${key}: ${sizeText}`);
      return;
    }

    const stage = event.stage ?? "progress";
    const message = event.message ?? stage;
    const progress = typeof event.progress === "number" && Number.isFinite(event.progress)
      ? Math.max(0, Math.min(1, event.progress))
      : null;

    if (progress === null) {
      if (stage !== lastStage) {
        lastStage = stage;
        logErr(`[${stage}] ${message}`);
      }
      return;
    }

    const pct = Math.round(progress * 100);
    const bucket = pct === 100 ? 5 : Math.floor(pct / 20);
    if (stage === lastStage && bucket === lastStepBucket) return;
    lastStage = stage;
    lastStepBucket = bucket;
    logErr(`[${stage}] ${message} (${pct}%)`);
  };
}
