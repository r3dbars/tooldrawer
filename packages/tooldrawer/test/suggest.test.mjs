import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import { runCli } from "../src/cli.mjs";
import { OTHER_NAMES } from "../src/shared/tool-names.js";
import { UTILITY_COMMANDS, retiredCommand, suggestCommand, websiteOnly } from "../src/suggest.mjs";

async function invokeCli(args) {
  let stdout = "";
  let stderr = "";
  const code = await runCli(args, {
    stdout: { write(chunk) { stdout += chunk; } },
    stderr: { write(chunk) { stderr += chunk; } },
  });
  return { code, stdout, stderr };
}

describe("command suggestion and typo correction", () => {
  it("corrects plausible close misses, transpositions and aliases across commands", () => {
    const cases = [
      // Utility command transpositions, deletions, aliases and prefixes
      ["lsit", "list"],
      ["lits", "list"],
      ["ilst", "list"],
      ["lst", "list"],
      ["hlep", "help"],
      ["hepl", "help"],
      ["ehlp", "help"],
      ["hlp", "help"],
      ["halp", "help"],
      ["mpc", "mcp"],
      ["mcpp", "mcp"],
      ["server", "mcp"],
      ["stdio", "mcp"],
      ["run-batch", "batch"],
      ["run_batch", "batch"],
      ["run-batc", "batch"],
      ["btach", "batch"],
      ["bathc", "batch"],
      ["bacth", "batch"],
      ["batc", "batch"],
      ["capabilities", "schema"],
      ["capabilites", "schema"],
      ["scema", "schema"],
      ["shcema", "schema"],
      ["scheam", "schema"],
      ["cahe", "cache"],
      ["cahce", "cache"],
      ["acche", "cache"],
      ["cach", "cache"],
      ["models", "cache"],
      ["instal", "install"],
      ["instlal", "install"],
      ["intsall", "install"],
      ["setup", "install"],
      ["dcotor", "doctor"],
      ["doctro", "doctor"],
      ["doctr", "doctor"],
      ["docter", "doctor"],
      ["status", "doctor"],
      ["versoin", "version"],
      ["vesrion", "version"],
      ["verison", "version"],
      ["verson", "version"],

      // Tool command typos, transpositions, aliases, formatting and safe prefixes
      ["spek", "speak"],
      ["spaek", "speak"],
      ["speka", "speak"],
      ["speek", "speak"],
      ["pseak", "speak"],
      ["--speak", "speak"],
      ["voice", "speak"],
      ["vioce", "speak"],
      ["voce", "speak"],
      ["text-to-spech", "speak"],
      ["text2speech", "speak"],
      ["transcibe", "transcribe"],
      ["trancribe", "transcribe"],
      ["transcrbie", "transcribe"],
      ["trnascribe", "transcribe"],
      ["transcirbe", "transcribe"],
      ["trancibe", "transcribe"],
      ["trans", "transcribe"],
      ["speech2text", "transcribe"],
      ["cutot", "cutout"],
      ["cutuot", "cutout"],
      ["ctuout", "cutout"],
      ["cut-out", "cutout"],
      ["backgroud-remover", "cutout"],
      ["no-bg", "cutout"],
      ["upscal", "upscale"],
      ["upsclae", "upscale"],
      ["uspcale", "upscale"],
      ["upsca", "upscale"],
      ["image-upscalr", "upscale"],
      ["clean-audo", "clean-audio"],
      ["clena-audio", "clean-audio"],
      ["clena-audo", "clean-audio"],
      ["CLEAN_AUDIO", "clean-audio"],
      ["clean-aud", "clean-audio"],
      ["clean", "clean-audio"],
      ["denoise", "clean-audio"],
      ["denoiser", "clean-audio"],
      ["edit-vido", "edit-video"],
      ["edit-vidoe", "edit-video"],
      ["edti-video", "edit-video"],
      ["edti-vido", "edit-video"],
      ["edit-vid", "edit-video"],
      ["remove-filers", "edit-video"],
      ["add-captins", "add-captions"],
      ["add-captoins", "add-captions"],
      ["add-caption", "add-captions"],
      ["ad-captions", "add-captions"],
      ["addCaptions", "add-captions"],
      ["add-cap", "add-captions"],
      ["caption", "add-captions"],
      ["reframe", "reframe-video"],
      ["refram", "reframe-video"],
      ["reframe-vido", "reframe-video"],
      ["rerfame-video", "reframe-video"],
      ["9:16 vido", "reframe-video"],
      ["find-mometns", "find-moments"],
      ["find-moment", "find-moments"],
      ["fnid-moments", "find-moments"],
      ["find-mom", "find-moments"],
      ["identify-spekers", "identify-speakers"],
      ["identify-spekaers", "identify-speakers"],
      ["identify-speaker", "identify-speakers"],
      ["identfy-spekers", "identify-speakers"],
      ["identify-sp", "identify-speakers"],
      ["diarizaton", "identify-speakers"],
      ["remove-msuic", "remove-music"],
      ["remove-msic", "remove-music"],
      ["remvoe-music", "remove-music"],
      ["remvoe-msuic", "remove-music"],
      ["remove-mus", "remove-music"],
      ["vocal-isolaton", "remove-music"],
    ];

    for (const [typed, expected] of cases) {
      assert.equal(suggestCommand(typed), expected, `"${typed}" should suggest "${expected}"`);
    }
  });

  it("refuses misleading suggestions for unrelated, generic, negated and unsupported requests", () => {
    const unsupported = [
      // Previously misled into mcp / doctor / batch / list / help / cache via short aliases or distance-2 collisions
      "audio",
      "studio",
      "radio",
      "stdin",
      "merge",
      "strip",
      "cp",
      "mc",
      "mp",
      "map",
      "scp",
      "tcp",
      "cmp",
      "static",
      "stats",
      "state",
      "click",
      "clock",
      "chunk",
      "crack",
      "pitch",
      "patch",
      "watch",
      "match",
      "catch",
      "fetch",
      "branch",
      "hello",
      "shell",
      "light",
      "limit",
      "first",
      "loops",
      "modes",
      "module",
      "step",
      "steps",
      "sender",
      "solver",
      "ache",

      // Previously misled into media tools via short model aliases, rhyming pairs, or short prefixes
      "scene",
      "scenes",
      "scent",
      "sheet",
      "secret",
      "socket",
      "clear",
      "output",
      "stdout",
      "speed",
      "speaker",
      "slice",
      "sketch",
      "peak",
      "scale",
      "removing",
      "cut",
      "doc",
      "ide",
      "bat",
      "ins",
      "rem",
      "remove",
      "find",
      "edit",
      "identify",

      // Multi-word unsupported, reversed orientation, and negated requests
      "remove voice",
      "remove ui",
      "remove us",
      "remove long",
      "remove magic",
      "strip magic",
      "find score",
      "blur captions",
      "add options",
      "read cloud",
      "16:9 video",
      "crop to 16:9",
      "4:3 video",
      "uninstall",
      "un-install",
      "uninstal",
      "unclean",
      "no captions",
      "no subtitles",
      "no voice",
      "no music",

      // Unsupported tasks and retired commands
      "translate",
      "compress",
      "resize",
      "crop",
      "rotate",
      "watermark",
      "voice-clone",
      "clone",
      "dub",
      "pdf",
      "mp3",
      "mp4",
      "ocr",
      "redact",
      "convert-image",
      "image-info",
      "youtube",
      "youtube-transcript",
      "edit-audio",
      "blur-faces",
      "split-song",

      // Edge inputs and inherited Object properties
      "",
      "   ",
      "---",
      "12345",
      "constructor",
      "__proto__",
      "toString",
      "a".repeat(500),
    ];

    for (const typed of unsupported) {
      assert.equal(suggestCommand(typed), null, `"${typed}" must not suggest a command`);
      assert.equal(suggestCommand(typed, { toolsOnly: true }), null, `"${typed}" (toolsOnly) must not suggest a tool`);
    }
  });

  it("excludes utility commands when toolsOnly is true and preserves every live catalog name", () => {
    for (const util of [...UTILITY_COMMANDS, "setup", "server", "stdio", "lsit", "hlep", "mpc", "run-batch", "capabilities"]) {
      assert.equal(suggestCommand(util, { toolsOnly: true }), null, `${util} must be excluded when toolsOnly=true`);
    }

    for (const tool of LOCAL_TOOLS) {
      for (const name of [tool.id, tool.cliName, tool.mcpName, tool.title]) {
        assert.equal(suggestCommand(name, { toolsOnly: true }), tool.cliName, `tool name "${name}"`);
      }
    }

    for (const [id, names] of Object.entries(OTHER_NAMES)) {
      const expected = id === "voice" ? "speak" : id;
      for (const name of [id, ...names]) {
        assert.equal(suggestCommand(name, { toolsOnly: true }), expected, `alias "${name}"`);
      }
    }
  });

  it("keeps retiredCommand and websiteOnly contracts intact", () => {
    assert.match(retiredCommand("ocr") ?? "", /tooldrawer@0\.6\.0 ocr/);
    assert.match(retiredCommand("youtube_transcript") ?? "", /tooldrawer@0\.6\.0 youtube/);
    assert.equal(retiredCommand("speak"), null);
    for (const tool of LOCAL_TOOLS) {
      assert.equal(websiteOnly(tool.cliName), null, `${tool.cliName} is local`);
    }
  });

  it("wires close misses and refusals cleanly through the CLI error JSON contract", async () => {
    for (const [typed, expected] of [
      ["lsit", "list"],
      ["hlep", "help"],
      ["mpc", "mcp"],
      ["clena-audo", "clean-audio"],
      ["remvoe-msuic", "remove-music"],
      ["run-batc", "batch"],
    ]) {
      const res = await invokeCli([typed, "--json"]);
      assert.equal(res.code, 2, `${typed} must exit 2`);
      const payload = JSON.parse(res.stdout);
      assert.equal(payload.ok, false);
      assert.equal(payload.error.code, "invalid_input");
      assert.equal(payload.error.details?.suggestion, expected, `${typed} suggestion`);
      assert.match(payload.error.hint, new RegExp(`Did you mean \`tooldrawer ${expected}\``));
    }

    for (const typed of ["audio", "scene", "remove", "cut", "remove voice", "16:9 video", "un-install"]) {
      const res = await invokeCli([typed, "--json"]);
      assert.equal(res.code, 2, `${typed} must exit 2`);
      const payload = JSON.parse(res.stdout);
      assert.equal(payload.ok, false);
      assert.equal(payload.error.code, "invalid_input");
      assert.equal(payload.error.details, undefined, `${typed} must have no suggestion details`);
      assert.doesNotMatch(payload.error.hint, /Did you mean/, `${typed} hint must not guess a command`);
    }
  });
});
