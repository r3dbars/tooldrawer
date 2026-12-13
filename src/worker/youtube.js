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
async function read(request, url, options, limit) {
  const res = await request(url, { ...options, redirect: "manual" });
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

export async function youtubeResponse(id, request = fetch) {
  const headers = { "cache-control": "no-store", "access-control-allow-origin": "*",
    "cross-origin-resource-policy": "cross-origin", "x-content-type-options": "nosniff" };
  const reply = (data, status) => Response.json(data, { status, headers });
  if (!validVideoId(id)) return reply({ error: "invalid" }, 400);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const result = await lookup(id, request, controller.signal);
    return reply(result, 200);
  } catch (err) {
    if (err instanceof CaptionError) return reply({ error: err.message }, err.status);
    return reply({ error: "unavailable" }, 503);
  } finally { clearTimeout(timer); }
}
