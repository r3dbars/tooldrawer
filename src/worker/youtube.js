import { validVideoId, videoUrl } from "../youtube.js";

const origin = "https://www.youtube.com";

class CaptionError extends Error {
  constructor(code, status) {
    super(code);
    this.status = status;
  }
}

// Bound decoded bytes even for chunked or compressed responses. Never follow
// a redirect, carry user headers or return upstream URLs/errors to the client.
async function read(request, url, options, limit, internal = false) {
  const res = await request(url, { ...options, redirect: "manual" });
  if (internal && !res.ok) {
    // Only the caption server can identify a missing track. An upstream
    // gateway or a misconfigured secret can also produce a 404.
    const code = res.headers.get("x-tooldrawer-caption-error");
    if (res.status === 404 && code === "no_captions") throw new CaptionError(code, 404);
    if (res.status === 422 && code === "video_unavailable") throw new CaptionError(code, 422);
    if (res.status === 429) throw new CaptionError("busy", 503);
    if (res.status === 503 && code === "lookup_blocked") throw new CaptionError(code, 503);
    throw Error("Caption server unavailable");
  }
  if ([403, 429].includes(res.status)) throw new CaptionError("lookup_blocked", 503);
  if (!res.ok || !res.body) throw Error("Unavailable");
  const reader = res.body.getReader(), decoder = new TextDecoder();
  let body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return body + decoder.decode();
      limit -= value.byteLength;
      if (limit < 0) throw Error("Too large");
      body += decoder.decode(value, { stream: true });
    }
  } finally { await reader.cancel().catch(() => {}); }
}

export function parseCaptions(data) {
  const cues = [];
  let length = 0;
  for (const event of data.events || []) {
    const ms = event.tStartMs;
    if (!Number.isSafeInteger(ms) || ms < 0 || !Array.isArray(event.segs)) continue;
    const text = event.segs.map(s => typeof s.utf8 === "string" ? s.utf8 : "").join("").replace(/\s+/g, " ").trim();
    if (!text) continue;
    length += text.length;
    if (length > 500000 || cues.length >= 15000) throw Error("Too large");
    cues.push({ ms, text });
  }
  return cues;
}

// Public player metadata can change independently of the YouTube Data API.
// No account, video download or retry against restricted videos.
async function lookup(id, request, signal) {
  const page = await read(request, videoUrl(id), { signal }, 4000000);
  const key = page.match(/"INNERTUBE_API_KEY":\s*"([A-Za-z0-9_-]+)"/)?.[1];
  if (!key) throw Error("Unavailable");
  const player = JSON.parse(await read(request, origin + "/youtubei/v1/player?key=" + key, {
    signal, method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ context: { client: { clientName: "ANDROID", clientVersion: "20.10.38" } }, videoId: id }),
  }, 3000000));
  // A 200 can contain a sign-in challenge instead of video metadata.
  // Only a playable video without tracks is evidence of missing captions.
  const status = player.playabilityStatus?.status;
  if (status === "LOGIN_REQUIRED") throw new CaptionError("lookup_blocked", 503);
  if (status !== "OK" || player.videoDetails?.videoId !== id)
    throw new CaptionError("video_unavailable", 422);
  const tracks = player.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  const english = tracks.filter(t => /^en(-|$)/i.test(t.languageCode));
  const manual = t => t.kind !== "asr";
  const track = english.find(manual) || english[0] || tracks.find(manual) || tracks[0];
  if (!track) throw new CaptionError("no_captions", 404);
  const url = new URL(track.baseUrl);
  if (url.origin !== origin || url.username || url.password || url.pathname !== "/api/timedtext" ||
      url.searchParams.get("v") !== id || url.searchParams.get("exp") === "xpe") throw Error("Unavailable");
  url.searchParams.set("fmt", "json3");
  const cues = parseCaptions(JSON.parse(await read(request, url.href, { signal }, 6000000)));
  if (!cues.length) throw Error("Empty track");
  return { title: String(player.videoDetails.title || id).slice(0, 200),
    language: track.languageCode, automatic: !manual(track), cues };
}

// When configured, the same ToolDrawer lookup runs on our private caption
// origin. Never forward request headers, user URLs or credentials to YouTube.
async function fromOrigin(id, request, signal, env) {
  const origin = new URL(env.CAPTION_ORIGIN);
  if (origin.protocol !== "https:" || origin.origin !== env.CAPTION_ORIGIN ||
      !/^[a-f0-9]{64}$/.test(env.CAPTION_TOKEN || "")) throw Error("Invalid caption configuration");
  const data = JSON.parse(await read(request, origin.origin + "/captions/" + id, {
    signal, headers: { authorization: "Bearer " + env.CAPTION_TOKEN },
  }, 4000000, true));
  const { title, language, automatic, cues } = data;
  if (typeof title !== "string" || typeof language !== "string" || typeof automatic !== "boolean" ||
      !Array.isArray(cues) || !cues.length || cues.length > 15000) throw Error("Bad caption data");
  let remaining = 500000;
  return { title: title.slice(0, 200), language: language.slice(0, 32), automatic,
    cues: cues.map(({ ms, text }) => {
      if (!Number.isSafeInteger(ms) || ms < 0 || typeof text !== "string" || !text.trim() ||
          (remaining -= text.length) < 0) throw Error("Invalid caption");
      return { ms, text };
    }) };
}

export async function youtubeResponse(id, request = fetch, env = {}) {
  const headers = { "cache-control": "no-store", "access-control-allow-origin": "*",
    "cross-origin-resource-policy": "cross-origin", "x-content-type-options": "nosniff" };
  const reply = (data, status) => Response.json(data, { status, headers });
  if (!validVideoId(id)) return reply({ error: "invalid" }, 400);
  const controller = new AbortController();
  const hosted = !!(env.CAPTION_ORIGIN || env.CAPTION_TOKEN);
  const timer = setTimeout(() => controller.abort(), hosted ? 15000 : 12000);
  try {
    const result = hosted ? await fromOrigin(id, request, controller.signal, env)
      : await lookup(id, request, controller.signal);
    return reply(result, 200);
  } catch (err) {
    if (err instanceof CaptionError) return reply({ error: err.message }, err.status);
    return reply({ error: "unavailable" }, 503);
  } finally { clearTimeout(timer); }
}
