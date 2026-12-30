import { randomUUID } from "node:crypto";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MANIFEST_NAME, runBatch } from "./core/batch.mjs";
import { batchError, serializeError } from "./core/errors.mjs";
import { localPath } from "./core/io.mjs";
import { withoutBytes } from "./core/receipt.mjs";

// A manifest path can be reused. A link must identify just one result list.
function forgetList(indexes, manifestUri) {
  for (const [uri, entry] of indexes) {
    if (entry.manifestUri === manifestUri) indexes.delete(uri);
  }
}

export async function runBatchCall(args, { jobs, batchIndexes, signal, onProgress }) {
  if (args.dryRun) {
    // A preview needs no inference process or file resource, even on failure.
    const result = await runBatch({ ...args, signal });
    const structuredContent = { tool: "run_batch", ...result };
    return { structuredContent, content: [{ type: "text", text: JSON.stringify(structuredContent) }] };
  }
  const uri = pathToFileURL(join(localPath(args.outputDir), MANIFEST_NAME)).href;
  const result = await jobs.run("batch", { ...args, includeOutputIndex: true }, {
    signal,
    onProgress(event) {
      // Each step announces itself before it can replace an unfinished
      // result. A stopped job may never send a new index. A refused
      // plan starts no steps and leaves the previous list valid.
      if (event.batch) forgetList(batchIndexes, uri);
      onProgress(event);
    },
  });
  return batchReply(result, batchIndexes);
}

// Counts, paths and the next step. The manifest on disk has one entry per file.
function batchReply({ ok, total, succeeded, failed, skipped, pending, manifestPath, outputDir, omitted, warning, firstFailure, outputIndex }, indexes) {
  const { error } = ok ? {} : serializeError(batchError({ total, failed, succeeded, manifestPath, firstFailure }));
  const structured = withoutBytes({
    tool: "run_batch", ok, total, succeeded, failed, skipped, ...(pending ? { pending } : {}),
    manifestPath, outputDir, omitted, warning, firstFailure, error,
  });
  const content = [{ type: "text", text: JSON.stringify(structured) }];
  if (manifestPath) {
    const manifestUri = pathToFileURL(resolve(manifestPath)).href;
    const uri = outputIndex ? `tooldrawer://batch/${randomUUID()}` : manifestUri;
    // Only this session can read its last four result lists.
    forgetList(indexes, manifestUri);
    if (outputIndex) {
      if (indexes.size >= 4) indexes.delete(indexes.keys().next().value);
      indexes.set(uri, { manifestUri, text: outputIndex });
    }
    const description = outputIndex
      ? "Read this resource for saved output paths. Verify sizes and hashes before reuse. The full manifest is on disk."
      : "This result list is too large for MCP. Read the manifest on disk.";
    content.push({ type: "resource_link", uri, name: basename(manifestPath), mimeType: "application/json", description });
  }
  // Some files done is a result with ok: false. None done is a failed call.
  return { structuredContent: structured, content, ...(failed > 0 && !succeeded && !skipped && { isError: true }) };
}
