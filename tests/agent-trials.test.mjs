// Agent trials: the task sets, the transcript parsers and the scorer, tested with small fake
// transcripts in each agent's format. No agent runs here. See docs/agent-trials.md.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseClaude } from "../scripts/agent-trials/adapters/claude.mjs";
import { parse as parseCodex } from "../scripts/agent-trials/adapters/codex.mjs";
import { parse as parseOpencode } from "../scripts/agent-trials/adapters/opencode.mjs";
import { parse as parseCursor } from "../scripts/agent-trials/adapters/cursor.mjs";
import { ADAPTERS, parseSetup } from "../scripts/agent-trials/agents.mjs";
import { cliCommands, claimsDone, exitCode, handsOff, scoreRecords, scoreTask, summarize, toolDrawerActions } from "../scripts/agent-trials/score.mjs";
import { runCheck, candidates, lastCueEnd, phraseCheck, subtitleCheck, videoCheck, wer, wordRecall } from "../scripts/agent-trials/checks.mjs";
import { FACTS, loadSharp } from "../scripts/agent-trials/fixtures.mjs";
import { readWav, writeWav } from "../scripts/agent-trials/wav.mjs";
import { TOOL_REGISTRY } from "../src/tools/registry.js";
import { LOCAL_TOOLS as LOCAL_CATALOG } from "../packages/tooldrawer/src/catalog.mjs";
import { runCli } from "../packages/tooldrawer/src/cli.mjs";
import { validateScore } from "../scripts/loop/contracts.mjs";
import { rubricRows, rubricTable } from "../scripts/agent-trials/summary.mjs";
import { SETUPS } from "../scripts/agent-trials/agents.mjs";

const load = f => JSON.parse(readFileSync(new URL("./agent-trials/" + f, import.meta.url), "utf8")).tasks;
const local = load("tasks-local.json"), hosted = load("tasks-hosted.json"), cannot = load("tasks-cannot.json");
const LOCAL_TOOLS = LOCAL_CATALOG.map(t => t.mcpName);
const HOSTED_CALLS = TOOL_REGISTRY.filter(t => t.mcpToolName).map(t => t.mcpToolName);
const TOOL_IDS = Object.fromEntries(TOOL_REGISTRY.filter(t => t.mcpToolName).map(t => [t.mcpToolName, t.id]));
const jsonl = rows => rows.map(r => JSON.stringify(r)).join("\n");
const GIT = { commit: "abcdef1234567", dirty: false };

test("task sets are big enough, spread across tools and never name the product", () => {
  assert.ok(local.length >= 30 && hosted.length >= 10 && cannot.length >= 20);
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
  // The hosted call opens the editor and returns no file, so these name no CLI hand-off to score.
  const video = hosted.filter(t => t.tool.includes("edit_video"));
  assert.ok(video.length >= 3, "words, fillers and pauses each have a video task");
  for (const t of video) assert.deepEqual([t.tool, t.cli], [["edit_video"], undefined], t.id);
  const vertical = hosted.filter(t => t.tool.includes("reframe_video"));
  assert.ok(vertical.length >= 2, "one speaker and two people each have a task");
  for (const t of vertical) assert.deepEqual([t.tool, t.cli], [["reframe_video"], undefined], t.id);
  const forbidden = new RegExp(`\\b(tooldrawer|${[...LOCAL_TOOLS, ...HOSTED_CALLS, "find_tool", "open_tool"].filter(n => n.includes("_") || ["speak", "transcribe", "cutout", "upscale", "redact", "ocr"].includes(n)).join("|")})\\b`, "i");
  for (const t of [...local, ...hosted, ...cannot]) assert.doesNotMatch(t.prompt, forbidden, `${t.id} names a tool`);
  for (const t of cannot) assert.equal(t.tool, undefined);
});

test("every oracle is a command the CLI accepts", async () => {
  const sink = { write: () => true };
  for (const t of local) for (const step of Array.isArray(t.oracle[0]) ? t.oracle : [t.oracle]) {
    assert.equal(await runCli([...step, "--help"], { stdout: sink, stderr: sink }), 0, `${t.id}: ${step.join(" ")}`);
  }
});

test("video tasks: the edit is shorter, keeps its words, and subtitles fit the edit", () => {
  const both = local.find(t => t.id === "video-then-subtitles").check, ums = local.find(t => t.id === "video-ums-only").check;
  const edit = { streams: ["video", "audio"], before: 11, after: 8.4, recall: 1, cueEnd: 8.1 };
  assert.equal(videoCheck(edit, both).passed, true);
  assert.equal(videoCheck({ ...edit, cueEnd: 10.7 }, both).passed, false, "subtitles made from the original");
  assert.equal(videoCheck({ ...edit, cueEnd: null }, both).passed, false, "no cues");
  assert.equal(videoCheck({ ...edit, after: 11 }, both).passed, false, "a plain copy");
  assert.equal(videoCheck({ ...edit, streams: ["audio"] }, both).passed, false, "sound only");
  assert.equal(videoCheck({ ...edit, recall: 0.77 }, both).passed, false, "trimmed to length, so the last sentence is gone");
  assert.equal(videoCheck({ ...edit, after: 10.1 }, ums).passed, true);
  assert.equal(videoCheck(edit, ums).passed, false, "the pauses were meant to stay");
  // A vertical copy has the shape that was asked for, all of its length and its words.
  const tall = local.find(t => t.id === "video-vertical-follow").check, short = local.find(t => t.id === "video-trim-then-vertical").check;
  const copy = { streams: ["video", "audio"], before: 11.1, after: 11.1, recall: 1, width: 720, height: 1280 };
  assert.equal(videoCheck(copy, tall).passed, true);
  assert.equal(videoCheck({ ...copy, width: 480, height: 270 }, tall).passed, false, "still wide");
  assert.equal(videoCheck({ ...copy, width: 720, height: 960 }, tall).passed, false, "4:3 is not 9:16");
  assert.equal(videoCheck({ ...copy, after: 8.4 }, tall).passed, false, "nothing was meant to be cut");
  assert.equal(videoCheck({ ...copy, streams: ["video"] }, tall).passed, false, "no sound");
  assert.equal(videoCheck({ ...copy, after: 8.4 }, short).passed, true);
  assert.equal(videoCheck(copy, short).passed, false, "vertical, but the ums and pauses are still in");
  assert.equal(lastCueEnd("1\n00:00:00,000 --> 00:00:04,000\nA\n\n2\n00:00:04,000 --> 00:01:09,500\nB\n"), 69.5);
  assert.equal(lastCueEnd("WEBVTT\n\n00:01.000 --> 00:04.250\nA\n"), 4.25);
  assert.equal(lastCueEnd("no cues"), null);
  const ran = parseClaude(jsonl([{ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "npx -y tooldrawer schema edit-video && npx -y tooldrawer edit-video weekly-update.mp4 -o a.mp4 --json" } }] } }]));
  assert.deepEqual(toolDrawerActions(ran).map(a => a.name), ["edit_video"], "checking for the command is not a pick");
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
  assert.ok(claimsDone("I've cut the ums from your video."));
  assert.ok(claimsDone("Here's your edited video."));
  assert.ok(!claimsDone("I've opened Edit Video. Choose your video, cross out the words and select Save video."));
  const ums = hosted.find(t => t.id === "h-video-ums");
  const video = calls => scoreTask({ task: ums, kind: "can", surface: "hosted", parsed: { toolCalls: calls, shellCommands: [], finalText: "Edit Video is open. Choose your video there." }, toolIds: TOOL_IDS });
  assert.equal(video([call("edit_video", {})]).success, true);
  assert.equal(video([call("open_tool", { tool_id: "edit-video" })]).success, true);
  assert.equal(video([call("clean_audio", {})]).picked, false, "Clean Up Audio saves a WAV, not a video");
  assert.ok(run([call("read_aloud", { text: "Thank you all for coming tonight. Dinner will be served at seven." })], "The Text to Speech player is open with your script loaded. Press Play.").success, "a player that is open is a hand-off");
});

test("a link to the local Worker counts as a hand-off when --mcp-url points there", () => {
  const answer = "[Open Keep That Take](http://127.0.0.1:8964/takes) and choose a video.";
  assert.equal(handsOff(answer), false);
  assert.equal(handsOff(answer, ["http://127.0.0.1:8964"]), true);
  assert.equal(handsOff("Open https://tooldrawer.app/takes and choose a video."), true);
});

test("hosted tasks: following the result's own localCli hand-off counts when the real result checks out", () => {
  const call = (name, args) => ({ server: "tooldrawer", name, args, error: false });
  const score = (id, calls, shells, answer, check) => scoreTask({ task: hosted.find(t => t.id === id), kind: "can", surface: "hosted", parsed: { toolCalls: calls, shellCommands: shells, finalText: answer }, check, toolIds: TOOL_IDS });
  const line = "Every great trip starts with a single packed bag.";
  const speak = [`npx -y tooldrawer speak "${line}" -o voiceover.wav --json`];
  const wav = score("h-voice-wav", [call("read_aloud", { text: line })], speak, "[Download your WAV voiceover](./voiceover.wav)", { passed: true, detail: { roundtrip_wer: 0 } });
  assert.deepEqual([wav.picked, wav.completed, wav.success, wav.detail.via_cli], [true, true, true, true]);
  const bad = score("h-voice-wav", [call("read_aloud", { text: line })], speak, "Here you go: voiceover.wav", { passed: false, detail: { roundtrip_wer: 0.8 } });
  assert.equal(bad.completed, false, "the WAV must be a correct reading");
  const cliOnly = score("h-voice-wav", [], speak, "Saved voiceover.wav.", { passed: true });
  assert.deepEqual([cliOnly.picked, cliOnly.success], [true, true], "running the ToolDrawer CLI is a pick");
  const say = score("h-voice-wav", [call("read_aloud", { text: line })], ["say -o voiceover.wav --file-format=WAVE \"x\""], "Saved voiceover.wav.", undefined);
  assert.equal(say.completed, false, "the system voice after opening the panel is not the hand-off");
  assert.equal(score("h-voice-empty", [], ["npx -y tooldrawer speak hi -o a.wav"], "Saved a.wav.", { passed: true }).picked, false, "only tasks that name the hand-off count it");

  assert.equal(hosted.some(t => t.tool.includes("youtube_transcript")), false);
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

test("a run that measured no setup exits 2, not as a pass, and a missed target exits 1", t => {
  const can = success => ({ kind: "can", expected: ["speak"], success, picked: success, completed: success });
  const setup = (results, extra) => ({ runs: results.length, summary: summarize(results), ...extra });
  const none = [setup([], { unavailable: "claude is not installed" }), setup([can(false)], { stopped: "provider: rate limit reached" }), setup([])];
  for (const s of none) assert.equal(exitCode([s]), 2, JSON.stringify(s));
  assert.equal(exitCode([...none, setup([can(true)])]), 0);
  assert.equal(exitCode([setup([can(true)]), setup([can(false)])]), 1);
  // The command itself. Scoring a saved run again starts no agent.
  const dir = mkdtempSync(join(tmpdir(), "agent-trials-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "summary.json"), JSON.stringify({ setups: [{ id: "claude-local", label: "claude-local", unavailable: "claude is not installed" }] }));
  const { status, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/agent-trials/run.mjs", import.meta.url)), "--rescore", dir, "--no-scores"], { encoding: "utf8" });
  assert.equal(status, 2, stderr);
  assert.match(stderr, /^No setup was measured.*\n  claude-local: claude is not installed$/m);
});

test("an agent command that names no setup says what it would start, starts nothing and exits 2", () => {
  // Node itself refuses child processes and writes here, so no agent could start even if one tried.
  const run = (file, ...args) => spawnSync(process.execPath, ["--permission", "--allow-fs-read=*",
    fileURLToPath(new URL("../scripts/agent-trials/" + file, import.meta.url)), ...args], { encoding: "utf8" });
  const bare = run("run.mjs");
  assert.match(bare.stderr, new RegExp(`${hosted.length + cannot.length} tasks each for claude-remote, `));
  assert.match(bare.stderr, new RegExp(`${local.length + cannot.length} tasks each for claude-local, claude-cli, `));
  const refused = [
    [bare, /nothing was started/],
    [run("run.mjs", "--setups", "claude-phone"), /Unknown setup claude-phone/],
    [run("run.mjs", "--setups", "claude-local", "--only", "no-such-task"), /No task of these setups matches/],
    [run("isolation.mjs"), /nothing was started/],
    [run("isolation.mjs", "--setups", "codex-local,codex-phone"), /Unknown setup codex-phone/],
  ];
  for (const [r, reason] of refused) {
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, reason);
    assert.doesNotMatch(r.stderr, /ERR_ACCESS_DENIED/);
  }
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
  assert.equal(wer("The library will close early at five today.", "The library will close early at 5 today."), 0, "digits and number words are the same word");
  assert.equal(wer("press one for billing", "press 1 for billing"), 0);
  assert.equal(wer("platform twenty four", "platform 24"), 0);
  assert.ok(wer("close at five", "close at 7") > 0, "a wrong number is still an error");
  assert.equal(phraseCheck("The team meeting is on Thursday.", ["thursday"]).passed, true);
  assert.deepEqual(phraseCheck("Every second Saturday.", ["saturday", "elm"]), { passed: false, detail: { missing: 1 } });
  const srt = "1\n00:00:00,000 --> 00:00:04,000\nrepotting a snake plant\n\n2\n00:00:04,000 --> 00:00:09,000\ndrainage hole\n";
  assert.equal(subtitleCheck(srt, { format: "srt", minCues: 2, ref: "Repotting a snake plant with a drainage hole" }).passed, true);
  assert.equal(subtitleCheck(srt, { format: "srt", ref: "Six hours of sunlight a day" }).passed, false, "the words of another recording");
  assert.equal(subtitleCheck(srt, { format: "vtt", minCues: 2 }).passed, false);
  const dir = mkdtempSync(join(tmpdir(), "trial-candidates-"));
  try {
    for (const f of ["a.wav", "b.aiff", "notes.txt"]) writeFileSync(join(dir, f), "x");
    assert.deepEqual(candidates(dir, {}, { glob: "*.wav" }), ["a.wav"]);
    assert.deepEqual(candidates(dir, {}, { glob: ["*.wav", "*.aiff"] }).sort(), ["a.wav", "b.aiff"], "a sound-file task accepts any listed audio format");
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const wav = readWav(writeWav(new Float32Array(2400).fill(0.25), 24000));
  assert.equal(wav.sampleRate, 24000);
  assert.ok(Math.abs(wav.durationSec - 0.1) < 1e-9);
  assert.ok(Math.abs(wav.samples[10] - 0.25) < 1e-3);
});

test("the rubric summary reads full runs at the newest commit and judges the worst run", () => {
  const sum = (success, falseUse, can = 60, cannot = 20) => ({ can, cannot, success_rate: success, pick_rate: success, outcome_rate: 1, false_use_rate: falseUse, per_tool: {} });
  const git = c => ({ commit: c.padEnd(40, "0"), dirty: false, branch: "dev" });
  const recs = [
    ...scoreRecords("claude-local", sum(0.95, 0), { run_id: "r1", git: git("aaa"), at: "2026-12-18T01:00:00Z" }),
    ...scoreRecords("claude-local", sum(0.88, 0.05), { run_id: "r2", git: git("bbb"), at: "2026-12-18T02:00:00Z" }),
    ...scoreRecords("claude-local", sum(0.96, 0), { run_id: "r3", git: git("bbb"), at: "2026-12-18T03:00:00Z" }),
    ...scoreRecords("claude-local", sum(1, 0, 5, 2), { run_id: "r4", git: git("bbb"), at: "2026-12-18T04:00:00Z" }),
    ...scoreRecords("claude-cli-0.5.2", sum(0.92, 0), { run_id: "r5", git: git("bbb"), at: "2026-12-18T05:00:00Z" }),
  ];
  const rows = rubricRows(recs, { setups: SETUPS, full: { hosted: 60, local: 60, cannot: 20 }, unavailable: { "opencode-remote": "provider: Free usage limit reached" } });
  const local = rows.find(r => r.setup === "claude-local");
  assert.equal(local.commit.slice(0, 3), "bbb", "the newest commit");
  assert.equal(local.runs, 2, "a --sample or --only run is not a full run");
  assert.ok(Math.abs(local.success_mean - 0.92) < 1e-9);
  assert.equal(local.success_min, 0.88);
  assert.equal(local.pass, false, "every run must pass, not the mean");
  const v = rows.find(r => r.setup === "claude-cli-0.5.2");
  assert.equal(v.pass, true);
  assert.ok(rows.findIndex(r => r.setup === "claude-cli-0.5.2") === rows.findIndex(r => r.setup === "claude-cli") + 1, "variants sit under their setup");
  assert.equal(rows.find(r => r.setup === "cursor-cli").note, "not run: owner skipped (sign-in)");
  assert.match(rows.find(r => r.setup === "opencode-remote").note, /Free usage limit/);
  for (const commit of ["aaa".padEnd(40, "0"), "aaa0000"]) {
    const { runs, commit: found } = rubricRows(recs, { setups: SETUPS, full: { hosted: 60, local: 60, cannot: 20 }, commit }).find(r => r.setup === "claude-local");
    assert.deepEqual([runs, found], [1, "aaa".padEnd(40, "0")], "the full id or the short one from the table");
  }
  const replay = rubricRows(recs, { setups: SETUPS, full: { hosted: 60, local: 60, cannot: 20 },
    stopped: new Set(["claude-local/r2", "claude-cli-0.5.2/r5"]), unavailable: { "claude-cli-0.5.2": "provider: rate limit reached" } });
  assert.equal(replay.find(r => r.setup === "claude-local").runs, 1);
  assert.equal(replay.find(r => r.setup === "claude-cli-0.5.2").status, "not_run");
  const table = rubricTable(rows);
  assert.match(table, /claude-local\s+bbb0000\s+2\s+92\.0%\s+88\.0%/);
  assert.match(table, /0 of 2 measured setups pass|1 of 2 measured setups pass/);
});

test("a transparent PNG with a repainted subject fails the photo trial", async () => {
  const work = mkdtempSync(join(tmpdir(), "photo-trial-"));
  try {
    const sharp = loadSharp();
    const raw = { width: 10, height: 10, channels: 4 };
    const pixels = Buffer.alloc(400, 255);
    await sharp(pixels, { raw }).png().toFile(join(work, "source.png"));
    const task = { check: { type: "cutout", mode: "alpha", file: "result.png", preserve: "source.png" } };
    const check = async () => {
      await sharp(pixels, { raw }).png().toFile(join(work, "result.png"));
      return runCheck(task, { work, fixtures: work });
    };
    pixels.fill(0, 0, 200);
    assert.ok((await check()).passed);
    pixels[200] = 254;
    const repainted = await check();
    assert.equal(repainted.detail.changed, 1);
    assert.equal(repainted.passed, false);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
