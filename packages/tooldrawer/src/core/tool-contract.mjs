// First-party public JavaScript API for a local tool. Declare a catalog-shaped
// spec with defineTool, map CLI flags and MCP input from its JSON Schema, and
// runDeclaredTool applies the same validation, AbortSignal, receipt privacy
// and saved-file checks as the shipped commands. inspectRegisteredTools verifies
// every LOCAL_TOOLS entry. This is not a third-party plugin loader.

import { readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LOCAL_TOOLS } from "../catalog.mjs";
import { LOAD } from "./batch-execute.mjs";
import { compositionFor } from "./composition.mjs";
import { inputError } from "./errors.mjs";
import { hashFile } from "./io.mjs";
import { assertJson } from "./json-schema.mjs";
import { receiptFor, withoutBytes } from "./receipt.mjs";

export { withoutBytes };
export { validateJson, assertJson } from "./json-schema.mjs";

const KEBAB = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const POSITIONAL = new Set(["text", "inputPath", "inputs"]);
const CLI_HIDDEN = new Set(["takeId"]);
const WRAPPER = new Set(["full", "offline", "overwrite"]);
const SAVED = ["path", "bytes", "sha256"];
const CATALOG_FIELDS = [
  "id", "cliName", "mcpName", "mcpEmptyInput", "title", "model", "approxSize",
  "summary", "inputSummary", "outputSummary", "exampleCli", "jsonSchema",
];
const SECRET = "marmalade";
const TOOLS_DIR = fileURLToPath(new URL("../tools/", import.meta.url));
const ADD_CAPTIONS_FILE = "edit-video.mjs";

const kebabName = (key) => key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
const snakeName = (cliName) => cliName.replaceAll("-", "_");
const inputSchemaOf = (tool) => tool?.jsonSchema?.input;
const outputSchemaOf = (tool) => tool?.jsonSchema?.output;
const inputSummaryOf = (tool) => tool.inputSummary ?? tool.input;
const outputSummaryOf = (tool) => tool.outputSummary ?? tool.output;
const nonempty = (value) => typeof value === "string" && value.trim().length > 0;
const toolSourceFile = (cliName) => join(TOOLS_DIR, cliName === "add-captions" ? ADD_CAPTIONS_FILE : `${cliName}.mjs`);

function freezeDeep(value) {
  if (!value || typeof value !== "object") return value;
  Object.freeze(value);
  for (const item of Object.values(value)) freezeDeep(item);
  return value;
}

function parseCliNumber(raw, flagName, field) {
  if (raw === undefined) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) throw inputError(`${flagName} requires a numeric value.`);
  const num = Number(trimmed);
  if (!Number.isFinite(num)) throw inputError(`${flagName} must be a valid number.`);
  if (field.type === "integer" && !Number.isInteger(num)) throw inputError(`${flagName} must be an integer.`);
  const min = field.minimum ?? -Infinity;
  const max = field.maximum ?? Infinity;
  if (num < min || num > max) {
    const range = Number.isFinite(min) && Number.isFinite(max)
      ? `between ${min} and ${max}`
      : Number.isFinite(min) ? `>= ${min}` : `<= ${max}`;
    throw inputError(`${flagName} must be ${range}.`);
  }
  if (field.exclusiveMinimum !== undefined && num <= field.exclusiveMinimum) {
    throw inputError(`${flagName} must be > ${field.exclusiveMinimum}.`);
  }
  if (field.exclusiveMaximum !== undefined && num >= field.exclusiveMaximum) {
    throw inputError(`${flagName} must be < ${field.exclusiveMaximum}.`);
  }
  return num;
}

function optionName(flag) {
  return flag.startsWith("--") ? flag.slice(2) : flag;
}

function issue(issues, check, ok, message) {
  if (!ok) issues.push({ check, message });
}

function receiptFromFields(cliName, rawResult, extraFields) {
  const path = rawResult?.path ?? rawResult?.outputPath;
  if (typeof path !== "string" || !path) throw new TypeError(`No saved file in the ${cliName} result.`);
  const receipt = { tool: cliName, path, outputPath: path };
  for (const [key, type] of Object.entries({ inputPath: "string", bytes: "number", sha256: "string", ...extraFields })) {
    if (typeof rawResult[key] === type) receipt[key] = rawResult[key];
  }
  return receipt;
}

function hasShippedReceipt(cliName) {
  try {
    receiptFor(cliName, { path: "/out/a" });
    return true;
  } catch (err) {
    if (err instanceof TypeError && String(err.message).startsWith("No receipt for tool")) return false;
    throw err;
  }
}

/** The CLI flag for a catalog key, matching test/options.test.mjs. */
export function cliFlagName(key, field = {}) {
  return /\(CLI: (--[a-z-]+)/.exec(field.description ?? "")?.[1] ?? `--${kebabName(key)}`;
}

/**
 * parseArgs options for a catalog input schema, plus the shared --json / --quiet / --help flags.
 * Positionals (text, inputPath, inputs) and MCP-only takeId are not flags.
 */
export function cliOptionsFromSchema(inputSchema) {
  const properties = inputSchema?.properties ?? {};
  const options = {
    json: { type: "boolean" },
    quiet: { type: "boolean", short: "q" },
    help: { type: "boolean", short: "h" },
  };
  const numberFlags = {};
  if (properties.outputPath) {
    options.out = { type: "string", short: "o" };
    if (/--output\b/.test(properties.outputPath.description ?? "")) options.output = { type: "string" };
  }
  for (const [key, field] of Object.entries(properties)) {
    if (POSITIONAL.has(key) || CLI_HIDDEN.has(key) || key === "outputPath") continue;
    const name = optionName(cliFlagName(key, field));
    if (field.type === "boolean") options[name] = { type: "boolean" };
    else if (field.type === "array") options[name] = { type: "string", multiple: true };
    else if (field.type === "integer" || field.type === "number") {
      options[name] = { type: "string" };
      numberFlags[name] = field;
    } else options[name] = { type: "string" };
  }
  const positionals = ["text", "inputPath", "inputs"].filter((key) => Object.hasOwn(properties, key));
  return { options, positionals, numberFlags };
}

/** Map parseArgs values back to catalog keys. */
export function argsFromCli(inputSchema, { values = {}, positionals = [] } = {}) {
  const properties = inputSchema?.properties ?? {};
  const args = {};
  if (properties.inputPath && positionals[0]) args.inputPath = positionals[0];
  else if (properties.text && positionals[0]) args.text = positionals[0];
  if (properties.inputs && positionals.length) args.inputs = positionals;
  if (properties.outputPath) {
    const dest = values.out ?? values.output;
    if (dest !== undefined) args.outputPath = dest;
  }
  for (const [key, field] of Object.entries(properties)) {
    if (POSITIONAL.has(key) || CLI_HIDDEN.has(key) || key === "outputPath") continue;
    const name = optionName(cliFlagName(key, field));
    const raw = values[name];
    if (raw === undefined) continue;
    if (field.type === "boolean") args[key] = Boolean(raw);
    else if (field.type === "integer" || field.type === "number") args[key] = parseCliNumber(raw, `--${name}`, field);
    else if (field.type === "array") args[key] = Array.isArray(raw) ? raw : [raw];
    else args[key] = raw;
  }
  return args;
}

/** MCP input is the catalog schema with every field optional, including inputPath. */
export function mcpInputFromSchema(inputSchema) {
  const mapped = structuredClone(inputSchema ?? { type: "object", properties: {} });
  mapped.required = [];
  mapped.additionalProperties = false;
  return mapped;
}

export function isEmptyMcpInput(args) {
  if (!args || typeof args !== "object") return true;
  return Object.entries(args).every(([, value]) => value === undefined || value === null || value === "");
}

export function validateToolArgs(inputSchema, args, { source = "cli" } = {}) {
  const given = Object.fromEntries(Object.entries(args ?? {}).filter(([, value]) => value !== undefined));
  const schema = source === "mcp" ? mcpInputFromSchema(inputSchema) : inputSchema;
  return assertJson(schema, given);
}

export function declaredReceipt(tool, result) {
  if (hasShippedReceipt(tool.cliName)) return receiptFor(tool.cliName, result);
  return receiptFromFields(tool.cliName, result, tool.receiptFields ?? {});
}

export function publicToolResult(tool, result, { full = false } = {}) {
  const path = result?.path ?? result?.outputPath;
  if (path && !full) return declaredReceipt(tool, result);
  const cleaned = withoutBytes(result);
  return { ...cleaned, ...(path && { path, outputPath: path }) };
}

export async function verifyToolOutput(tool, result, { signal } = {}) {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw inputError("The tool did not return a result object.");
  }
  const schema = outputSchemaOf(tool) ?? {};
  const expectedTool = schema.properties?.tool?.const;
  if (expectedTool && result.tool !== expectedTool) {
    throw inputError(`The result is not from ${expectedTool}.`);
  }
  for (const key of schema.required ?? []) {
    if (!Object.hasOwn(result, key) || result[key] === undefined) {
      throw inputError(`The ${tool.cliName} result is missing ${key}.`);
    }
  }
  const path = typeof result.path === "string" ? result.path
    : typeof result.outputPath === "string" ? result.outputPath : null;
  if (!path) return result;
  let info;
  try {
    info = await stat(path);
  } catch {
    throw inputError("The saved file is missing.", "The tool reported a path that is not a readable file.");
  }
  if (!info.isFile()) throw inputError("The saved path is not a file.");
  if (typeof result.bytes === "number" && result.bytes !== info.size) {
    throw inputError("The saved file size does not match the result.");
  }
  if (typeof result.sha256 === "string") {
    const hashed = await hashFile(path, signal);
    if (hashed.sha256 !== result.sha256) {
      throw inputError("The saved file hash does not match the result.");
    }
  }
  return result;
}

export async function runDeclaredTool(tool, args, { signal, onProgress, full, source = "cli" } = {}) {
  signal?.throwIfAborted();
  const { full: askedFull, takeId: _takeId, ...rest } = args ?? {};
  const validated = validateToolArgs(inputSchemaOf(tool), rest, { source });
  signal?.throwIfAborted();
  const result = await tool.run({ ...validated, signal, onProgress });
  signal?.throwIfAborted();
  await verifyToolOutput(tool, result, { signal });
  signal?.throwIfAborted();
  return publicToolResult(tool, result, { full: Boolean(full ?? askedFull) });
}

export function assertToolContract(tool, { requireRun = false } = {}) {
  if (!tool || typeof tool !== "object") throw new TypeError("A tool spec is required.");
  if (!KEBAB.test(tool.id ?? "") || tool.id !== tool.cliName) {
    throw new TypeError("id and cliName must be the same kebab-case name.");
  }
  if (tool.mcpName !== snakeName(tool.cliName) && tool.mcpName !== tool.cliName) {
    throw new TypeError(`mcpName must be ${snakeName(tool.cliName)}.`);
  }
  for (const key of ["title", "model", "approxSize", "summary", "exampleCli"]) {
    if (!nonempty(tool[key])) throw new TypeError(`${key} is required.`);
  }
  if (!nonempty(inputSummaryOf(tool)) || !nonempty(outputSummaryOf(tool))) {
    throw new TypeError("inputSummary and outputSummary are required.");
  }
  const empty = tool.mcpEmptyInput;
  if (!empty || empty.status !== "awaiting_input" || empty.completed !== false) {
    throw new TypeError("mcpEmptyInput must be awaiting_input with completed: false.");
  }
  if (typeof empty.webUrl !== "string" || !empty.webUrl.startsWith("https://tooldrawer.app/")) {
    throw new TypeError("mcpEmptyInput.webUrl must be a tooldrawer.app page.");
  }
  const input = inputSchemaOf(tool);
  const output = outputSchemaOf(tool);
  if (input?.type !== "object" || input.additionalProperties !== false) {
    throw new TypeError("jsonSchema.input must be an object with additionalProperties: false.");
  }
  if (output?.type !== "object" || !output.properties) {
    throw new TypeError("jsonSchema.output must be an object schema.");
  }
  for (const [key, field] of Object.entries(input.properties ?? {})) {
    if (!nonempty(field.description)) throw new TypeError(`Describe ${key} in jsonSchema.input.`);
  }
  if (!Object.hasOwn(input.properties ?? {}, "full")) {
    throw new TypeError("jsonSchema.input must include full.");
  }
  if (Object.hasOwn(input.properties ?? {}, "outputPath") && !Object.hasOwn(input.properties, "overwrite")) {
    throw new TypeError("A tool with outputPath must include overwrite.");
  }
  for (const key of SAVED) {
    if (!Object.hasOwn(output.properties, key)) throw new TypeError(`jsonSchema.output must include ${key}.`);
  }
  if (tool.composition) {
    const { accepts, produces, purpose, next } = tool.composition;
    if (!Array.isArray(accepts) || !Array.isArray(produces) || !Array.isArray(next) || !nonempty(purpose)) {
      throw new TypeError("composition needs accepts, produces, purpose and next.");
    }
  }
  if (requireRun && typeof tool.run !== "function") throw new TypeError("run must be a function.");
  return tool;
}

/**
 * Declare a catalog-shaped first-party tool. Returns a frozen object with the
 * same fields LOCAL_TOOLS uses, plus run. Does not register it.
 */
export function defineTool(spec) {
  if (!spec || typeof spec !== "object") throw new TypeError("defineTool needs a spec object.");
  const cliName = spec.cliName ?? spec.id;
  const tool = {
    id: spec.id,
    cliName,
    mcpName: spec.mcpName ?? snakeName(cliName),
    mcpEmptyInput: spec.mcpEmptyInput,
    title: spec.title,
    model: spec.model ?? "none",
    approxSize: spec.approxSize ?? "0 MB",
    summary: spec.summary,
    inputSummary: spec.inputSummary ?? spec.input,
    outputSummary: spec.outputSummary ?? spec.output,
    exampleCli: spec.exampleCli ?? `tooldrawer ${cliName} --help`,
    jsonSchema: structuredClone(spec.jsonSchema),
    ...(spec.composition && { composition: structuredClone(spec.composition) }),
    ...(spec.receiptFields && { receiptFields: { ...spec.receiptFields } }),
    run: spec.run,
  };
  assertToolContract(tool, { requireRun: true });
  if (Object.hasOwn(outputSchemaOf(tool).properties, "path") && !tool.receiptFields) {
    throw new TypeError("receiptFields is required when the tool saves a file.");
  }
  return freezeDeep(tool);
}

function inspectOne(tool) {
  const issues = [];
  const name = tool.cliName ?? tool.id ?? "unknown";
  try {
    assertToolContract(tool, { requireRun: false });
    issue(issues, "metadata", true);
  } catch (err) {
    issue(issues, "metadata", false, err.message);
  }

  const input = inputSchemaOf(tool) ?? { properties: {} };
  for (const [key, field] of Object.entries(input.properties ?? {})) {
    if (POSITIONAL.has(key) || CLI_HIDDEN.has(key)) continue;
    const flag = cliFlagName(key, field);
    issue(issues, "cli", /^--[a-z]+(?:-[a-z]+)*$/.test(flag), `${key} needs a CLI flag, got ${flag}`);
  }
  const mapped = mcpInputFromSchema(input);
  issue(issues, "mcp", Array.isArray(mapped.required) && mapped.required.length === 0, "MCP input must make every field optional.");
  issue(issues, "mcp", Object.keys(mapped.properties ?? {}).join() === Object.keys(input.properties ?? {}).join(),
    "MCP input keys must match the catalog.");

  const composition = compositionFor(name);
  issue(issues, "composition", Boolean(composition), `add ${name} to src/core/composition.mjs`);
  issue(issues, "load", Object.hasOwn(LOAD, name), `add ${name} to LOAD in src/core/batch-execute.mjs`);
  try {
    receiptFor(name, { path: "/out/a" });
    issue(issues, "receipt", true);
  } catch (err) {
    issue(issues, "receipt", false, err.message);
  }

  let source = "";
  try {
    source = readFileSync(toolSourceFile(name), "utf8");
  } catch {
    issue(issues, "cancellation", false, `missing ${toolSourceFile(name)}`);
  }
  issue(issues, "cancellation", source.includes("throwIfAborted"), `${name} must honor AbortSignal`);

  const bulky = {
    path: "/out/a", bytes: 1, sha256: "a".repeat(64),
    text: SECRET, srt: SECRET, vtt: SECRET, transcript: SECRET, chapters: SECRET,
    segments: [{ text: SECRET }], buffer: SECRET, pcm: SECRET,
  };
  try {
    const receipt = receiptFor(name, bulky);
    issue(issues, "privacy", !JSON.stringify(receipt).includes(SECRET), `${name} receipt leaked file contents`);
  } catch {
    issue(issues, "privacy", true);
  }

  const outputProps = outputSchemaOf(tool)?.properties ?? {};
  issue(issues, "output", SAVED.every((key) => Object.hasOwn(outputProps, key)),
    `${name} output schema must name path, bytes and sha256`);
  return { cliName: name, ok: issues.length === 0, issues };
}

/** Check every registered catalog tool against the first-party contract. */
export function inspectRegisteredTools(tools = LOCAL_TOOLS) {
  return tools.map(inspectOne);
}

export function assertRegisteredTools(tools = LOCAL_TOOLS) {
  const reports = inspectRegisteredTools(tools);
  const failed = reports.filter((report) => !report.ok);
  if (failed.length) {
    throw new Error(failed.flatMap((report) => report.issues.map((item) => `${report.cliName}: ${item.message}`)).join("\n"));
  }
  return reports;
}

export const TOOL_CONTRACT = Object.freeze({
  catalogFields: CATALOG_FIELDS,
  positionalKeys: [...POSITIONAL],
  wrapperKeys: [...WRAPPER],
  savedFields: SAVED,
});
