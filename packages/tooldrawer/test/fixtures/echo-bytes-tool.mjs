// Synthetic first-party tool used only in contract tests. Not in LOCAL_TOOLS.
import { readFile } from "node:fs/promises";
import { defineTool } from "../../src/core/tool-contract.mjs";
import { assertOutputPathAllowed, ensureReadableFile, hashFile, resolveOutputPath, writeOutputFile } from "../../src/core/io.mjs";

const FULL = {
  type: "boolean",
  default: false,
  description: "Return every field (CLI: --full). By default a saved file returns a short receipt.",
};

export const echoBytes = defineTool({
  id: "echo-bytes",
  title: "Echo Bytes",
  model: "none",
  approxSize: "0 MB",
  summary: "Copy a local file and return a short receipt with its size and SHA-256.",
  inputSummary: "Any local file.",
  outputSummary: "A copy of the file plus path, bytes and SHA-256.",
  exampleCli: "tooldrawer echo-bytes note.txt -o copy.txt --json",
  mcpEmptyInput: { status: "awaiting_input", completed: false, webUrl: "https://tooldrawer.app/echo-bytes" },
  jsonSchema: {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["inputPath"],
      properties: {
        inputPath: { type: "string", minLength: 1, description: "Path to a local file." },
        outputPath: { type: "string", minLength: 1, description: "Destination path (CLI: --out)." },
        label: { type: "string", minLength: 1, maxLength: 32, description: "Short label stored in the receipt (CLI: --label)." },
        overwrite: {
          type: "boolean",
          default: false,
          description: "Replace outputPath if it exists (CLI: --overwrite). Never replaces the input file.",
        },
        full: FULL,
      },
    },
    output: {
      type: "object",
      properties: {
        tool: { type: "string", const: "echo-bytes" },
        inputPath: { type: "string" },
        path: { type: "string" },
        outputPath: { type: "string" },
        label: { type: "string" },
        copied: { type: "boolean" },
        bytes: { type: "integer" },
        sha256: { type: "string" },
      },
      required: ["path", "bytes", "sha256", "copied"],
    },
  },
  composition: {
    accepts: [".txt"],
    produces: [".txt"],
    purpose: "Copy a local text file and save the bytes beside it.",
    next: [{ tool: "speak", goal: "Read the copied text aloud in a clear preset voice." }],
  },
  receiptFields: { label: "string", copied: "boolean" },
  async run({ inputPath, outputPath, label, overwrite, signal }) {
    signal?.throwIfAborted();
    const input = await ensureReadableFile(inputPath);
    const dest = resolveOutputPath(input, outputPath, "txt", "-echo");
    const path = await assertOutputPathAllowed(dest, { overwrite, inputPaths: [input] });
    const data = await readFile(input);
    signal?.throwIfAborted();
    await writeOutputFile(path, data, { overwrite, inputPaths: [input], signal });
    const hashed = await hashFile(path, signal);
    return {
      tool: "echo-bytes",
      inputPath: input,
      path,
      outputPath: path,
      copied: true,
      bytes: hashed.bytes,
      sha256: hashed.sha256,
      ...(typeof label === "string" && { label }),
    };
  },
});
