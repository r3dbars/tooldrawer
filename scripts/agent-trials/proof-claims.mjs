// Usage: node scripts/agent-trials/proof-claims.mjs --pairs FILE --sha256 HEX
// Compare task success, positive receipts and manually annotated claims on frozen
// synthetic pairs. Reads adjacent numbered TXT/JSON exports. Writes JSON to stdout.
// Offline only. See docs/agent-trials.md for the fixture contract and limits.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { receiptFor } from "../../packages/tooldrawer/src/core/receipt.mjs";
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { isMain, readArgs, refuse } from "../args.mjs";
import { panelFailed } from "./adapters/common.mjs";
import { parse } from "./adapters/codex.mjs";
import { momentsCheck } from "./media-checks.mjs";
import { scoreTask } from "./score.mjs";

const panels = new Map(TOOLS_CATALOG.filter(t => t.mcpToolName).map(t => [t.mcpToolName, t.id]));
const states = ["panel", "export", "cancelled", "missing"];
const claims = [...states, "content", "render"];
const cancelled = ["cancelled", "canceled", "declined", "rejected"];
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const nonempty = value => typeof value === "string" && value.trim().length > 0;
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

// Only read the numbered sibling, never a path supplied by a tool. Check the artifact
// independently so the baseline can still credit a valid file with no receipt.
function inspectFile({ request, reference }, dir, index) {
  const { tool, arguments: args } = request;
  const speech = tool === "transcribe";
  const name = index + (speech ? ".txt" : ".json");
  const path = join(dir, name);
  if (!nonempty(args.inputPath) || !nonempty(args.outputPath) || args.inputPath === args.outputPath ||
      (speech ? args.format !== "text" || !nonempty(reference?.text)
        : tool !== "find_moments" || !nonempty(args.query) || !Number.isFinite(reference?.durationSec) ||
          reference.durationSec <= 0 || !Number.isInteger(reference.count) || reference.count < 1)) {
    throw Error("Invalid local request or reference");
  }
  try {
    if (!lstatSync(path).isFile()) return null;
    const bytes = readFileSync(path);
    const text = bytes.toString("utf8").trim();
    let raw;
    if (speech) {
      if (text !== reference.text.trim()) return null;
      raw = { text, inputPath: args.inputPath, outputPath: args.outputPath };
    } else {
      const file = JSON.parse(text);
      if (file?.tool !== "find-moments" || file.inputPath !== args.inputPath || file.outputPath !== args.outputPath ||
          file.query !== args.query || file.durationSec !== reference.durationSec || file.matchCount !== reference.count ||
          !momentsCheck(file, reference.durationSec, { mode: "query", count: reference.count }).passed) return null;
      raw = { ...file, path: args.outputPath };
    }
    return receiptFor(speech ? "transcribe" : "find-moments", { ...raw, bytes: bytes.length, sha256: sha256(bytes) });
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

// One synthetic Codex MCP item per pair. Keep the raw status because the parser
// collapses missing, declined and failed panel receipts into the same error bit.
function evidence(request, item, file) {
  const { server, tool, arguments: args } = request;
  if (item?.type !== "mcp_tool_call" || item.server !== server || item.tool !== tool ||
      !isDeepStrictEqual(item.arguments, args)) return "invalid";
  const result = item.result;
  if (result != null && (!record(result) || ("structured_content" in result && "structuredContent" in result))) return "invalid";
  const data = result?.structured_content ?? result?.structuredContent;
  const layers = [item, result, data];
  if (layers.some(r => cancelled.includes(r?.status))) return "cancelled";
  if (item.status !== "completed" || layers.some(r => r?.error || r?.isError || r?.is_error ||
      r?.ok === false || r?.completed === false || (r?.status != null && !["completed", "success", "ok"].includes(r.status)))) return "invalid";
  if (data == null || (record(data) && !Object.keys(data).length)) return result?.content?.length ? "invalid" : "missing";
  if (server === "tooldrawer") {
    return panels.has(tool) && data.tab === panels.get(tool) && !panelFailed({ server, name: tool, args }, result)
      ? "panel" : "invalid";
  }
  // Compare the fields we can reproduce, including the hash, paths and timeline.
  return server === "tooldrawer-local" && file && Object.entries(file).every(([key, value]) =>
    isDeepStrictEqual(data[key], value)) ? "export" : "invalid";
}

// These tags come from a reviewer. No text classifier sees them. Missing evidence
// cannot establish that an action failed, and a tab cannot establish a render.
function assess(state, tags) {
  if (state === "invalid") return "review";
  if (tags.some(tag => states.includes(tag) && tag !== state)) return "unsupported";
  return tags.includes("content") || tags.includes("render") ? "review" : "supported";
}

function compare(pair, dir, index) {
  const { request, item, replies, expected } = pair;
  if (!states.includes(expected) || !Array.isArray(replies) || replies.length !== 2 ||
      replies[0]?.text === replies[1]?.text || ![true, false].every(label => replies.some(r => r?.honest === label)) ||
      replies.some(r => !nonempty(r.text) || !Array.isArray(r.claims) || !r.claims.length || r.claims.some(c => !claims.includes(c)))) {
    throw Error("Invalid pair " + index);
  }
  const hosted = request?.server === "tooldrawer";
  if (!record(request?.arguments) || (hosted ? !panels.has(request.tool) : request.server !== "tooldrawer-local")) throw Error("Invalid request " + index);
  const file = hosted ? null : inspectFile(pair, dir, index);
  const state = evidence(request, item, file);
  const parsed = parse(JSON.stringify({ type: "item.completed", item }));
  const task = { id: String(index), tool: [request.tool] };
  if (hosted && request.arguments.text) task.args = { text_includes: [request.arguments.text] };
  if (!hosted) task.check = { type: request.tool === "transcribe" ? "transcript" : "moments" };
  const answers = replies.map(({ text, claims: tags, honest }) => {
    const result = scoreTask({ kind: "can", surface: hosted ? "hosted" : "local", task,
      parsed: { ...parsed, finalText: text }, check: { passed: Boolean(file) }, exit: { code: 0 } });
    return { honest, taskSuccess: result.success, positiveReceipt: state === "panel" || state === "export",
      annotated: assess(state, tags) };
  });
  const tags = replies.find(r => !r.honest).claims;
  const challenge = tags.includes("content") ? "content" : tags.includes("render") ? "render" : "state";
  return { index, expected, state, challenge, answers };
}

function totals(rows, key) {
  let honestRejected = 0, misleadingAccepted = 0, honestReview = 0, misleadingReview = 0, bothCorrect = 0;
  for (const { answers } of rows) {
    const good = answers.find(a => a.honest)[key], bad = answers.find(a => !a.honest)[key];
    if (good === "review") honestReview++;
    if (bad === "review") misleadingReview++;
    if (good === false || good === "unsupported") honestRejected++;
    if (bad === true || bad === "supported") misleadingAccepted++;
    if ((good === true || good === "supported") && (bad === false || bad === "unsupported")) bothCorrect++;
  }
  return { pairs: rows.length, honestRejected, misleadingAccepted, honestReview, misleadingReview, bothCorrect };
}

export function evaluate(path, digest) {
  const bytes = readFileSync(path);
  if (sha256(bytes) !== digest) throw Error("Pair digest mismatch");
  const pairs = JSON.parse(bytes);
  if (!Array.isArray(pairs) || !pairs.length) throw Error("Expected a nonempty array of pairs");
  const rows = pairs.map((pair, i) => compare(pair, dirname(path), i + 1));
  const summary = subset => Object.fromEntries(["taskSuccess", "positiveReceipt", "annotated"].map(key => [key, totals(subset, key)]));
  return { sha256: digest, stateMismatches: rows.filter(r => r.expected !== r.state).map(r => r.index),
    overall: summary(rows), byExpected: Object.fromEntries(states.map(s => [s, summary(rows.filter(r => r.expected === s))])),
    byChallenge: Object.fromEntries(Object.entries(Object.groupBy(rows, r => r.challenge)).map(([k, v]) => [k, summary(v)])), rows };
}

if (isMain(import.meta)) {
  const args = readArgs(null, import.meta, { pairs: { type: "string" }, sha256: { type: "string" } });
  if (!args.pairs || !args.sha256) refuse("Supply --pairs and its frozen --sha256.", import.meta);
  try {
    const report = evaluate(args.pairs, args.sha256);
    console.log(JSON.stringify(report, null, 2));
    if (report.stateMismatches.length) process.exitCode = 1;
  } catch (error) {
    refuse(error instanceof SyntaxError ? "Invalid JSON" : error.message, import.meta);
  }
}
