// Only commands that can run jobs need progress, receipts and model diagnostics.
import { formatBytes } from "./core/io.mjs";

export { formatBytes };
export { foundMusic } from "./core/found-music.mjs";
export { ensureReadableFile } from "./core/io.mjs";
export { deliveryFields, measure, noteFailure, reportStopped, trackDelivery } from "./core/diagnostics.mjs";
export { receiptFor, batchItemReceipt, withoutBytes } from "./core/receipt.mjs";

// One line for everything a tool downloads: how much of the whole has arrived.
// Files are named first where a tool knows them, so the total is right from the
// start. Once all have arrived, another file starts a new line.
function downloadLine(logErr) {
  const files = new Map();
  let shown = -1, shownAt = 0;
  const add = (key, loaded, total) => {
    if (!files.has(key) && [...files.values()].every((file) => file.loaded >= file.total)) {
      files.clear();
      shown = -1;
    }
    files.set(key, { loaded, total });
  };
  return {
    expect(list) {
      for (const { modelKey, fileName, total } of list) {
        const key = `${modelKey}/${fileName}`;
        if (!files.has(key)) add(key, 0, total);
      }
    },
    arrived({ modelKey, fileName, stage, loaded, total }) {
      add(fileName ? `${modelKey}/${fileName}` : stage, loaded, total > 0 ? total : loaded);
      const sum = (field) => [...files.values()].reduce((n, file) => n + file[field], 0);
      const have = sum("loaded"), all = sum("total");
      const percent = all > 0 ? Math.min(100, Math.floor(have / all * 100)) : 0;
      const tenth = Math.floor(percent / 10);
      if (tenth <= shown || (percent < 100 && shown >= 0 && performance.now() - shownAt < 1000)) return;
      shown = tenth;
      shownAt = performance.now();
      logErr(`Downloading the model, first use only: ${sizeOf(have, all)} (${percent}%)`);
    },
  };
}

// "7 of 28 MB", both in the unit of the whole.
function sizeOf(have, all) {
  const [unit, name] = all < 2 ** 20 ? [2 ** 10, "KB"] : all < 2 ** 30 ? [2 ** 20, "MB"] : [2 ** 30, "GB"];
  const digits = all / unit < 10 ? 1 : 0;
  return `${(have / unit).toFixed(digits)} of ${(all / unit).toFixed(digits)} ${name}`;
}

// A step of a batch says it has started. Its percent lines wait this long, so a
// folder of short files is one line per file and step.
const BATCH_QUIET_MS = 4000;

export function createProgressLogger(logErr, quiet) {
  if (quiet) return undefined;
  let batchStep = null;
  let batchStepAt = 0;
  let lastStage = null;
  let lastStepBucket = -1;
  const downloads = downloadLine(logErr);

  return (event) => {
    if (!event) return;
    if (typeof event === "string") {
      logErr(event);
      return;
    }

    if (Array.isArray(event.downloads)) return downloads.expect(event.downloads);
    if (Number.isFinite(event.loaded)) return downloads.arrived(event);

    if (event.batch) {
      const current = `${event.batch.item}/${event.batch.step}`;
      if (batchStep !== current) {
        batchStep = current;
        batchStepAt = performance.now();
        logErr(event.message ?? event.batch.tool);
        return;
      }
      if (performance.now() - batchStepAt < BATCH_QUIET_MS) return;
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
