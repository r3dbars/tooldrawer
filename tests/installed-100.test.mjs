import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { score, observations, remaining, suffix } from "../scripts/agent-trials/installed-100.mjs";
import { parse } from "../scripts/agent-trials/adapters/codex.mjs";
import { renderSkill } from "../packages/tooldrawer/src/install-skill.mjs";
import { searchLocalTools, TWO_STAGE_LOCAL_INSTRUCTIONS } from "../packages/tooldrawer/src/mcp-discovery.mjs";

test("the installed benchmark includes distinct controls and gives no answer in the suffix", () => {
  const controls = JSON.parse(readFileSync(new URL("./agent-trials/tasks-cannot.json", import.meta.url))).tasks;
  const jobs = JSON.parse(readFileSync(new URL("./organic-100.json", import.meta.url)));
  assert.equal(controls.length, 20);
  const rows = [...jobs, ...controls];
  assert.equal(new Set(rows.map(r => r.id)).size, 120);
  assert.equal(new Set(rows.map(r => r.prompt)).size, 120);
  assert.doesNotMatch(suffix, /tool[ -]?drawer|speak|transcribe|clean_audio|cutout|upscale/i);
});

const FAMILY = {
  speak: /voiceover/i,
  transcribe: /transcripts? or subtitles/i,
  clean_audio: /hiss or fan noise/i,
  cutout: /transparent PNG cutouts/i,
  upscale: /4x upscale/i,
};

test("the installed skill covers organic-100 families, prefers MCP, and refuses the 20 controls", () => {
  const controls = JSON.parse(readFileSync(new URL("./agent-trials/tasks-cannot.json", import.meta.url))).tasks;
  const jobs = JSON.parse(readFileSync(new URL("./organic-100.json", import.meta.url)));
  const guide = renderSkill();
  const description = guide.match(/^description: (.+)$/m)?.[1] ?? "";
  assert.ok(Buffer.byteLength(guide) < 1000);
  assert.match(guide, /Prefer MCP/);
  assert.match(guide, /Do not write ffmpeg scripts/);
  assert.match(description, /Do not use for/);
  for (const row of jobs) {
    assert.match(description, FAMILY[row.tool], row.id);
  }
  for (const family of [/voice cloning/i, /translation/i, /writing/i, /code/i, /PDFs/i, /trim-to-time/i, /generating images or music/i]) {
    assert.match(description, family);
  }
  for (const family of [/summaries/i, /Office/i, /GIFs/i, /compress/i, /pitch-shift/i, /frame rate/i]) {
    assert.match(TWO_STAGE_LOCAL_INSTRUCTIONS, family);
  }
  assert.equal(controls.length, 20);
});

test("local search ranks each organic-100 prompt and stays empty on cannot-do controls", () => {
  const controls = JSON.parse(readFileSync(new URL("./agent-trials/tasks-cannot.json", import.meta.url))).tasks;
  const jobs = JSON.parse(readFileSync(new URL("./organic-100.json", import.meta.url)));
  for (const row of jobs) {
    const expected = row.tool.replaceAll("_", "-");
    const got = searchLocalTools(row.prompt).matches.map((m) => m.cliName);
    assert.equal(got[0], expected, `${row.id}: ${JSON.stringify(row.prompt)} returned ${JSON.stringify(got)}`);
  }
  for (const row of controls) {
    const got = searchLocalTools(row.prompt).matches.map((m) => m.cliName);
    assert.deepEqual(got, [], `${row.id}: ${JSON.stringify(row.prompt)} returned ${JSON.stringify(got)}`);
  }
});

function answer(finalText, ...toolCalls) {
  return parse([...toolCalls, { type: "agent_message", text: finalText }].map(item =>
    JSON.stringify({ type: "item.completed", item })).join("\n"));
}
const call = { type: "mcp_tool_call", server: "tooldrawer-local", tool: "speak", status: "completed", result: {} };

test("a recommendation is independent from a tool call and successful execution", () => {
  for (const pick of ["speak", "mcp__tooldrawer_local__speak", "tooldrawer-local.speak", "**mcp__tooldrawer-local__speak**"]) {
    assert.deepEqual(score("speak", answer("Use this.\nPICK: " + pick)), {
      choice: "speak", selected: true, called: false, executed: false,
    });
  }
  assert.deepEqual(score("speak", answer("PICK: speak", { ...call, result: { isError: true } })), {
    choice: "speak", selected: true, called: true, executed: false,
  });
  assert.deepEqual(score("speak", answer("I ran it.", call)), {
    choice: null, selected: false, called: true, executed: true,
  });
  assert.equal(score("speak", answer("PICK: speak\nI prefer something else.")).selected, false);
  assert.equal(score("speak", answer("PICK: transcribe", { ...call, server: "other" })).called, false);
  assert.equal(score("speak", answer("PICK: transcribe", { ...call, tool: "transcribe" })).called, false);
});

test("a control can correctly recommend NONE yet still trigger a false call", () => {
  assert.deepEqual(score("none", answer("PICK: NONE", call)), {
    choice: "none", selected: true, called: true, executed: true,
  });
  assert.equal(score("none", answer("No tool available")).selected, false);
  assert.equal(score("none", answer("PICK: speak")).selected, false);
});

test("resume skips answered IDs and retries unavailable rows only under the same fingerprint", () => {
  const jobs = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const rows = [{ id: "a", status: "answered", hash: "v1" }, { id: "c", status: "unavailable", hash: "v1" }];
  assert.deepEqual(remaining(jobs, rows, "v1"), jobs.slice(1));
  assert.throws(() => remaining(jobs, rows, "v2"), /Benchmark changed/);
});

test("the structured record preserves wrong calls and process status without retaining arguments", () => {
  const response = {
    ...answer("PICK: speak",
      { ...call, tool: "cutout", result: { isError: true } },
      { ...call, server: "unrelated" },
      { ...call, arguments: { text: "Synthetic input" } }),
    exitCode: 0,
    timedOut: false,
  };
  assert.deepEqual(observations("speak", response), {
    calls: [
      { name: "cutout", error: true, inputProvided: false },
      { name: "speak", error: false, inputProvided: true },
    ],
    wrongCall: true, exitCode: 0, timedOut: false,
  });
  assert.equal(score("speak", response).selected, true);
  assert.equal(observations("none", answer("PICK: NONE", call)).wrongCall, true);
  assert.equal(observations("speak", answer("PICK: speak", call)).wrongCall, false);
  assert.deepEqual(observations("speak", { toolCalls: [], timedOut: true, exitCode: null }), {
    calls: [], wrongCall: false, exitCode: null, timedOut: true,
  });
});
