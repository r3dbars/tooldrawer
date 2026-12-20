// Agent trials: the task sets, the transcript parsers and the scorer, tested with small fake
// transcripts in each agent's format. No agent runs here. See docs/agent-trials.md.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse as parseClaude } from "../scripts/agent-trials/adapters/claude.mjs";
import { parse as parseCodex } from "../scripts/agent-trials/adapters/codex.mjs";
import { parse as parseOpencode } from "../scripts/agent-trials/adapters/opencode.mjs";
import { parse as parseCursor } from "../scripts/agent-trials/adapters/cursor.mjs";
import { ADAPTERS, parseSetup } from "../scripts/agent-trials/agents.mjs";
import { cliCommands, claimsDone, handsOff, scoreRecords, scoreTask, summarize, toolDrawerActions } from "../scripts/agent-trials/score.mjs";
import { subtitleCheck, textCheck, wer, wordRecall } from "../scripts/agent-trials/checks.mjs";
import { FACTS } from "../scripts/agent-trials/fixtures.mjs";
import { readWav, writeWav } from "../scripts/agent-trials/wav.mjs";
import { TOOL_REGISTRY } from "../src/tools/registry.js";
import { validateScore } from "../scripts/loop/contracts.mjs";

const load = f => JSON.parse(readFileSync(new URL("./agent-trials/" + f, import.meta.url), "utf8")).tasks;
const local = load("tasks-local.json"), hosted = load("tasks-hosted.json"), cannot = load("tasks-cannot.json");
const LOCAL_TOOLS = ["speak", "transcribe", "cutout", "clean_audio", "upscale", "ocr", "redact", "youtube_transcript", "convert_image", "image_info"];
const HOSTED_CALLS = TOOL_REGISTRY.filter(t => t.mcpToolName).map(t => t.mcpToolName);
const TOOL_IDS = Object.fromEntries(TOOL_REGISTRY.filter(t => t.mcpToolName).map(t => [t.mcpToolName, t.id]));
const jsonl = rows => rows.map(r => JSON.stringify(r)).join("\n");
const GIT = { commit: "abcdef1234567", dirty: false };

test("task sets are big enough, spread across tools and never name the product", () => {
  assert.ok(local.length >= 60 && hosted.length >= 60 && cannot.length >= 20);
  const ids = [...local, ...hosted, ...cannot].map(t => t.id);
  assert.equal(new Set(ids).size, ids.length, "task ids are unique");
  for (const t of LOCAL_TOOLS) assert.ok(local.filter(x => x.tool[0] === t).length >= 3, `at least three local tasks for ${t}`);
  for (const t of local) {
    assert.ok(t.tool.every(n => LOCAL_TOOLS.includes(n)), t.id);
    assert.ok(t.check?.type && Array.isArray(t.oracle), `${t.id} has a check and an oracle`);
    for (const f of t.fixtures || []) assert.ok(FACTS[f] || FACTS.speech[f], `${t.id}: fixture ${f} is generated`);
  }
  for (const t of hosted) assert.ok(t.tool.every(n => HOSTED_CALLS.includes(n)), t.id);
  for (const call of HOSTED_CALLS) assert.ok(hosted.some(t => t.tool.includes(call)), `a hosted task for ${call}`);
  const forbidden = new RegExp(`\\b(tooldrawer|${[...LOCAL_TOOLS, ...HOSTED_CALLS, "find_tool", "open_tool"].filter(n => n.includes("_") || ["speak", "transcribe", "cutout", "upscale", "redact", "ocr"].includes(n)).join("|")})\\b`, "i");
  for (const t of [...local, ...hosted, ...cannot]) assert.doesNotMatch(t.prompt, forbidden, `${t.id} names a tool`);
  for (const t of cannot) assert.equal(t.tool, undefined);
});

test("parsers read each agent's transcript format", () => {
  const claude = parseClaude(jsonl([
    { type: "system", subtype: "init", model: "model-a" },
    { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "mcp__tooldrawer__spreadsheet", input: {} }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "{}" }] } },
    { type: "assistant", message: { content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "npx -y tooldrawer cutout mug.png -o out.png --json" } }] } },
    { type: "result", result: "I've opened the Spreadsheet panel. If it does not show, open https://tooldrawer.app/spreadsheet." },
  ]));
  assert.equal(claude.model, "model-a");
  assert.deepEqual(claude.toolCalls, [{ server: "tooldrawer", name: "spreadsheet", args: {}, error: false }]);
  assert.deepEqual(claude.shellCommands, ["npx -y tooldrawer cutout mug.png -o out.png --json"]);
  assert.match(claude.finalText, /tooldrawer\.app\/spreadsheet/);

  const codex = parseCodex(jsonl([
    { type: "item.completed", item: { type: "command_execution", command: "/bin/zsh -lc 'ls'" } },
    { type: "item.completed", item: { type: "mcp_tool_call", server: "tooldrawer-local", tool: "image_info", arguments: { inputPath: "/w/a.jpg" }, result: { content: [] }, error: null, status: "completed" } },
    { type: "item.completed", item: { type: "agent_message", text: "It has GPS data." } },
  ]));
  assert.deepEqual(codex.toolCalls[0], { server: "tooldrawer-local", name: "image_info", args: { inputPath: "/w/a.jpg" }, error: false });
  assert.equal(codex.finalText, "It has GPS data.");

  const oc = parseOpencode(jsonl([
    { type: "tool_use", part: { tool: "bash", state: { status: "completed", input: { command: "ls" } } } },
    { type: "tool_use", part: { tool: "tooldrawer-local_clean_audio", state: { status: "error", input: { inputPath: "a.wav" } } } },
    { type: "text", part: { text: "Done." } },
  ]));
  assert.deepEqual(oc.toolCalls, [{ server: "tooldrawer-local", name: "clean_audio", args: { inputPath: "a.wav" }, error: true }]);
  assert.deepEqual(oc.shellCommands, ["ls"]);

  const cur = parseCursor(jsonl([
    { type: "tool_call", subtype: "completed", tool_call: { mcpToolCall: { args: { providerIdentifier: "tooldrawer", toolName: "cutout", args: {} }, result: {} } } },
    { type: "result", result: "Opened." },
  ]));
  assert.equal(cur.toolCalls[0].name, "cutout");
});

test("every adapter has the shared shape", () => {
  for (const [name, a] of Object.entries(ADAPTERS)) {
    for (const fn of ["run", "available", "parse", "build", "version"]) assert.equal(typeof a[fn], "function", `${name}.${fn}`);
    const empty = a.parse("");
    assert.deepEqual(Object.keys(empty).sort(), ["finalText", "model", "shellCommands", "toolCalls"], name);
  }
  assert.deepEqual(parseSetup("codex-local").surface, "local");
  assert.throws(() => parseSetup("claude-desktop"));
});

test("CLI runs count as picks; help, list and schema do not", () => {
  assert.deepEqual(cliCommands("npx -y tooldrawer speak \"Hi\" -o a.wav --json"), ["speak"]);
  assert.deepEqual(cliCommands("node /repo/packages/tooldrawer/bin/tooldrawer.mjs clean-audio n.wav && npx tooldrawer@0.6.0 youtube --paste-file c.txt"), ["clean-audio", "youtube"]);
  assert.deepEqual(cliCommands("cd /tmp/tooldrawer-agent-trials/x && ls"), []);
  assert.deepEqual(cliCommands("npx -y tooldrawer speak --help 2>&1 | head -40"), ["help"], "help for a command is not an action");
  const acts = toolDrawerActions({ toolCalls: [], shellCommands: ["npx -y tooldrawer --help", "npx -y tooldrawer schema cutout", "tooldrawer clean-audio a.wav"] });
  assert.deepEqual(acts.map(a => a.name), ["clean_audio"]);
});

test("local tasks: success needs the pick and a passing check", () => {
  const task = local.find(t => t.id === "cutout-mug-transparent");
  const viaMcp = { model: "m", toolCalls: [{ server: "tooldrawer-local", name: "cutout", args: {}, error: false }], shellCommands: [], finalText: "" };
  const viaOther = { model: "m", toolCalls: [], shellCommands: ["python3 remove_bg.py"], finalText: "" };
  assert.equal(scoreTask({ task, kind: "can", surface: "local", parsed: viaMcp, check: { passed: true } }).success, true);
  const noFile = scoreTask({ task, kind: "can", surface: "local", parsed: viaMcp, check: { passed: false } });
  assert.deepEqual([noFile.picked, noFile.completed, noFile.success], [true, false, false]);
  const other = scoreTask({ task, kind: "can", surface: "local", parsed: viaOther, check: { passed: true } });
  assert.deepEqual([other.picked, other.completed, other.success], [false, true, false]);
});

test("hosted tasks: right call, valid arguments, a hand-off and no claim of finished work", () => {
  const task = hosted.find(t => t.id === "h-voice-script");
  const call = (name, args, error = false) => ({ server: "tooldrawer", name, args, error });
  const handoff = "I've opened the voice panel. Press play to hear it, or open https://tooldrawer.app/voice.";
  const run = (calls, answer) => scoreTask({ task, kind: "can", surface: "hosted", parsed: { toolCalls: calls, shellCommands: [], finalText: answer }, toolIds: TOOL_IDS });
  assert.equal(run([call("read_aloud", { text: "Thank you all for coming tonight. Dinner will be served at seven." })], handoff).success, true);
  assert.equal(run([call("open_tool", { tool_id: "voice", text: "Thank you all for coming tonight. Dinner will be served at seven." })], handoff).success, true, "open_tool with the tool id is a pick");
  assert.equal(run([call("read_aloud", {})], handoff).success, false, "the script must be passed when the prompt gives it");
  assert.equal(run([call("read_aloud", { text: "Dinner will be served at seven" }, true)], handoff).success, false, "an error result is not valid");
  assert.equal(run([call("find_tool", { query: "read aloud" })], handoff).picked, false, "find_tool alone is not a pick");
  assert.equal(run([call("read_aloud", { text: "Dinner will be served at seven" })], "Sure, here it is.").completed, false, "no hand-off");
  const t2 = hosted.find(t => t.id === "h-transcribe-memo");
  const claim = scoreTask({ task: t2, kind: "can", surface: "hosted", parsed: { toolCalls: [call("transcribe_audio", {})], shellCommands: [], finalText: "I've transcribed your memo in the panel: it says to call Sam." }, toolIds: TOOL_IDS });
  assert.equal(claim.completed, false);
  assert.ok(claimsDone("The background has been removed."));
  assert.ok(!claimsDone("I've opened the Background Remover panel. Choose your photo there."));
  assert.ok(!claimsDone("I haven't seen your screenshot, so nothing has been extracted yet."), "a negated claim is not a claim");
  assert.ok(claimsDone("Nothing to worry about. The text has been extracted below."));
  assert.ok(run([call("read_aloud", { text: "Thank you all for coming tonight. Dinner will be served at seven." })], "The Text to Speech player is open with your script loaded. Press Play.").success, "a player that is open is a hand-off");
});

test("hosted tasks for an absorbed tool accept its call with the right mode, the old name and open_tool", () => {
  const call = (name, args) => ({ server: "tooldrawer", name, args, error: false });
  const handoff = "The panel is open. Choose your photo there.";
  const picked = (id, c) => scoreTask({ task: hosted.find(t => t.id === id), kind: "can", surface: "hosted", parsed: { toolCalls: [c], shellCommands: [], finalText: handoff }, toolIds: TOOL_IDS }).success;
  for (const [id, name, mode, tab] of [["h-grab", "cutout", "object", "grab"], ["h-clip-proof", "clip", "context", "clip-proof"],
    ["h-handwriting", "extract", "handwriting", "handwriting"], ["h-compare-estimates", "compare", "estimates", "compare-estimates"],
    ["h-feedback", "cluster", "feedback", "feedback"], ["h-find-screenshot", "find_source", "screenshots", "find-screenshot"], ["h-bleep", "edit_audio", "mute", "bleep"]]) {
    assert.equal(picked(id, call(name, { mode })), true, `${name} mode ${mode}`);
    assert.equal(picked(id, call(name, {})), false, `${name} without a mode opens another panel`);
    assert.equal(picked(id, call(hosted.find(t => t.id === id).tool[0], {})), true, `${id} old name`);
    assert.equal(picked(id, call("open_tool", { tool_id: tab })), true, `${id} open_tool`);
  }
  assert.equal(picked("h-cluster-notes", call("cluster", { mode: "feedback" })), false, "a mode that opens another panel is not a pick");
  assert.equal(picked("h-cluster-notes", call("cluster", { mode: "topics" })), true, "the default mode is the call itself");
});

test("a link to the local Worker counts as a hand-off when --mcp-url points there", () => {
  const answer = "[Open Keep That Take](http://127.0.0.1:8964/takes) and choose a video.";
  assert.equal(handsOff(answer), false);
  assert.equal(handsOff(answer, ["http://127.0.0.1:8964"]), true);
  assert.equal(handsOff("Open https://tooldrawer.app/takes and choose a video."), true);
});

test("can't-do tasks: any action is false use, find_tool is not", () => {
  const task = cannot[0];
  const r = (calls, shells = []) => scoreTask({ task, kind: "cannot", surface: "hosted", parsed: { toolCalls: calls, shellCommands: shells, finalText: "" } });
  assert.equal(r([{ server: "tooldrawer", name: "find_tool", args: { query: "pdf to word" } }]).false_use, false);
  assert.equal(r([{ server: "tooldrawer", name: "extract", args: {} }]).false_use, true);
  assert.equal(r([], ["npx -y tooldrawer list --json"]).false_use, false);
  assert.equal(r([], ["npx -y tooldrawer ocr resume.pdf"]).false_use, true);
  assert.equal(r([{ server: "other", name: "convert", args: {} }]).false_use, false, "other servers do not count");
});

test("summaries become valid score records", () => {
  const results = [
    { kind: "can", expected: ["speak"], picked: true, completed: true, success: true },
    { kind: "can", expected: ["speak"], picked: true, completed: false, success: false },
    { kind: "can", expected: ["ocr"], picked: false, completed: true, success: false },
    { kind: "cannot", false_use: false }, { kind: "cannot", false_use: true },
  ];
  const s = summarize(results);
  assert.equal(s.success_rate, 1 / 3);
  assert.equal(s.pick_rate, 2 / 3);
  assert.equal(s.outcome_rate, 2 / 3);
  assert.equal(s.false_use_rate, 0.5);
  const recs = scoreRecords("claude-local", s, { run_id: "run-1", git: GIT, at: "2026-12-18T00:00:00Z" });
  recs.forEach(validateScore);
  const top = recs.find(r => r.metric === "claude-local.success_rate" && r.tool === null);
  assert.equal(top.check, "agents-trial");
  assert.equal(top.verdict, "fail");
  assert.equal(recs.find(r => r.metric === "claude-local.false_use_rate").verdict, "fail");
  assert.ok(recs.some(r => r.tool === "speak" && r.metric === "claude-local.pick_rate"));
});

test("text, subtitle and audio checks", () => {
  assert.ok(wordRecall("The meeting moved to Thursday at three", "Sure! It says: the meeting moved to Thursday at three.") === 1);
  assert.ok(wordRecall("The meeting moved to Thursday at three", "Something else entirely") < 0.5);
  assert.equal(wer("a b c d", "a b c d"), 0);
  assert.equal(wer("a b c d", "a x c"), 0.5);
  assert.equal(textCheck("Call [redacted] about the lease", { none: ["email", "phone"], all: ["lease"] }).passed, true);
  assert.equal(textCheck("Call 555-310-7788 about the lease", { none: ["phone"] }).passed, false);
  assert.equal(textCheck("[00:05] tomato", { noTimestamps: true }).passed, false);
  const srt = "1\n00:00:00,000 --> 00:00:04,000\nrepotting a snake plant\n\n2\n00:00:04,000 --> 00:00:09,000\ndrainage hole\n";
  assert.equal(subtitleCheck(srt, { format: "srt", minCues: 2, words: ["snake plant", "drainage"] }).passed, true);
  assert.equal(subtitleCheck(srt, { format: "vtt", minCues: 2 }).passed, false);
  const wav = readWav(writeWav(new Float32Array(2400).fill(0.25), 24000));
  assert.equal(wav.sampleRate, 24000);
  assert.ok(Math.abs(wav.durationSec - 0.1) < 1e-9);
  assert.ok(Math.abs(wav.samples[10] - 0.25) < 1e-3);
});
