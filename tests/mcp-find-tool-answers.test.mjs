// Verify hosted find_tool answer construction after ranking:
// 1. Subtitle/caption disambiguation names Speech to Text (transcribe) for
//    localCli and plain-text panel guidance, in both rankings and when
//    add-captions is unlisted or omitted from /mcp/claude.
// 2. Truncated result counts and listed vs open_tool guidance match readyNow
//    and tools/list on both /mcp and /mcp/claude.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";

// Ranking and truncation cases stub a full live catalog so they stay independent
// of the production Speech to Text directoryIds list in src/edition.js.
const defaultDirectoryIds = TOOLS_CATALOG.filter(t => t.status === "live").map(t => t.id);

let instance = 0;

async function loadMcp({
  directoryIds = defaultDirectoryIds,
  maxDirect = 11,
  searchOverride = null,
} = {}) {
  const tag = `case-${++instance}`;
  const moduleUrl = new URL("../src/worker/mcp.js", import.meta.url);
  moduleUrl.searchParams.set("t", tag);
  const editionUrl = new URL("../src/edition.js", import.meta.url).href;
  const searchUrl = new URL("../src/worker/find-tool-search.js", import.meta.url).href;
  const stub = source => ({ url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true });

  const overrideKey = `__tdFindToolOverride_${tag}`;
  if (searchOverride) globalThis[overrideKey] = searchOverride;

  const hooks = registerHooks({
    resolve(name, context, next) {
      if (context.parentURL === moduleUrl.href) {
        if (name === "./html.generated.js") {
          return stub('export const UI_HASH="test", DIRECTORY_HASH="test", UI_HTML_JSON="null", DIRECTORY_HTML_JSON="null";');
        }
        if (name === "../edition.js") {
          return stub(
            `export * from ${JSON.stringify(editionUrl)};\n` +
            `export const directoryIds = ${JSON.stringify(directoryIds)};\n` +
            `export const MAX_DIRECT_LIST_TOOLS = ${JSON.stringify(maxDirect)};\n`
          );
        }
        if (name === "./find-tool-search.js" && searchOverride) {
          return stub(
            `import * as real from ${JSON.stringify(searchUrl)};\n` +
            `const override = globalThis[${JSON.stringify(overrideKey)}];\n` +
            `delete globalThis[${JSON.stringify(overrideKey)}];\n` +
            `export { toolResults, wantsSubtitles } from ${JSON.stringify(searchUrl)};\n` +
            `export function searchTools(query, scope) {\n` +
            `  const custom = override?.(query, scope, real.searchTools);\n` +
            `  return custom ?? real.searchTools(query, scope);\n` +
            `}\n`
          );
        }
      }
      return next(name, context);
    },
  });

  try {
    const { mcpResponse } = await import(moduleUrl.href);
    async function rpc(method, params = {}, path = "/mcp") {
      const url = new URL(path, "https://tooldrawer.app");
      const request = new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      const response = await mcpResponse(request, {}, {}, url, path);
      const { result, error } = await response.json();
      assert.equal(error, undefined, `${path} ${method} returned error: ${JSON.stringify(error)}`);
      if (!result.structuredContent) return result;
      assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
      return result.structuredContent;
    }
    const find = (query, path = "/mcp") =>
      rpc("tools/call", { name: "find_tool", arguments: query === undefined ? {} : { query } }, path);
    const list = (path = "/mcp") => rpc("tools/list", {}, path);
    return { rpc, find, list };
  } finally {
    hooks.deregister();
    delete globalThis[overrideKey];
  }
}

const full = await loadMcp();

test("dual caption/subtitle answers disambiguate localCli and panel guidance in both orders", async () => {
  for (const path of ["/mcp", "/mcp/claude"]) {
    // Order 1: add-captions first, transcribe second
    for (const query of ["captions", "caption generator", "auto captions"]) {
      const r = await full.find(query, path);
      assert.deepEqual(r.readyNow.map(t => t.id), ["add-captions", "transcribe"], `${path} ${query}`);
      assert.match(r.readyNow[0].localCli, /tooldrawer add-captions /);
      assert.match(r.readyNow[1].localCli, /tooldrawer transcribe .*--format srt -o captions\.srt --json$/);
      assert.match(r.note, /^For words shown on the video open add_captions\. /, `${path} ${query}`);
      assert.match(r.note, /For an SRT file run localCli on Speech to Text \(transcribe\) in a terminal/, `${path} ${query}`);
      assert.match(r.note, /Open the Speech to Text panel only if plain text is enough\./, `${path} ${query}`);
      assert.doesNotMatch(r.note, /Open the panel only if plain text is enough/, `${path} ${query}`);
    }

    // Order 2: transcribe first, add-captions second
    for (const query of ["subtitles for my mp4", "make subtitles for my video file"]) {
      const r = await full.find(query, path);
      assert.deepEqual(r.readyNow.map(t => t.id), ["transcribe", "add-captions"], `${path} ${query}`);
      assert.match(r.readyNow[0].localCli, /tooldrawer transcribe .*--format srt -o captions\.srt --json$/);
      assert.match(r.readyNow[1].localCli, /tooldrawer add-captions /);
      assert.match(r.note, /^For words shown on the video open add_captions\. /, `${path} ${query}`);
      assert.match(r.note, /For an SRT file run localCli on Speech to Text \(transcribe\) in a terminal/, `${path} ${query}`);
      assert.match(r.note, /Open the Speech to Text panel only if plain text is enough\./, `${path} ${query}`);
      assert.doesNotMatch(r.note, /Open the panel only if plain text is enough/, `${path} ${query}`);
    }

    // Single-tool transcribe subtitle answer stays backward-compatible
    for (const query of ["subtitles", "create an SRT file from a recording"]) {
      const r = await full.find(query, path);
      assert.deepEqual(r.readyNow.map(t => t.id), ["transcribe"], `${path} ${query}`);
      assert.equal(
        r.note,
        "The Speech to Text panel saves plain text. For an SRT file run localCli in a terminal, or use --format vtt for VTT. https://tooldrawer.app/local-subtitles shows the steps. Open the panel only if plain text is enough.",
        `${path} ${query}`
      );
    }
  }
});

test("restricted /mcp/claude without add-captions omits add_captions and keeps partial note", async () => {
  const withoutCaptions = await loadMcp({
    directoryIds: defaultDirectoryIds.filter(id => id !== "add-captions"),
  });

  // When the full winner (add-captions) is omitted, focused scope declines it cleanly
  const declined = await withoutCaptions.find("captions", "/mcp/claude");
  assert.deepEqual(declined.readyNow, []);
  assert.equal(declined.unsupported, "no-tool");
  assert.doesNotMatch(declined.note, /add_captions|add-captions/);

  // When transcribe wins, /mcp/claude serves transcribe alone with no add_captions leak
  for (const query of ["subtitles for my mp4", "make subtitles for my video file"]) {
    const r = await withoutCaptions.find(query, "/mcp/claude");
    assert.deepEqual(r.readyNow.map(t => t.id), ["transcribe"], query);
    assert.doesNotMatch(r.note, /add_captions|add-captions/, query);
    assert.match(r.readyNow[0].localCli, /--format srt -o captions\.srt --json$/);
    assert.match(r.note, /The Speech to Text panel saves plain text\./);
  }

  // Multi-step request with hidden first step preserves the partial coverage note
  const withoutNoiseAndCaptions = await loadMcp({
    directoryIds: defaultDirectoryIds.filter(id => id !== "clean-audio" && id !== "add-captions"),
  });
  const partial = await withoutNoiseAndCaptions.find("Remove background noise and make an SRT file", "/mcp/claude");
  assert.deepEqual(partial.readyNow.map(t => t.id), ["transcribe"]);
  assert.match(partial.note, /^These matches may cover only part of the request\. /);
  assert.match(partial.note, /The Speech to Text panel saves plain text\./);
  assert.doesNotMatch(partial.note, /add_captions|add-captions/);
});

test("unlisted tools past MAX_DIRECT_LIST_TOOLS direct callers to open_tool instead of direct calls", async () => {
  // With MAX_DIRECT_LIST_TOOLS = 4: voice, transcribe, clean-audio, cutout are listed;
  // upscale, edit-video, add-captions, reframe-video, find-moments, identify-speakers, remove-music are unlisted.
  const cappedFull = await loadMcp({ maxDirect: 4 });
  const cappedRestricted = await loadMcp({
    directoryIds: defaultDirectoryIds.filter(id => id !== "remove-music"),
    maxDirect: 4,
  });

  for (const [label, server, path] of [
    ["full /mcp", cappedFull, "/mcp"],
    ["restricted /mcp/claude", cappedRestricted, "/mcp/claude"],
  ]) {
    const listedNames = new Set((await server.list(path)).tools.map(t => t.name));
    assert.ok(listedNames.has("transcribe_audio"), label);
    assert.ok(!listedNames.has("add_captions"), label);
    assert.ok(!listedNames.has("upscale"), label);

    // Dual caption/subtitle query when add-captions is unlisted: must point to open_tool
    for (const query of ["captions", "subtitles for my mp4"]) {
      const r = await server.find(query, path);
      assert.equal(r.readyNow.some(t => t.id === "add-captions"), true, `${label} ${query}`);
      assert.match(r.note, /^For words shown on the video call open_tool with \{"tool_id":"add-captions"\}\. /, `${label} ${query}`);
      assert.doesNotMatch(r.note, /open add_captions/, `${label} ${query}`);
      assert.match(r.note, /For an SRT file run localCli on Speech to Text \(transcribe\) in a terminal/, `${label} ${query}`);
      assert.match(r.note, /Open the Speech to Text panel only if plain text is enough\./, `${label} ${query}`);
    }

    // Unlisted-only search result: must not tell the caller to open directly by name
    const unlistedOnly = await server.find("make this photo bigger", path);
    assert.deepEqual(unlistedOnly.readyNow.map(t => t.id), ["upscale"], label);
    assert.match(unlistedOnly.readyNow[0].howToOpen, /^Call open_tool with \{"tool_id":"upscale"\}\./, label);
    assert.match(unlistedOnly.note, /Open one with open_tool, or share the webUrl\./, label);
    assert.doesNotMatch(unlistedOnly.note, /directly by name/, label);

    // Listed-only search result: still offers direct call by name
    const listedOnly = await server.find("remove background from my photo", path);
    assert.deepEqual(listedOnly.readyNow.map(t => t.id), ["cutout"], label);
    assert.match(listedOnly.note, /Open one directly by name or with open_tool, or share the webUrl\./, label);

    // Mixed browse-all (empty query and keyword browse) with both listed and unlisted tools
    for (const query of [undefined, "what tools do you have"]) {
      const browse = await server.find(query, path);
      assert.equal(browse.readyNow.length, browse.totalLive, `${label} ${String(query)}`);
      assert.match(browse.note, /Open a listed tool directly by name or any match with open_tool \(see each tool's howToOpen\), or share the webUrl\./, `${label} ${String(query)}`);
      assert.doesNotMatch(browse.note, /Open one directly by name/, `${label} ${String(query)}`);
    }
  }
});

test("truncated searches report exact shown vs total matching counts and accurate guidance", async () => {
  const live = TOOLS_CATALOG.filter(t => t.status === "live");
  const byId = new Map(live.map(t => [t.id, t]));
  const pick = ids => ids.map(id => byId.get(id));

  // Synthetic ranking returning 9 matches (< totalLive) to exercise MAX_SEARCH_RESULTS = 8 truncation
  const fullTrunc = await loadMcp({
    maxDirect: 4,
    searchOverride(query) {
      if (query === "broad nine matches") {
        return {
          query,
          liveMatches: pick(["voice", "transcribe", "clean-audio", "cutout", "upscale", "edit-video", "add-captions", "reframe-video", "find-moments"]),
          totalLive: live.length,
          totalCatalog: live.length,
        };
      }
      if (query === "broad captions nine") {
        return {
          query,
          liveMatches: pick(["add-captions", "transcribe", "voice", "clean-audio", "cutout", "upscale", "edit-video", "reframe-video", "find-moments"]),
          totalLive: live.length,
          totalCatalog: live.length,
        };
      }
      if (query === "broad subtitles nine") {
        return {
          query,
          liveMatches: pick(["transcribe", "add-captions", "voice", "clean-audio", "cutout", "upscale", "edit-video", "reframe-video", "find-moments"]),
          totalLive: live.length,
          totalCatalog: live.length,
        };
      }
      return null;
    },
  });

  const nine = await fullTrunc.find("broad nine matches", "/mcp");
  assert.equal(nine.readyNow.length, 8);
  assert.match(nine.note, /ToolDrawer has 9 ready tools for this\. Showing the top 8 of 9 matches\./);
  assert.match(nine.note, /Open a listed tool directly by name or any match with open_tool \(see each tool's howToOpen\), or share the webUrl\./);

  for (const [query, firstTwo] of [
    ["broad captions nine", ["add-captions", "transcribe"]],
    ["broad subtitles nine", ["transcribe", "add-captions"]],
  ]) {
    const r = await fullTrunc.find(query, "/mcp");
    assert.equal(r.readyNow.length, 8, query);
    assert.deepEqual(r.readyNow.slice(0, 2).map(t => t.id), firstTwo, query);
    assert.match(r.note, /Showing the top 8 of 9 matches\./, query);
    assert.match(r.note, /For an SRT file run localCli on Speech to Text \(transcribe\) in a terminal/, query);
    assert.match(r.note, /Open the Speech to Text panel only if plain text is enough\./, query);
  }

  // Restricted /mcp/claude edition (10 tools) with 9 matches -> sliced to 8
  const restrictedIds = defaultDirectoryIds.filter(id => id !== "remove-music");
  const restrictedTrunc = await loadMcp({
    directoryIds: restrictedIds,
    searchOverride(query, scope) {
      if (query === "broad nine restricted") {
        const pool = scope ? live.filter(t => scope[t.id]) : live;
        return {
          query,
          liveMatches: pool.slice(0, 9),
          totalLive: pool.length,
          totalCatalog: pool.length,
        };
      }
      return null;
    },
  });

  const restrictedNine = await restrictedTrunc.find("broad nine restricted", "/mcp/claude");
  assert.equal(restrictedNine.totalLive, 10);
  assert.equal(restrictedNine.readyNow.length, 8);
  assert.match(restrictedNine.note, /ToolDrawer has 9 ready tools for this\. Showing the top 8 of 9 matches\./);
  assert.match(restrictedNine.note, /Open one directly by name or with open_tool, or share the webUrl\./);
});

test("find_tool bounds the original request before trimming, ranking or adding hints", async () => {
  const { find } = await loadMcp({ directoryIds: defaultDirectoryIds.filter(id => id !== "voice") });
  for (const path of ["/mcp", "/mcp/claude"]) {
    const blank = " ".repeat(512);
    assert.deepEqual(await find(blank + "transcribe_audio", path), await find("", path));

    const prefix = '    Transcribe "batch and speakers.mp4"'.padEnd(512, " ");
    const result = await find(prefix + " and translate it", path);
    assert.equal(result.query, prefix);
    assert.deepEqual(result.readyNow.map(tool => tool.id), ["transcribe"]);
    assert.doesNotMatch(result.note, /speaker labels|batch command|SRT file/);
    assert.deepEqual(await find(prefix + " and label speakers", path), result);
    assert.equal((await find("  transcribe_audio  ", path)).query, "transcribe_audio");
  }
});
