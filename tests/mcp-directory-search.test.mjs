// Exercise the actual RPC dispatcher with fewer tools in the focused edition.
// Only the unbuilt HTML and the edition's configuration differ from a normal import.
// Stub from the live catalog so these cases stay independent of the production
// Speech to Text directoryIds list in src/edition.js.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { getToolById, TOOLS_CATALOG } from "../src/worker/catalog.js";

const directoryIds = TOOLS_CATALOG.filter(t => t.status === "live").map(t => t.id);

async function directoryWithout(...hidden) {
  const ids = directoryIds.filter(id => !hidden.includes(id));
  const moduleUrl = new URL("../src/worker/mcp.js", import.meta.url);
  moduleUrl.searchParams.set("without", hidden.join(","));
  const stub = source => ({ url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true });
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (context.parentURL === moduleUrl.href) {
        if (name === "./html.generated.js")
          return stub('export const UI_HASH="test", DIRECTORY_HASH="test", UI_HTML_JSON="null", DIRECTORY_HTML_JSON="null";');
        if (name === "../edition.js")
          return stub(`export * from "${new URL("../src/edition.js", import.meta.url)}"; export const directoryIds = ${JSON.stringify(ids)};`);
      }
      return next(name, context);
    },
  });
  const { mcpResponse } = await import(moduleUrl.href).finally(() => hooks.deregister());
  async function rpc(method, params, path = "/mcp/claude") {
    const url = new URL(path, "https://example.com");
    const request = new Request(url, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const response = await mcpResponse(request, {}, {}, url, path);
    const { result, error } = await response.json();
    if (error) return error;
    if (!result.structuredContent) return result;
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    return result.structuredContent;
  }
  const call = (name, args = {}, path) => rpc("tools/call", { name, arguments: args }, path);
  return { ids, rpc, call, find: (query, path) => call("find_tool", { query }, path) };
}

const limited = await directoryWithout("cutout", "add-captions");
const idsOf = entries => entries.map(t => t.id).sort();

test("focused find_tool declines weak leftovers and preserves unavailable-job refusals", async () => {
  for (const query of [
    "Keep the photo background and erase the foreground subject",
    "Burn captions onto my cooking video",
    "cutout", "background remover", "add_captions", "caption video",
  ]) {
    const reply = await limited.find(query);
    assert.deepEqual(idsOf(reply.readyNow), [], query);
    assert.equal(reply.unsupported, "no-tool", query);
    assert.match(reply.note, /No clear match/);
    assert.deepEqual(idsOf(reply.instead), [...limited.ids].sort());
    assert.ok(reply.instead.every(t => t.makes && !t.webUrl && !t.howToOpen));
  }
  assert.equal((await limited.find("Burn captions onto my cooking video", "/mcp")).readyNow[0].id, "add-captions");
});

test("named refusals offer only served alternatives, without launch links", async () => {
  for (const [query, reason, ids] of [
    ["Remove the background of my video", "video-background", []],
    ["Upscale this video to 4K", "video-upscale", ["upscale"]],
  ]) {
    const r = await limited.find(query);
    assert.deepEqual(r.readyNow, []);
    assert.equal(r.unsupported, reason);
    assert.match(r.note, /don't open/);
    assert.deepEqual(idsOf(r.instead), ids);
    assert.ok(r.instead.every(t => t.makes && !t.webUrl && !t.howToOpen));
  }
});

test("a related input is not a second job, but a separately requested output is", async () => {
  for (const [hidden, query, secondary, expected] of [
    ["transcribe", "Transcribe narration", "Transcribe this interview and label each speaker", "identify-speakers"],
    ["clean-audio", "Remove background noise", "Remove background noise and transcribe the recording", "transcribe"],
    ["identify-speakers", "Label speaker turns in my recorded interview", "Label each speaker then transcribe the interview", "transcribe"],
  ]) {
    const { find } = await directoryWithout(hidden);
    assert.equal((await find(query, "/mcp")).readyNow[0].id, hidden);
    assert.equal((await find(query)).unsupported, "no-tool", query);
    const result = await find(secondary);
    assert.deepEqual(idsOf(result.readyNow), [expected], secondary);
    assert.match(result.note, /part of the request/);
  }
});

test("either missing step limits a compound request to the other job and marks it partial", async () => {
  const available = await directoryWithout("reframe-video");
  for (const [left, right, a, b] of [
    ["Remove background noise from wav", "transcribe the recording", "clean-audio", "transcribe"],
    ['Remove background noise from "./recordings/take-1.wav"', "transcribe the recording", "clean-audio", "transcribe"],
    ["Transcribe mp4", "label each speaker", "transcribe", "identify-speakers"],
    ['Transcribe "./session-12.mp4"', "label each speaker", "transcribe", "identify-speakers"],
    ["Remove the photo background", "upscale the image", "cutout", "upscale"],
  ]) {
    const onlyA = await directoryWithout(b);
    const onlyB = await directoryWithout(a);
    const neither = await directoryWithout(a, b);
    for (const query of [left + " and " + right, right + " and " + left]) {
      for (const [server, id] of [[onlyA, a], [onlyB, b]]) {
        const reply = await server.find(query);
        assert.deepEqual(idsOf(reply.readyNow), [id], query);
        assert.match(reply.note, /part of the request/, query);
        assert.equal((await server.call("open_tool", reply.readyNow[0].openArgs)).tab, id);
      }
      const missing = await neither.find(query);
      assert.deepEqual(missing.readyNow, [], query);
      assert.ok(missing.unsupported);
      assert.ok(missing.instead.every(t => neither.ids.includes(t.id) && !t.webUrl));

      // Hiding an unrelated tool must not change a complete match.
      const full = await neither.find(query, "/mcp");
      const both = await available.find(query);
      assert.deepEqual(idsOf(full.readyNow), [a, b].sort(), query);
      assert.deepEqual(both.readyNow.map(t => t.id), full.readyNow.map(t => t.id), query);
      for (const reply of [both, full]) assert.doesNotMatch(reply.note, /part of the request/);
    }
  }
});

test("a step after then can dominate the ranking even when the first job is missing", async () => {
  const { find } = await directoryWithout("clean-audio");
  const reply = await find("Clean the audio and then transcribe it");
  assert.deepEqual(idsOf(reply.readyNow), ["transcribe"]);
  assert.match(reply.note, /part of the request/);
});

test("words on the picture and a saved copy can describe one video, not a transcript", async () => {
  const { find } = await directoryWithout(...directoryIds.filter(id => id !== "transcribe"));
  for (const query of [
    "Can you put the words on screen as I say them and save a captioned copy of my tutorial video?",
    "Put the words on screen as I say them and save my video with burned in captions",
  ]) {
    assert.equal((await find(query, "/mcp")).readyNow[0].id, "add-captions");
    const answer = await find(query);
    assert.deepEqual(answer.readyNow, [], query);
    assert.equal(answer.unsupported, "no-tool", query);
  }
  for (const query of [
    "Turn speech into text and put captions on the video",
    "Transcribe the recording and add captions to my video",
    "Put captions on my video and send me a transcript",
  ]) {
    const answer = await find(query);
    assert.deepEqual(idsOf(answer.readyNow), ["transcribe"], query);
    assert.match(answer.note, /part of the request/, query);
  }
  const srt = await find("Save my video's captions as a separate SRT file");
  assert.deepEqual(idsOf(srt.readyNow), ["transcribe"]);
  assert.doesNotMatch(srt.note, /part of the request/);
});

test("local batch help stays within the tools the endpoint offers", async () => {
  const { call } = await directoryWithout("clean-audio");
  const denied = await call("run_batch");
  assert.equal(denied.code, -32602);
  assert.match(denied.message, /find_tool/);
  assert.doesNotMatch(denied.message, /clean-audio/);
  assert.match((await call("run_batch", {}, "/mcp")).message, /local server only/);
});

test("an input description or two parts of one edit do not imply an unavailable step", async () => {
  for (const [hidden, query, job] of [
    ["transcribe", "I have a transcript and I want it read aloud", "voice"],
    ["identify-speakers", "My recording has multiple speakers and I need the words as text", "transcribe"],
    ["clean-audio", "Cut pauses and ums from a video", "edit-video"],
  ]) {
    const { find } = await directoryWithout(hidden);
    const result = await find(query);
    assert.equal(result.readyNow[0]?.id, job, query);
    assert.doesNotMatch(result.note, /part of the request/, query);
  }
});

test("an unavailable tool describing the input does not hide a supported output", async () => {
  const { find } = await directoryWithout("transcribe", "add-captions");
  for (const [query, id] of [
    ["Make a voiceover of this written transcript", "voice"],
    ["Turn my transcript into a spoken narration", "voice"],
    ["Find a scene in a video with captions", "find-moments"],
  ]) assert.equal((await find(query)).readyNow[0]?.id, id, query);
});

test("punctuation never turns a spoken lookup into a visual search", async () => {
  const withoutSpeech = await directoryWithout("transcribe");
  const withoutVisual = await directoryWithout("find-moments");
  for (const separator of ["", ":", ",", " —"]) {
    const query = `Locate moments where${separator} the presenter says orange`;
    assert.equal((await withoutSpeech.find(query)).unsupported, "no-tool", query);
    assert.equal((await withoutVisual.find(query)).readyNow[0]?.id, "transcribe", query);
  }
});

test("focused browse, exact names, aliases and both launch paths agree", async () => {
  const { ids, call, find } = limited;
  for (const q of [undefined, "  ", "what tools do you have"]) {
    const r = await find(q);
    assert.deepEqual(idsOf(r.readyNow), [...ids].sort());
    assert.equal(r.totalCatalog, ids.length);
    assert.equal(r.totalLive, ids.length);
  }
  for (const id of ids) {
    const { mcpToolName } = getToolById(id);
    for (const name of [id, mcpToolName]) assert.equal((await find(name)).readyNow[0].id, id);
    assert.equal((await call(mcpToolName, id === "voice" ? { text: "A seed grew." } : {})).tab, id);
    assert.equal((await call("open_tool", { tool_id: id })).tab, id);
  }
  assert.equal((await find("denoise")).readyNow[0].id, "clean-audio");
  assert.equal((await find("photo upscaler")).readyNow[0].id, "upscale");
});

test("focused listings and errors never direct a caller to a hidden tool", async () => {
  const { rpc, call, ids } = limited;
  const { tools } = await rpc("tools/list");
  assert.doesNotMatch(JSON.stringify(tools), /\b(?:cutout|add_captions|add-captions)\b/);
  const open = tools.find(t => t.name === "open_tool");
  assert.match(open.description, /Pass a tool_id from find_tool/);
  assert.match(open.description, /Text passed here reaches the server/);
  for (const name of ["cutout", "background remover", "add_captions", "caption video"]) {
    const denied = await call(name);
    assert.equal(denied.code, -32602);
    assert.doesNotMatch(denied.message, /cutout|add_captions|add-captions/);
    const missing = await call("open_tool", { tool_id: name });
    assert.equal(missing.status, "not_found");
    assert.ok(missing.suggestions.every(t => ids.includes(t.id)));
  }
  for (const name of ["grab", "caption"]) {
    assert.doesNotMatch((await call(name)).message, /Background Remover|Add Captions/);
    assert.doesNotMatch((await call("open_tool", { tool_id: name })).message, /Background Remover|Add Captions/);
  }
  assert.equal((await call("cutout", {}, "/mcp")).tab, "cutout");
});

test("a directory without speech synthesis offers no voice panel or script arguments", async () => {
  const { rpc, call, find, ids } = await directoryWithout("voice");
  assert.deepEqual(idsOf((await find("what tools do you have")).readyNow), [...ids].sort());
  assert.doesNotMatch((await rpc("initialize", {})).instructions, /read_aloud|voice panel/);
  const { tools } = await rpc("tools/list");
  assert.doesNotMatch(JSON.stringify(tools), /read_aloud|tool_id voice/);
  const open = tools.find(t => t.name === "open_tool");
  assert.ok(!open.inputSchema.properties.voice);
  assert.equal(open.description.includes("Text passed here reaches the server"), !!open.inputSchema.properties.text);
  assert.match(open.description, /webUrl/);
  for (const name of ["voice", "read_aloud", "tts"]) {
    assert.equal((await find(name)).unsupported, "no-tool");
    assert.equal((await call("open_tool", { tool_id: name })).status, "not_found");
  }
});
