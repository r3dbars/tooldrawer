/**
 * Second independently authored workflow for the tool contract.
 * It does not import echo-bytes. It is not registered in LOCAL_TOOLS.
 */
import { TextDecoder } from "node:util";
import { readFile } from "node:fs/promises";
import { inputError } from "../../src/core/errors.mjs";
import {
  assertOutputPathAllowed,
  ensureReadableFile,
  hashFile,
  resolveOutputPath,
  writeOutputFile,
} from "../../src/core/io.mjs";
import { defineTool } from "../../src/core/tool-contract.mjs";

const inputProperties = {
  inputPath: {
    type: "string",
    minLength: 1,
    description: "Path to a local UTF-8 text file.",
  },
  outputPath: {
    type: "string",
    minLength: 1,
    description: "Destination JSON report (CLI: --out).",
  },
  minLines: {
    type: "integer",
    minimum: 0,
    maximum: 10_000,
    default: 0,
    description: "Fail when the file has fewer than this many lines (CLI: --min-lines).",
  },
  overwrite: {
    type: "boolean",
    default: false,
    description: "Replace outputPath if a file already exists there (CLI: --overwrite). Never replaces the input file.",
  },
  full: {
    type: "boolean",
    default: false,
    description: "Return the complete result (CLI: --full). By default a saved file returns a short receipt.",
  },
};

async function countAndSave({ inputPath, outputPath, minLines = 0, overwrite, signal }) {
  signal?.throwIfAborted();
  const input = await ensureReadableFile(inputPath);
  const dest = resolveOutputPath(input, outputPath, "json", "-lines");
  const path = await assertOutputPathAllowed(dest, { overwrite, inputPaths: [input] });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const text = decoder.decode(await readFile(input));
  const parts = text.split(/\r\n|\n|\r/);
  const lineCount = text.length === 0 ? 0 : parts.at(-1) === "" ? parts.length - 1 : parts.length;
  if (lineCount < minLines) {
    throw inputError(`This file has ${lineCount} lines.`, `Use a file with at least ${minLines} lines.`);
  }
  signal?.throwIfAborted();
  const body = `${JSON.stringify({ tool: "count-lines", inputPath: input, lineCount }, null, 2)}\n`;
  await writeOutputFile(path, body, { overwrite, inputPaths: [input], signal });
  const hashed = await hashFile(path, signal);
  return {
    tool: "count-lines",
    inputPath: input,
    path,
    outputPath: path,
    lineCount,
    bytes: hashed.bytes,
    sha256: hashed.sha256,
  };
}

export const countLines = defineTool({
  id: "count-lines",
  title: "Count Lines",
  summary: "Count the lines in a local text file and save a JSON report.",
  inputSummary: "A UTF-8 text file and an optional minimum line count.",
  outputSummary: "JSON with lineCount, path, bytes and SHA-256.",
  exampleCli: "tooldrawer count-lines notes.txt --min-lines 1 -o notes-lines.json --json",
  mcpEmptyInput: {
    status: "awaiting_input",
    completed: false,
    webUrl: "https://tooldrawer.app/count-lines",
  },
  jsonSchema: {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["inputPath"],
      properties: inputProperties,
    },
    output: {
      type: "object",
      properties: {
        tool: { type: "string", const: "count-lines" },
        inputPath: { type: "string" },
        path: { type: "string" },
        outputPath: { type: "string" },
        lineCount: { type: "integer", minimum: 0 },
        bytes: { type: "integer" },
        sha256: { type: "string" },
      },
      required: ["path", "bytes", "sha256", "lineCount"],
    },
  },
  composition: {
    accepts: [".txt"],
    produces: [".json"],
    purpose: "Count lines in a local text file and save a JSON report.",
    next: [],
  },
  receiptFields: { lineCount: "number" },
  run: countAndSave,
});
