// Generated personal skill: 11-tool coverage, MCP-first guidance, cannot-do
// boundaries, YAML front matter, size, and host install paths.
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import { UPSCALE_SCALE } from "../src/shared/real-upscale.js";
import { renderSkill, skillRoots } from "../src/install-skill.mjs";

const YAML_UNSAFE = /:(?:\s|$)|(?:^|\s)#/;
const CLI_NAMES = LOCAL_TOOLS.map((tool) => tool.cliName).sort();

describe("installed personal skill", () => {
  const guide = renderSkill();
  const description = guide.match(/^description: (.+)$/m)?.[1] ?? "";
  const body = guide.split("<!-- tooldrawer-install ")[0];

  it("stays under 1 KB with valid one-line YAML and an ownership marker", () => {
    assert.match(guide, /^---\nname: tooldrawer\ndescription: .+\n---\n/);
    assert.equal(description.includes("\n"), false);
    assert.equal(YAML_UNSAFE.test(description), false, description);
    assert.ok(Buffer.byteLength(guide) < 1000, `${Buffer.byteLength(guide)} bytes`);
    assert.ok(guide.startsWith(body));
    assert.match(guide, /<!-- tooldrawer-install [a-f0-9]{64} -->\n$/);
  });

  it("covers all 11 local tools with a worked video handoff", () => {
    assert.equal(LOCAL_TOOLS.length, 11);
    const examples = [...guide.matchAll(/^    tooldrawer (\S+) /gm)].map((match) => match[1]);
    const groups = [...guide.matchAll(/^- (?:Audio|Images|Video|Text|Other) — (.+)$/gm)].flatMap((match) => match[1].split(" "));
    const others = guide.match(/^Other\n(.+)$/m)?.[1].split(" ") ?? [];
    assert.deepEqual([...examples, ...groups, ...others].sort(), CLI_NAMES);
    assert.match(guide, /reframe-video .* -o tall.mp4.*\n +tooldrawer add-captions tall.mp4/);
    for (const family of [
      /voiceover/i,
      /transcripts? or subtitles/i,
      /speakers/i,
      /hiss or fan noise/i,
      /music-bed/i,
      /ums fillers and pauses/i,
      /captions/i,
      /9:16 reframe/i,
      /highlights/i,
      /transparent PNG cutouts/i,
    ]) {
      assert.match(description, family);
    }
  });

  it("advertises the default enlargement used by the local upscaler", () => {
    const advertised = description.match(/\b(\d+)x upscale\b/i);
    assert.ok(advertised, description);
    assert.equal(Number(advertised[1]), UPSCALE_SCALE);
  });

  it("tells agents to call MCP on a local file instead of writing scripts", () => {
    assert.match(guide, /Prefer MCP/);
    assert.match(guide, /Do not write ffmpeg scripts/);
    assert.match(guide, /--offline.*--json/);
    assert.match(guide, /tooldrawer schema transcribe/);
    assert.doesNotMatch(description, /Local offline media CLI/i);
  });

  it("states clear cannot-do boundaries for the installed-100 controls", () => {
    assert.match(description, /Do not use for/);
    for (const family of [
      /voice cloning/i,
      /translation/i,
      /writing/i,
      /code/i,
      /PDFs/i,
      /trim-to-time/i,
      /generating images or music/i,
    ]) {
      assert.match(description, family);
    }
  });

  it("writes each host's native skill folder plus the shared ~/.agents guide", () => {
    const home = homedir();
    const keys = ["CODEX_HOME", "GEMINI_CLI_HOME", "CLAUDE_CONFIG_DIR", "COPILOT_HOME"];
    const prev = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    try {
      for (const key of keys) delete process.env[key];
      assert.deepEqual(skillRoots("claude-desktop"), []);
      assert.deepEqual(skillRoots("claude-code"), [resolve(home, ".claude")]);
      assert.deepEqual(skillRoots("codex"), [resolve(home, ".codex"), resolve(home, ".agents")]);
      assert.deepEqual(skillRoots("gemini"), [resolve(home, ".gemini"), resolve(home, ".agents")]);
      assert.deepEqual(skillRoots("cursor"), [join(home, ".cursor"), resolve(home, ".agents")]);
      assert.deepEqual(skillRoots("vscode"), [resolve(home, ".agents")]);
    } finally {
      for (const [key, value] of Object.entries(prev)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("honors CODEX_HOME, GEMINI_CLI_HOME, CLAUDE_CONFIG_DIR and COPILOT_HOME", () => {
    const home = homedir();
    const prev = {
      CODEX_HOME: process.env.CODEX_HOME,
      GEMINI_CLI_HOME: process.env.GEMINI_CLI_HOME,
      CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
      COPILOT_HOME: process.env.COPILOT_HOME,
    };
    try {
      process.env.CODEX_HOME = "/tmp/td-codex-home";
      process.env.GEMINI_CLI_HOME = "/tmp/td-gemini-home";
      process.env.CLAUDE_CONFIG_DIR = "/tmp/td-claude-home";
      process.env.COPILOT_HOME = "/tmp/td-copilot-home";
      assert.deepEqual(skillRoots("codex"), [resolve("/tmp/td-codex-home"), resolve(home, ".agents")]);
      assert.deepEqual(skillRoots("gemini"), [resolve("/tmp/td-gemini-home", ".gemini"), resolve(home, ".agents")]);
      assert.deepEqual(skillRoots("claude-code"), [resolve("/tmp/td-claude-home")]);
      assert.deepEqual(skillRoots("vscode"), [resolve("/tmp/td-copilot-home"), resolve(home, ".agents")]);
    } finally {
      for (const [key, value] of Object.entries(prev)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
