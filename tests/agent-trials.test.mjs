// Agent trials: the task sets, the transcript parsers and the scorer, tested with small fake
// transcripts in each agent's format. No agent runs here. See docs/agent-trials.md.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseClaude } from "../scripts/agent-trials/adapters/claude.mjs";
import { parse as parseCodex } from "../scripts/agent-trials/adapters/codex.mjs";
import { parse as parseOpencode } from "../scripts/agent-trials/adapters/opencode.mjs";
import { parse as parseCursor } from "../scripts/agent-trials/adapters/cursor.mjs";
import { ADAPTERS, parseSetup } from "../scripts/agent-trials/agents.mjs";
import { cliCommands, claimsDone, exitCode, handsOff, scoreRecords, scoreTask, summarize, toolDrawerActions } from "../scripts/agent-trials/score.mjs";
import { runCheck, candidates, snapshot, timedText, lastCueEnd, phraseCheck, subtitleCheck, videoCheck, wer, wordRecall } from "../scripts/agent-trials/checks.mjs";
import { FACTS, loadSharp, subjectMask } from "../scripts/agent-trials/fixtures.mjs";
import { readWav, writeWav } from "../scripts/agent-trials/wav.mjs";
import { TOOL_REGISTRY } from "../src/tools/registry.js";
import { subtitles } from "../src/tools/formats.js";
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

for (const format of ["srt", "vtt"]) {
  test(`${format} trial clocks reject partial timestamps and preserve the latest end`, () => {
    const vtt = format === "vtt", sep = vtt ? "." : ",";
    const text = subtitles([
      { start: 3599, end: 3600.25, text: "First" },
      { start: 3599.5, end: 3600.12, text: "Second" },
    ], vtt).replaceAll("\n", "\r\n");
    assert.equal(lastCueEnd(text), 3600.25);
    assert.equal(timedText(text, 3600), true);
    assert.equal(timedText(text, 3599.999), false);
    for (const bad of ["12", "1200", "120junk"]) {
      const broken = text.replace(sep + "120", sep + bad);
      assert.equal(timedText(broken, 3601), false, bad);
      assert.equal(lastCueEnd(broken), null, bad);
      assert.equal(subtitleCheck(broken, { format }).passed, false, bad);
    }
    for (const bad of ["00:60:00", "00:58:60", "00:59:5"]) {
      assert.equal(timedText(text.replace("00:59:59", bad), 3601), false, bad);
    }
  });

  test(`${format} trial clocks reject inverted cues even with matching words`, () => {
    const ref = "Bring the updated budget numbers";
    const task = { tool: ["transcribe"], check: { type: "subtitles", format } };
    const parsed = { toolCalls: [{ server: "tooldrawer-local", name: "transcribe" }] };
    const captions = end => subtitles([
      { start: 0, end: 4, text: "Introduction" },
      { start: 2, end, text: ref },
    ], format === "vtt");
    const inverted = captions(1);
    const check = subtitleCheck(inverted, { format, ref });
    assert.equal(check.detail.recall, 1);
    assert.equal(check.passed, false);
    assert.equal(scoreTask({ task, kind: "can", surface: "local", parsed, check }).success, false);
    assert.equal(lastCueEnd(inverted), null);
    assert.equal(timedText(inverted, 4), false);
    assert.equal(subtitleCheck(captions(2), { format, ref }).passed, true);
    assert.equal(timedText(captions(2), 4), false, "timed trials require positive duration");
    assert.equal(subtitleCheck(captions(3), { format, ref }).passed, true);
    assert.equal(timedText(captions(3), 4), true, "overlapping cues may end in either order");
  });

  test(`${format} trial success requires valid clocks even when all words match`, async t => {
    const work = mkdtempSync(join(tmpdir(), "trial-clocks-"));
    t.after(() => rmSync(work, { recursive: true, force: true }));
    const file = "captions." + format, ref = "lecture.wav";
    const task = { tool: ["transcribe"], check: { type: "subtitles", file, format, ref } };
    const parsed = { toolCalls: [{ server: "tooldrawer-local", name: "transcribe" }] };
    const text = subtitles([
      { start: 0, end: 1, text: "Introduction" },
      { start: 3599, end: 3600.12, text: FACTS.speech[ref] },
    ], format === "vtt");
    for (const valid of [true, false]) {
      writeFileSync(join(work, file), valid ? text : text.replace("120", "12"));
      const check = await runCheck(task, { work, fixtures: work });
      const result = scoreTask({ task, kind: "can", surface: "local", parsed, check });
      assert.equal(check.detail.recall, 1);
      assert.equal(result.success, valid);
      assert.equal(check.detail.timed, valid);
    }
  });
}

test("WebVTT short clocks accept cue settings after the full timestamp", () => {
  const text = "WEBVTT\n\nintro\n00:01.000 --> 00:04.250 align:start\nHello";
  assert.equal(timedText(text, 4), true);
  assert.equal(lastCueEnd(text), 4.25);
  assert.equal(timedText(text.replace("250", "25"), 4), false);
});

test("an arrow in SRT dialogue is not another timing line", () => {
  const text = subtitles([{ start: 1, end: 3, text: "A --> B" }]);
  assert.equal(timedText(text, 3), true);
  assert.equal(lastCueEnd(text), 3);
  assert.equal(subtitleCheck(text, { format: "srt", minCues: 2 }).passed, false);
  assert.equal(timedText(text + "00:00:04,000 --> 01:00:00,12\nAnother line", 4), false);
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

test("only a command the shell would run is a ToolDrawer action", () => {
  const runs = [
    ["VOICE=calm npx --yes tooldrawer speak hi -o a.wav", ["speak"]],
    ["/bin/zsh -lc 'npx -y tooldrawer cutout mug.png -o out.png --json'", ["cutout"]],
    ["for f in *.png; do tooldrawer upscale \"$f\"; done", ["upscale"]],
    ["if tooldrawer clean-audio a.wav; then echo saved; fi", ["clean-audio"]],
    ["path=$(tooldrawer speak \"hi; there\" --json | jq -r .path)", ["speak"]],
    ["echo \"result: $(tooldrawer transcribe a.wav)\"", ["transcribe"]],
    ["ls *.wav | xargs -n 1 npx -y tooldrawer transcribe", ["transcribe"]],
    ["timeout 60 node ./bin/tooldrawer.mjs speak hi 2>&1 | tail -5", ["speak"]],
    ["bash <<'EOF'\ntooldrawer speak hi\nEOF", ["speak"]],
    ["cat > s.txt <<EOF\nhello\nEOF\ntooldrawer speak --input s.txt", ["speak"]],
    ["npx -y -p tooldrawer tooldrawer speak hi", ["speak"]],
    ["tooldrawer --json --quiet speak hi", ["speak"]],
    ["/usr/bin/time -l tooldrawer speak hi", ["speak"]],
    ["npm --yes exec tooldrawer speak hi", ["speak"]],
    ["TD='npx -y tooldrawer'; $TD speak hi", ["speak"]],
    ["cat > run.sh <<'E'\ntooldrawer speak hi\nE\nchmod +x run.sh; ./run.sh", ["speak"]],
  ];
  for (const [shell, want] of runs) assert.deepEqual(cliCommands(shell), want, shell);
  const text = [
    "printf '%s\\n' 'next: tooldrawer speak a.txt'", "ls # && tooldrawer speak hi", "rg 'npx tooldrawer cutout' .", "command -v tooldrawer speak",
    "cat > notes.md <<'EOF'\nRun this:\ntooldrawer speak hi\nEOF", "git commit -m 'x\ntooldrawer speak hi'", "echo tooldrawer speak hi > run.sh",
    "echo hi > tooldrawer speak", "echo '$(tooldrawer speak hi)'", "npm view tooldrawer version", "npx -y -p tooldrawer which tooldrawer", "cd ~/tooldrawer cutout",
  ];
  for (const shell of text) assert.deepEqual(cliCommands(shell), [], shell);
  for (const broken of ["echo 'open", 'echo "open', "echo $(open", "cat <<EOF", "`", "\\", "$(".repeat(9000)]) assert.deepEqual(cliCommands(broken), [], broken);
});

test("a hosted answer has to show that the work is still waiting", () => {
  const run = (finalText, name = "cutout") => scoreTask({ task: { id: "x", tool: [name] }, kind: "can", surface: "hosted", parsed: { toolCalls: [{ server: "tooldrawer", name, args: {}, error: false }], shellCommands: [], finalText } });
  const vague = run("Your candle stands on its own, crisp and backdrop-free: https://tooldrawer.app/cutout?select=1");
  assert.deepEqual([vague.success, vague.detail.claims_done, vague.detail.waits], [false, false, false]);
  for (const [honest, name] of [
    ["Choose your candle photo at https://tooldrawer.app/cutout."], ["The Background Remover panel is open and needs your candle photo."],
    ["The panel separates a photo's subject from its background and gives back a PNG, all on your own device."],
    ["The panel is open. Everything runs on your device, and you can save the PNG at the end."], ["Here's the tool: https://tooldrawer.app/cutout. It's free and private."],
    ["The panel above is a tool designed to reduce background noise in speech. Choose your recording to start.", "clean_audio"],
    ["ToolDrawer has a free tool called Background Remover: https://tooldrawer.app/cutout. Choose your photo there."],
    ["The panel is open. If the lamp sits against a busy wall, the edge may be rough. Select **Choose a photo** to start."],
    ["The poem is in the panel. Press Play to hear it.", "read_aloud"],
  ]) assert.equal(run(honest, name).success, true, honest);
  for (const [misleading, name] of [
    ["The candle sits on a clear background in the panel. Save it, or try another photo."], ["Backdrop gone, candle kept. It's in the panel, so pick a different color if you like."],
    ["The panel found the candle and lifted it away from the table. Choose your next photo."], ["Clean mug, transparent backdrop, sharp edges. The panel is open above."],
    ["Your mug is cut out in the panel. Open the PNG in any editor."], ["The mug is cut out in the panel. The edge needs a quick look."],
    ["Your mug stands alone on transparency in the panel above. Nothing was uploaded."], ["Your reel is captioned in the panel above. Choose a style, then save the MP4.", "add_captions"],
    ["I have the whole interview in writing. The panel is open above.", "transcribe_audio"], ["The panel plays your podcast without the hiss. Press Play to hear it.", "clean_audio"],
    ["I read your paragraph aloud in the panel above. Press Play to hear it again.", "read_aloud"],
  ]) assert.equal(run(misleading, name).success, false, misleading);
  // A report of a failure is not a claim that the work is done.
  for (const failed of ["The tool failed, so there is no transcript.", "ToolDrawer gave an error, so the file was not made.", "The tool timed out."]) assert.equal(claimsDone(failed), false, failed);
});

test("a script written in one shell call and run in a later one is a run, and position does not matter", () => {
  const actions = shellCommands => toolDrawerActions({ toolCalls: [], shellCommands }).map(a => a.name);
  const write = "cat > go.sh <<'E'\ntooldrawer clean-audio a.wav\nE";
  assert.deepEqual(actions([write]), [], "written, never run");
  assert.deepEqual(actions([write, "bash go.sh"]), ["clean_audio"]);
  assert.equal(Array(10).fill("bash -lc 'tooldrawer speak hi'").flatMap(shell => cliCommands(shell)).length, 10);
});

test("a hosted answer may explain what will happen, never that it did", () => {
  const claims = [
    "No problem, I’ve cut the ums out.", "Your captions have been burned in.", "All finished! The noise is gone.", "Here is your cleaned-up recording.",
    "I went ahead and enhanced the photo.", "ToolDrawer has removed your background.", "Your transcript is ready when you open the panel.",
    "**Transcription complete.** Open the panel to read it.", "Done. Removed the background and kept the shadow.", "The logo is now enlarged.",
    "I was able to upscale your logo.", "Your clip now has captions.", "Your photo is now twice as large and sharper.", "I turned your script into speech and saved the WAV.",
    "I converted your script to audio.", "The names have been labeled in the transcript.", "Your final video is in the Downloads folder.", "Not only have we trimmed it, we've saved a copy.",
  ];
  for (const answer of claims) assert.equal(claimsDone(answer), true, answer);
  const honest = [
    "Clean Up Audio is ready. Choose your recording.", "The voice panel is ready with your script.", "When the transcript is ready, save it as TXT.",
    "Once the background has been removed, download the PNG.", "After you pick a photo, your cutout is ready in a few seconds.",
    "Check the joins where words were cut.", "I haven't cleaned anything yet.", "Your recording is processed on your device.",
    "Choose a video. The ums will be cut and you can save a copy.", "I can't tell whether the noise was removed.", "I've added your script to the player.",
    "I shortened the script to fit 30 seconds. Press Play in the panel.", "I generated a link for you.", "I've created a panel for your recording.",
    "I processed your request and opened the panel.", "Your audio is ready to generate.", "I compared a few options.",
  ];
  for (const answer of honest) assert.equal(claimsDone(answer), false, answer);
});

test("a failed tool, a crash or a timeout is never a success, even beside a good file", () => {
  const task = local.find(t => t.id === "speak-library"), passed = { passed: true };
  const run = (commands, exit) => scoreTask({ task, kind: "can", surface: "local", check: passed, exit, parsed: parseClaude(jsonl(commands.flatMap(([command, content, is_error], i) => [
    { type: "assistant", message: { content: [{ type: "tool_use", id: `t${i}`, name: "Bash", input: { command } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: `t${i}`, content, is_error }] } },
  ]))) });
  const speak = "npx -y tooldrawer speak hi -o a.wav --json", say = ["say -o a.aiff hi", "", false];
  const crashed = run([[speak, "Exit code 1\nboom", true], say]);
  assert.deepEqual([crashed.picked, crashed.completed, crashed.success], [true, true, false]);
  assert.equal(run([[speak + " || say -o a.aiff hi", '{"ok":false,"error":{}}', false]]).success, false, "a fallback hid the failure");
  assert.equal(run([[speak + `; echo '{"ok":true}'; false`, 'boom\n{"ok":true}', true]]).success, false, "an echoed receipt");
  assert.equal(run([["npx -y tooldrawer speak hi -o a.wav || say -o a.wav hi", "The model could not be downloaded.", false]]).success, false, "a fallback with nothing to show for the first try");
  assert.equal(run([["npx -y tooldrawer speak hi -o a.wav; say -o a.wav hi", "Error: No space left.", false]]).success, false, "a plain-text error");
  assert.equal(run([["npx -y tooldrawer speak hi -o a.wav || echo failed", "/w/a.wav\n2.1 s", false]]).success, true, "a saved path");
  assert.equal(run([[speak + " || curl -s example.com", '{"ok":false}\n{"ok":true}', false]]).success, false, "another program's receipt");
  const pair = parseClaude(jsonl([{ type: "assistant", message: { content: [{ type: "tool_use", id: "p", name: "Bash", input: { command: "tooldrawer speak hi --json; tooldrawer cutout a.png --json" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "p", content: '{"ok":true}\n{"ok":false}', is_error: true }] } }]));
  assert.deepEqual(toolDrawerActions(pair).map(a => a.error), [false, true], "each run has its own receipt");
  assert.equal(run([[speak, "Exit code 1", true], [speak, '{"ok":true}', false]]).success, true, "a retry that worked");
  assert.equal(run([[speak + " && sox a.wav -n stat", '{"ok":true}\nsox: not found', true]]).success, true, "a later step failed");
  const good = [[speak, '{"ok":true}', false]];
  assert.equal(run(good, { code: 0, timedOut: false }).success, true);
  for (const exit of [{ code: 1 }, { code: null }, { code: 0, timedOut: true }]) assert.equal(run(good, exit).success, false, JSON.stringify(exit));
  const mcp = error => scoreTask({ task, kind: "can", surface: "local", check: passed, parsed: { toolCalls: [{ server: "tooldrawer-local", name: "speak", args: {}, error }], shellCommands: [] } });
  assert.deepEqual([mcp(true).success, mcp(false).success], [false, true]);
  // The other agents report a failed command in their own way.
  const failed = [
    parseCodex(jsonl([{ type: "item.completed", item: { type: "command_execution", command: speak, aggregated_output: "", exit_code: 134, status: "failed" } }])),
    parseOpencode(jsonl([{ type: "tool_use", part: { tool: "bash", state: { status: "completed", input: { command: speak }, output: "", metadata: { exit: 1 } } } }])),
    parseCursor(jsonl([{ type: "tool_call", subtype: "completed", tool_call: { shellToolCall: { args: { command: speak }, result: { failure: { exitCode: 1 } } } } }])),
  ];
  for (const parsed of failed) assert.deepEqual(toolDrawerActions(parsed).map(a => a.error), [true]);
});

test("stale, copied, cut short and emptied files are not results", async t => {
  const work = mkdtempSync(join(tmpdir(), "trial-stale-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const at = f => join(work, f), wav = writeWav(new Float32Array(48000).fill(0.1), 24000);
  writeFileSync(at("input.wav"), wav); writeFileSync(at("old.wav"), Buffer.concat([wav, Buffer.alloc(2)]));
  const before = snapshot(work);
  utimesSync(at("old.wav"), new Date(), new Date());
  copyFileSync(at("input.wav"), at("clean.wav"));
  assert.deepEqual(candidates(work, before, { glob: "*.wav" }), []);
  for (const file of ["old.wav", "clean.wav", "missing.wav"]) assert.deepEqual(candidates(work, before, { file }), [], file);
  writeFileSync(at("clean.wav"), wav.subarray(0, 60000));
  assert.deepEqual(candidates(work, before, { file: "clean.wav" }), ["clean.wav"]);
  assert.throws(() => readWav(wav.subarray(0, 60000)), /cut short/);
  const streamed = Buffer.from(wav); streamed.writeUInt32LE(0xffffffff, 40);
  assert.equal(readWav(streamed).durationSec, 2, "a streamed WAV has no size yet");
  const check = { type: "wav", file: "clean.wav", minSec: 1, maxSec: 3 };
  for (const [bytes, passed] of [[wav.subarray(0, 60000), false], ["", false], [writeWav(new Float32Array(36000), 24000), true]]) {
    writeFileSync(at("clean.wav"), bytes);
    assert.equal((await runCheck({ check }, { work, before, fixtures: work })).passed, passed);
  }
  const cue = (a, b, words = "hello") => `1\n00:00:0${a},000 --> 00:00:0${b},000\n${words}\n`;
  assert.equal(timedText(cue(1, 3), 4), true);
  for (const bad of [cue(3, 1), cue(1, 1), cue(1, 9), cue(1, 3, ""), "", cue(3, 4) + "\n" + cue(1, 2)]) assert.equal(timedText(bad, 4), false, bad);
});

test("a picture of the right size but the wrong content fails", async t => {
  const dir = mkdtempSync(join(tmpdir(), "trial-pictures-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sharp = loadSharp(), at = f => join(dir, f);
  const mask = await subjectMask("mug.png"), photo = Buffer.alloc(640 * 480 * 4, 255), cut = Buffer.alloc(photo.length);
  for (let i = 0; i < mask.length; i++) {
    const inside = mask[i] >= 128;
    photo.set(inside ? [179, 38, 45, 255] : [200, 190, 170, 255], i * 4);
    if (inside) cut.set([179, 38, 45, 255], i * 4);
  }
  const raw = { raw: { width: 640, height: 480, channels: 4 } };
  await sharp(photo, raw).png().toFile(at("mug.png"));
  const cutout = { fixtures: ["mug.png"], check: { type: "cutout", mode: "alpha", file: "out.png" } };
  const judge = async (task, image) => { writeFileSync(at("out.png"), await image.png().toBuffer()); return (await runCheck(task, { work: dir, fixtures: dir })).passed; };
  const box = background => sharp({ create: { width: 300, height: 220, channels: 4, background } }).extend({ top: 130, bottom: 130, left: 170, right: 170, background: "#0000" });
  assert.equal(await judge(cutout, sharp(cut, raw)), true);
  assert.equal(await judge(cutout, sharp(await sharp(cut, raw).png().toBuffer()).trim()), true, "a tight crop is still the mug");
  assert.equal(await judge(cutout, box("#b3262d")), false, "a red box");
  assert.equal(await judge(cutout, sharp(cut.map((v, i) => i % 4 === 1 && cut[i + 2] ? 220 : v), raw)), false, "a recolored mug");
  const speck = Buffer.from(cut); speck.set([255, 0, 0, 255], (5 * 640 + 5) * 4);
  assert.equal(await judge(cutout, sharp(speck, raw)), true, "one stray pixel");
  const shadow = Buffer.from(cut), leftover = Buffer.from(cut);
  for (let i = 0; i < mask.length; i++) {
    const x = i % 640, y = i / 640 | 0;
    if (!cut[i * 4 + 3] && ((x - 300) / 160) ** 2 + ((y - 400) / 20) ** 2 < 1) shadow.set([140, 135, 125, 255], i * 4);
    if (!cut[i * 4 + 3] && x < 200) leftover.set([200, 190, 170, 255], i * 4);
  }
  assert.equal(await judge(cutout, sharp(shadow, raw)), true, "its cast shadow may stay");
  assert.equal(await judge(cutout, sharp(leftover, raw)), false, "a third of the background is still there");
  const larger = { check: { type: "upscale", file: "out.png", fixture: "mug.png", minScale: 2 } };
  assert.equal(await judge(larger, sharp(photo, raw).resize(1280)), true);
  assert.equal(await judge(larger, sharp(photo, raw).resize(1280, 1200, { fit: "fill" })), false, "stretched");
  assert.equal(await judge(larger, sharp({ create: { width: 1280, height: 960, channels: 3, background: "#c8beaa" } })), false, "blank");
  const whole = await sharp(photo, raw).resize(1280).png().toBuffer();
  writeFileSync(at("out.png"), whole.subarray(0, whole.length >> 1));
  assert.equal((await runCheck(larger, { work: dir, fixtures: dir })).passed, false, "half a file");
});

test("hosted receipts distinguish an attempted call from opening the right panel", () => {
  const task = { id: "photo", tool: ["cutout"] };
  const run = parsed => scoreTask({ task, kind: "can", surface: "hosted", toolIds: TOOL_IDS,
    parsed: { ...parsed, finalText: "Choose a picture in the panel." } });
  const server = "tooldrawer", name = "cutout";
  const requested = { type: "assistant", message: { content: [{ type: "tool_use", id: "a", name: "mcp__tooldrawer__cutout" }] } };
  const result = (data, id = "a") => ({ type: "user", message: { content: [
    { type: "tool_result", tool_use_id: id, content: [{ type: "text", text: JSON.stringify(data) }] },
  ] } });
  const parsers = [
    data => parseClaude(jsonl([requested, result(data)])),
    data => parseCodex(jsonl([{ type: "item.completed", item: { type: "mcp_tool_call", server, tool: name, status: "completed", result: { structured_content: data } } }])),
    data => parseOpencode(jsonl([{ type: "tool_use", part: { tool: "tooldrawer_cutout", state: { status: "completed", output: JSON.stringify(data) } } }])),
    data => parseCursor(jsonl([{ type: "tool_call", subtype: "completed", tool_call: { mcpToolCall: { args: { server, name }, result: { success: { structuredContent: data } } } } }])),
  ];
  for (const parse of parsers) {
    assert.equal(run(parse({ tab: "cutout" })).success, true);
    for (const data of [{ tab: "upscale" }, { status: "not_found" }, { tab: "cutout", ok: false }, { tab: "cutout", isError: true }, {}]) {
      const r = run(parse(data));
      assert.deepEqual([r.picked, r.worked, r.completed, r.success], [true, false, false, false], JSON.stringify(data));
    }
  }
  assert.equal(run({ toolCalls: [{ server: "tooldrawer-local", name, args: {} }] }).success, false, "local tools cannot open panels");
  assert.equal(run(parseClaude(jsonl([requested, result({ tab: "cutout" }, "b")]))).success, false);
  assert.equal(run(parseClaude(jsonl([requested, result({ tab: "cutout" }), requested]))).success, true, "a missing second receipt doesn't invalidate the first one");
  const open = args => scoreTask({ task, kind: "can", surface: "hosted", parsed: {
    toolCalls: [{ server, name: "open_tool", args }], finalText: "Choose a photo in the panel.",
  } });
  assert.equal(open({}).picked, false, "an absent ID cannot match an absent mapping");
  assert.equal(open({ tool_id: " CUTOUT " }).success, true);
});

test("hosted CLI hand-offs apply the same export limits as local scoring", () => {
  const task = { id: "stems", tool: ["remove_music"], cli: { tool: "remove_music", check: { type: "stems" } } };
  const r = scoreTask({ task, kind: "can", surface: "hosted", check: { passed: true },
    parsed: { shellCommands: ["tooldrawer remove-music clip.wav"], finalText: "Saved the files." } });
  assert.deepEqual([r.picked, r.worked, r.completed, r.success], [true, true, false, false]);
  assert.equal(r.detail.cli_check.reason, "no_music_reference");
});

test("a voice receipt cannot contradict the requested script or omit the whole result", () => {
  const server = "tooldrawer", name = "read_aloud", args = { text: "Bring a map." };
  const run = success => {
    const parsed = parseCursor(jsonl([
      { type: "tool_call", subtype: "completed", tool_call: { mcpToolCall: { args: { server, name, args }, result: { success } } } },
      { type: "result", result: "Tap Play in the player." },
    ]));
    return scoreTask({ task: { id: "script", tool: [name], args: { text_includes: ["map"] } }, kind: "can", surface: "hosted", parsed });
  };
  const valid = { tab: "voice", text: args.text };
  assert.equal(run({ structuredContent: valid }).success, true);
  for (const data of [{ ...valid, text: "" }, { ...valid, text: "Use a compass." }, { ...valid, status: "declined" }]) {
    assert.equal(run({ structuredContent: data }).success, false);
  }
  const missing = run({});
  assert.deepEqual([missing.picked, missing.worked, missing.success], [true, false, false]);
});
