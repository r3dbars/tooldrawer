import { pastedCaptions } from "../src/tools/pasted-captions.js";
import test from "node:test";
import assert from "node:assert/strict";
import { videoUrl, youtubeId } from "../src/youtube.js";
import { parseCaptions, youtubeResponse } from "../src/worker/youtube.js";
import { searchCatalog } from "../src/worker/catalog.js";
import { intentFor } from "../src/tools/intent.js";

const id = "abcDE123_-4";
const baseUrl = "https://www.youtube.com/api/timedtext?v=" + id;
const en = { languageCode: "en", baseUrl: baseUrl + "&fmt=srv3" };

test("YouTube shares normalize to one ID and cannot change the lookup origin", async () => {
  for (const link of [videoUrl(id) + "&list=extra", "https://youtu.be/" + id + "?si=token",
    "https://m.youtube.com/shorts/" + id, "https://youtube.com/live/" + id, "https://www.youtube.com/embed/" + id])
    assert.equal(youtubeId(link), id);
  for (const link of ["https://youtube.com.evil.example/watch?v=" + id, "https://x@youtu.be/" + id,
    "https://youtu.be/" + id + "/abc", "http://youtu.be/" + id, "https://youtube.com:8000/watch?v=" + id,
    videoUrl(id) + "&v=" + id, videoUrl("abc"), "javascript:alert(1)", null])
    assert.equal(youtubeId(link), null);
  const response = await youtubeResponse("https://example.org/", () => assert.fail("unexpected fetch"));
  assert.equal(response.status, 400);
  for (const query of ["youtube", "get YouTube captions", "YouTube transcript"])
    assert.equal(searchCatalog(query).liveMatches[0].id, "transcribe");
  assert.equal(intentFor("get YouTube captions"), "transcribe");
});

function fakePlayer(tracks, status = "OK") {
  const calls = [];
  const request = async (url, options) => {
    calls.push({ url, options });
    if (calls.length === 1) return new Response('{"INNERTUBE_API_KEY":"fixture"}');
    if (calls.length === 2) return Response.json({
      playabilityStatus: { status }, videoDetails: { videoId: id, title: "Test" },
      captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } },
    });
    return Response.json({ events: [
      { tStartMs: 0, segs: [{ utf8: "Hello " }, { utf8: "world." }] },
      { tStartMs: 100, segs: [{ utf8: "\n" }] },
      { tStartMs: 200, segs: [{ utf8: "<b>Test</b>" }] },
    ] });
  };
  return { calls, request };
}

test("prefer manual English captions, keep timestamps, strip blank events", async () => {
  const { calls, request } = fakePlayer([
    { ...en, languageCode: "de" }, { ...en, kind: "asr" }, en,
  ]);
  const res = await youtubeResponse(id, request);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { title: "Test", language: "en", automatic: false,
    cues: [{ ms: 0, text: "Hello world." }, { ms: 200, text: "<b>Test</b>" }] });
  assert.equal(calls[0].url, videoUrl(id));
  assert.equal(JSON.parse(calls[1].options.body).videoId, id);
  assert.equal(calls[2].url, baseUrl + "&fmt=json3");
  assert.ok(calls.every(call => call.options.redirect === "manual"));
  const alt = fakePlayer([{ ...en, languageCode: "fr", kind: "asr" }]);
  const json = await (await youtubeResponse(id, alt.request)).json();
  assert.equal(json.language, "fr");
  assert.equal(json.automatic, true);
});

test("stop at missing, restricted, or untrusted caption tracks", async () => {
  for (const [tracks, status] of [[[], "OK"], [[en], "LOGIN_REQUIRED"],
    [[{ ...en, baseUrl: baseUrl.replace("www.youtube.com", "example.org") }]],
    [[{ ...en, baseUrl: baseUrl.replace(id, "zzzzzzzzzzz") }]],
    [[{ ...en, baseUrl: baseUrl.replace("timedtext", "other") }]]]) {
    const { calls, request } = fakePlayer(tracks, status);
    const response = await youtubeResponse(id, request);
    const expected = status === "LOGIN_REQUIRED" ? "lookup_blocked" : tracks.length ? "unavailable" : "no_captions";
    assert.equal(response.status, expected === "no_captions" ? 404 : 503);
    assert.deepEqual(await response.json(), { error: expected });
    assert.equal(calls.length, 2);
  }
  for (const upstream of [Response.redirect("https://example.org/"),
    new Response("x".repeat(4000001))]) {
    const res = await youtubeResponse(id, async () => upstream);
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: "unavailable" });
  }
  assert.throws(() => parseCaptions({ events: [{ tStartMs: 1, segs: [{ utf8: "x".repeat(500001) }] }] }));
});

test("YouTube challenges do not masquerade as missing captions or expose upstream details", async () => {
  for (const status of [403, 429]) {
    const res = await youtubeResponse(id, async () => new Response("internal details", { status }));
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: "lookup_blocked" });
  }
  const { request } = fakePlayer([], "UNPLAYABLE");
  const privateVideo = await youtubeResponse(id, request);
  assert.equal(privateVideo.status, 422);
  assert.deepEqual(await privateVideo.json(), { error: "video_unavailable" });
});

test("paste handles YouTube's split and inline timestamps, subtitles and plain text", () => {
  assert.deepEqual(pastedCaptions("0:00\r\nFirst line\r\nstill talking\n0:59 Next\n[1:01:28] Late"), [
    { ms: 0, text: "First line still talking" }, { ms: 59000, text: "Next" }, { ms: 3688000, text: "Late" },
  ]);
  assert.deepEqual(pastedCaptions("WEBVTT\n\n1\n00:00:01.123 --> 00:00:02.000\nStart\n2\n00:00:02,300 --> 00:00:03,000\nEnd"), [
    { ms: 1123, text: "Start" }, { ms: 2300, text: "End" },
  ]);
  assert.deepEqual(pastedCaptions("No time here."), [{ ms: null, text: "No time here." }]);
  assert.deepEqual(pastedCaptions("0:00\n0:05"), []);
  assert.deepEqual(pastedCaptions("x".repeat(500001)), []);
});
