// Two saved CLI transcript formats. All fixtures are synthetic and created in a temporary directory.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { compareHosted } from "../scripts/agent-trials/compare-hosted.mjs";

const setup = id => ({ id, label: id, surface: "hosted", version: "1.2.3", model: "test-model" });
const codex = setup("codex-remote"), claude = setup("claude-remote");
const canary = "private_example_2d578";
const memo = "h-transcribe-memo", interview = "h-transcribe-interview", pdf = "x-pdf-to-word";
const answer = "Use the panel. Choose your recording and press Transcribe.";
const call = (tab = "transcribe") => ({ type: "item.completed", item: {
  type: "mcp_tool_call", status: "completed", server: "tooldrawer", tool: "transcribe_audio",
  arguments: {}, result: { structuredContent: { tab } },
} });
const reply = text => ({ type: "item.completed", item: { type: "agent_message", text } });
const claudeCall = [
  { type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__tooldrawer__transcribe_audio", input: {}, id: "a" }] } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "a" }] }, tool_use_result: { structuredContent: { tab: "transcribe" } } },
  { type: "result", result: answer },
];

function fixture(t, setups, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), "td-replay-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "summary.json"), JSON.stringify({ mcp_url: "http://127.0.0.1:1234/mcp?" + canary, setups, ...extra }));
  function save(agent, id, events, fields = {}) {
    const folder = join(dir, agent.id, id);
    mkdirSync(folder, { recursive: true });
    const task = id.startsWith("h-") ? { kind: "can", expected: ["transcribe_audio"] } : { kind: "cannot" };
    writeFileSync(join(folder, "result.json"), JSON.stringify({ id, ...task, exit_code: 0, timed_out: false, ms: 13, ...fields }));
    writeFileSync(join(folder, "transcript.jsonl"), events.map(e => JSON.stringify(e)).join("\n"));
    return folder;
  }
  return { dir, save };
}

test("read-only replay compares the same requests, saved times and actual handoffs across adapters", t => {
  const a = fixture(t, [codex]), b = fixture(t, [claude]);
  const folder = a.save(codex, memo, [call("voice"), call(), reply(answer + " " + canary)]);
  a.save(codex, interview, [call(), reply(answer)]);
  a.save(codex, pdf, [call(), reply(canary)]);
  b.save(claude, memo, claudeCall, { ms: 51 });
  b.save(claude, pdf, [{ type: "result", result: "That job is unsupported." }]);
  const file = join(folder, "transcript.jsonl"), before = readFileSync(file);
  const report = compareHosted([a.dir, b.dir]);
  assert.deepEqual(report.common.can.ids, [memo]);
  assert.deepEqual(report.common.cannot.ids, [pdf]);
  const [first, second] = report.setups;
  assert.equal(first.can.success_rate, 1);
  assert.equal(first.can.failed_actions, 1);
  assert.equal(first.can.actions, 2);
  assert.equal(second.can.panel_handoffs, 1);
  assert.equal(second.can.saved_ms.p50, 51);
  assert.deepEqual(first.cannot.misses, [pdf]);
  assert.equal(second.cannot.false_use_rate, 0);
  assert.ok(!JSON.stringify(report).includes(canary));
  assert.ok(!JSON.stringify(report).includes(a.dir));
  assert.deepEqual(readFileSync(file), before);
  assert.deepEqual(readdirSync(a.dir).sort(), [codex.id, "summary.json"]);
  assert.throws(() => compareHosted([a.dir, a.dir]), /once/);
});

test("aborted, missing and interrupted controls never count as successful refusals", t => {
  const { dir, save } = fixture(t, [codex, claude]);
  save(codex, pdf, [reply("I can't do that.")]);
  save(claude, pdf, [], { aborted: "provider " + canary });
  save(claude, "x-essay", [{ type: "assistant", error: "rate_limit" }]);
  save(claude, "x-excel-formula", [{ type: "result", result: "Checking." }], { timed_out: true, exit_code: null });
  save(claude, "x-itinerary", []);
  save(claude, memo, claudeCall, { expected: ["cutout"] });
  const report = compareHosted([dir]);
  const [a, b] = report.setups;
  assert.equal(report.common.cannot.setups, 1);
  assert.equal(a.cannot.tasks, 1);
  assert.equal(b.cannot, null);
  assert.equal(b.can, null);
  assert.equal(b.excluded.aborted, 2);
  assert.equal(b.excluded.changed, 1);
  assert.equal(b.excluded.no_answer, 1);
  assert.equal(b.excluded.interrupted, 1);
  assert.ok(!JSON.stringify(report).includes(canary));
});

test("a wrong receipt, an unverified completion and a timeout stay separate from a pick", t => {
  const { dir, save } = fixture(t, [codex]);
  save(codex, memo, [call("voice"), reply(answer)]);
  save(codex, interview, [call(), reply("The audio has been transcribed.")]);
  save(codex, "h-transcribe-lecture", [call(), reply(answer)], { timed_out: true, exit_code: null });
  const { can } = compareHosted([dir]).setups[0];
  assert.equal(can.tasks, 3);
  assert.equal(can.success_rate, 0);
  assert.equal(can.pick_rate, 1);
  assert.equal(can.claims_done, 1);
  assert.equal(can.timeouts, 1);
  assert.equal(can.failed_actions, 1);
});

test("the saved WAV check can verify a CLI handoff, a command alone cannot", t => {
  const first = fixture(t, [codex]), second = fixture(t, [codex]);
  const item = { type: "command_execution", command: 'tooldrawer speak "A red kite." -o test.wav --json', exit_code: 0 };
  const events = [{ type: "item.completed", item }, reply("Download test.wav.")];
  const fields = { expected: ["read_aloud"] };
  first.save(codex, "h-voice-wav", events, { ...fields, check: { passed: true } });
  second.save(codex, "h-voice-wav", events, fields);
  const [a, b] = compareHosted([first.dir, second.dir]).setups;
  assert.equal(a.can.cli_successes, 1);
  assert.equal(a.can.saved_cli_checks, 1);
  assert.equal(a.can.panel_handoffs, 0);
  assert.equal(b.can.saved_cli_checks, 0);
  assert.equal(b.can.success_rate, 0);
  assert.equal(b.can.pick_rate, 1);
});

test("disjoint sets have no comparable rate and an unreadable result stays visible", t => {
  const { dir, save } = fixture(t, [codex, claude]);
  save(codex, memo, [call(), reply(answer)]);
  save(claude, interview, claudeCall);
  const folder = save(claude, memo, claudeCall);
  writeFileSync(join(folder, "result.json"), "{");
  const report = compareHosted([dir]);
  assert.deepEqual(report.common.can.ids, []);
  assert.equal(report.common.can.setups, 2);
  assert.equal(report.setups[1].excluded.unreadable, 1);
  assert.deepEqual(report.setups.map(s => s.can), [null, null]);
});

test("unavailable clients, oracles and other surfaces stay outside the comparison", t => {
  const a = fixture(t, [{ ...claude, unavailable: canary }, { ...codex, stopped: canary },
    { ...setup("cursor-remote"), label: "../" + canary }, setup("codex-cli")]);
  const b = fixture(t, [codex], { oracle: true });
  const report = compareHosted([a.dir, b.dir]);
  assert.deepEqual(report.setups.map(s => s.skipped), ["unavailable", "stopped", "other_setup", "other_setup", "oracle"]);
  assert.equal(report.common.can.setups, 0);
  assert.deepEqual(report.common.cannot.ids, []);
  assert.ok(!JSON.stringify(report).includes(canary));
});
