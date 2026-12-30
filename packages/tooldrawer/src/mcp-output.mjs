import { stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ToolError } from "./core/errors.mjs";
import { step } from "./core/stage.mjs";
import { hashFile } from "./core/io.mjs";
import { receiptFor, withoutBytes } from "./core/receipt.mjs";

export function throwUnavailableOutput(err) {
  throw new ToolError("The saved file is missing or inaccessible.", {
    code: err?.code,
    hint: "Check the output folder, then try again with a new filename.",
  });
}

export function outputChanged() {
  throw new ToolError("The saved file changed before it could be returned.", {
    code: "output_changed",
    hint: "Check the output folder, then try again with a new filename.",
  });
}

// Even a file with a known size can disappear between the worker finishing and the reply.
export async function pushLocalFileLink(content, filePath, mimeType, { bytes, sha256, signal }) {
  if (typeof filePath !== "string" || !filePath) return;
  const abs = resolve(filePath);
  await step("output", async () => {
    signal?.throwIfAborted();
    const file = await stat(abs).catch(throwUnavailableOutput);
    if (!file.isFile()) throwUnavailableOutput();
    if (typeof bytes === "number" && file.size !== bytes) outputChanged();
    // A new hard link or permission change also updates ctime. Require a stable read.
    let ctime = file.ctimeMs;
    for (let left = sha256 ? 3 : 0; left; left--) {
      signal?.throwIfAborted();
      const digest = await hashFile(abs, signal).catch(err => {
        signal?.throwIfAborted();
        throwUnavailableOutput(err);
      });
      if (digest.sha256 !== sha256) outputChanged();
      const current = await stat(abs).catch(throwUnavailableOutput);
      if (file.dev !== current.dev || file.ino !== current.ino || file.size !== current.size) outputChanged();
      if (ctime === current.ctimeMs) break;
      if (left === 1) outputChanged();
      ctime = current.ctimeMs;
    }
    signal?.throwIfAborted();
    content.push({
      type: "resource_link",
      uri: pathToFileURL(abs).href,
      name: basename(abs),
      mimeType,
      size: file.size,
    });
  });
}

// A saved file is answered with a short receipt, so an agent never has to read a
// transcript to keep one. Nothing saved, or full: true, returns the whole result.
// `more` holds fields the short receipt leaves out but nobody should miss.
export async function toolReply(cliName, rawResult, mimeType, { full = false, size: knownSize, more, signal } = {}) {
  const whole = withoutBytes(rawResult);
  if (typeof whole.outputPath === "string") whole.path ??= whole.outputPath;
  const rawPath = typeof whole.path === "string" && whole.path ? whole.path : null;
  const structured = { ...(rawPath && !full ? receiptFor(cliName, whole) : whole), ...more };

  const content = [{ type: "text", text: JSON.stringify(structured) }];
  await pushLocalFileLink(content, rawPath, mimeType, {
    bytes: knownSize ?? whole.bytes,
    sha256: whole.sha256,
    signal,
  });
  return { structuredContent: structured, content };
}
