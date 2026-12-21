import { validVideoId, videoUrl } from "../youtube.js";

const origin = "https://www.youtube.com";
const INNERTUBE_KEY_PREFIX = '"INNERTUBE_API_KEY"';
const INNERTUBE_KEY_TAIL_RE = /^:\s*"([A-Za-z0-9_-]+)"/;
const INNERTUBE_KEY_FULL_RE = /"INNERTUBE_API_KEY":\s*"([A-Za-z0-9_-]+)"/;
const ENGLISH_LANG_RE = /^en(-|$)/i;
const CAPTION_TOKEN_RE = /^[a-f0-9]{64}$/;
const WS_RUN_RE = /\s+/g;
const NEEDS_WS_COLLAPSE_RE = /[^\S ]|  /;

const PLAYER_HEADERS = Object.freeze({ "content-type": "application/json" });
const YOUTUBE_HEADERS = new Headers({
  "cache-control": "no-store",
  "cross-origin-resource-policy": "cross-origin",
  "x-content-type-options": "nosniff",
});
const YOUTUBE_JSON_HEADERS = new Headers({
  "content-type": "application/json",
  "cache-control": "no-store",
  "cross-origin-resource-policy": "cross-origin",
  "x-content-type-options": "nosniff",
});
const INVALID_INIT = Object.freeze({ status: 400, headers: YOUTUBE_JSON_HEADERS });
const UNAVAILABLE_INIT = Object.freeze({ status: 503, headers: YOUTUBE_JSON_HEADERS });
const FORBIDDEN_INIT = Object.freeze({ status: 403, headers: YOUTUBE_JSON_HEADERS });
const UTF8_ENCODER = new TextEncoder();
const FORBIDDEN_BODY = UTF8_ENCODER.encode('{"error":"forbidden"}');
const BUSY_BODY = UTF8_ENCODER.encode('{"error":"busy"}');
const INVALID_BODY = UTF8_ENCODER.encode('{"error":"invalid"}');
const UNAVAILABLE_BODY = UTF8_ENCODER.encode('{"error":"unavailable"}');

// A failure with a fixed reason from src/telemetry/vocab.js ERROR_CODES (and
// an upstream HTTP status where known). The message never reaches telemetry.
function fail(message, code, status) {
  const err = Error(message);
  if (code) err.code = code;
  if (status) err.status = status;
  return err;
}

class CaptionError extends Error {
  constructor(code, status) {
    super(code);
    this.status = status;
  }
}

// Bound decoded bytes even for chunked or compressed responses. Never follow
// a redirect, carry user headers or return upstream URLs/errors to the client.
// A scan callback can settle the read early with an object result. Otherwise
// the complete text is returned.
async function read(request, url, options, limit, internal = false, scan) {
  const res = await request(url, { ...options, redirect: "manual" });
  if (internal && !res.ok) {
    // Only the caption server can identify a missing track. An upstream
    // gateway or a misconfigured secret can also produce a 404.
    const code = res.headers.get("x-tooldrawer-caption-error");
    if (res.status === 404 && code === "no_captions") throw new CaptionError(code, 404);
    if (res.status === 422 && code === "video_unavailable") throw new CaptionError(code, 422);
    if (res.status === 429) throw new CaptionError("busy", 503);
    if (res.status === 503 && code === "lookup_blocked") throw new CaptionError(code, 503);
    throw fail("Caption server unavailable", res.status >= 300 && res.status < 400 ? "redirect_blocked" : undefined, res.status);
  }
  if (res.status === 403 || res.status === 429) throw new CaptionError("lookup_blocked", 503);
  if (!res.ok || !res.body) {
    throw fail("Unavailable", res.ok ? "empty_input" : res.status >= 300 && res.status < 400 ? "redirect_blocked" : undefined,
      res.ok ? undefined : res.status);
  }
  const reader = res.body.getReader(), decoder = new TextDecoder();
  let body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return body + decoder.decode();
      limit -= value.byteLength;
      if (limit < 0) throw Error("Too large");
      body += decoder.decode(value, { stream: true });
      const found = scan?.(body);
      if (found) return found;
    }
  } finally { await reader.cancel().catch(() => {}); }
}

function normalizeCaptionText(raw) {
  const len = raw.length;
  let i = 0;
  let prevSpace = false;
  // Fast scan: return raw unchanged if already trimmed with single ASCII spaces.
  for (; i < len; i++) {
    const c = raw.charCodeAt(i);
    if (c === 32) {
      if (prevSpace || i === 0 || i === len - 1) break;
      prevSpace = true;
    } else if (c >= 9 && c <= 13) {
      break;
    } else if (c === 160 || c >= 0x1680) {
      const trimmed = raw.trim();
      if (!trimmed) return "";
      return NEEDS_WS_COLLAPSE_RE.test(trimmed) ? trimmed.replace(WS_RUN_RE, " ") : trimmed;
    } else {
      prevSpace = false;
    }
  }
  if (i === len) return raw;

  // Single-pass ASCII whitespace collapse without entering the RegExp engine.
  let out = "";
  let pos = 0;
  // If we broke after a valid prefix without leading whitespace, seed `out` with it.
  if (i > 0) {
    // If we broke on the second space of "  " or a trailing space at len-1, exclude the preceding space if any.
    const prefixEnd = prevSpace ? i - 1 : i;
    if (prefixEnd > 0) out = raw.slice(0, prefixEnd);
    pos = i;
  }
  while (pos < len) {
    // Skip ASCII whitespace run
    while (pos < len) {
      const c = raw.charCodeAt(pos);
      if (c === 32 || (c >= 9 && c <= 13)) {
        pos++;
      } else if (c === 160 || c >= 0x1680) {
        const trimmed = raw.trim();
        if (!trimmed) return "";
        return NEEDS_WS_COLLAPSE_RE.test(trimmed) ? trimmed.replace(WS_RUN_RE, " ") : trimmed;
      } else {
        break;
      }
    }
    if (pos >= len) break;
    const wordStart = pos;
    while (pos < len) {
      const c = raw.charCodeAt(pos);
      if (c === 32 || (c >= 9 && c <= 13)) break;
      if (c === 160 || c >= 0x1680) {
        const trimmed = raw.trim();
        if (!trimmed) return "";
        return NEEDS_WS_COLLAPSE_RE.test(trimmed) ? trimmed.replace(WS_RUN_RE, " ") : trimmed;
      }
      pos++;
    }
    const chunk = raw.slice(wordStart, pos);
    out = out ? out + " " + chunk : chunk;
  }
  return out;
}

export function parseCaptions(data) {
  const events = data.events;
  if (!events) return [];
  const cues = [];
  let length = 0;
  const isArr = Array.isArray(events);
  const count = isArr ? events.length : 0;
  if (isArr) {
    for (let i = 0; i < count; i++) {
      const event = events[i];
      const ms = event.tStartMs;
      if (!Number.isSafeInteger(ms) || ms < 0) continue;
      const segs = event.segs;
      if (!Array.isArray(segs)) continue;
      const segLen = segs.length;
      if (segLen === 0) continue;
      let raw;
      if (segLen === 1) {
        const u = segs[0].utf8;
        if (typeof u !== "string" || u.length === 0 || u === "\n") continue;
        raw = u;
      } else {
        raw = "";
        for (let j = 0; j < segLen; j++) {
          const u = segs[j].utf8;
          if (typeof u === "string") raw += u;
        }
        if (raw.length === 0 || raw === "\n") continue;
      }
      const text = normalizeCaptionText(raw);
      if (!text) continue;
      length += text.length;
      if (length > 500000 || cues.length >= 15000) throw Error("Too large");
      cues.push({ ms, text });
    }
    return cues;
  }
  for (const event of events) {
    const ms = event.tStartMs;
    if (!Number.isSafeInteger(ms) || ms < 0 || !Array.isArray(event.segs)) continue;
    const segs = event.segs;
    let raw = "";
    for (let j = 0; j < segs.length; j++) {
      const u = segs[j].utf8;
      if (typeof u === "string") raw += u;
    }
    if (!raw || raw === "\n") continue;
    const text = normalizeCaptionText(raw);
    if (!text) continue;
    length += text.length;
    if (length > 500000 || cues.length >= 15000) throw Error("Too large");
    cues.push({ ms, text });
  }
  return cues;
}

function extractInnertubeKey(page) {
  let pos = 0;
  for (;;) {
    const idx = page.indexOf(INNERTUBE_KEY_PREFIX, pos);
    if (idx === -1) return null;
    const after = idx + INNERTUBE_KEY_PREFIX.length;
    const match = INNERTUBE_KEY_TAIL_RE.exec(page.slice(after, after + 128));
    if (match) return match[1];
    if (page.charCodeAt(after) === 58 /* ':' */) {
      return page.match(INNERTUBE_KEY_FULL_RE)?.[1] ?? null;
    }
    pos = after;
  }
}

// The key sits in the page head, about 60 KB into a 1.4 MB page. Settle as
// soon as extractInnertubeKey's answer can no longer change. An ambiguous
// occurrence falls back to reading the whole page.
function keyScanner() {
  let pos = 0, whole = false;
  return body => {
    while (!whole) {
      const idx = body.indexOf(INNERTUBE_KEY_PREFIX, pos);
      if (idx === -1) {
        pos = Math.max(pos, body.length - INNERTUBE_KEY_PREFIX.length + 1);
        return;
      }
      const after = idx + INNERTUBE_KEY_PREFIX.length;
      const tail = body.slice(after, after + 128);
      const match = INNERTUBE_KEY_TAIL_RE.exec(tail);
      if (match) return { key: match[1] };
      if (!tail) {
        pos = idx;
        return;
      }
      if (tail.charCodeAt(0) === 58 /* ':' */) {
        if (tail.length < 128) {
          pos = idx;
          return;
        }
        whole = true;
      } else pos = after;
    }
  };
}

// The public page key is the same for every video. Reuse it within an
// isolate for an hour and refetch it if YouTube stops accepting it.
const pageKeys = new WeakMap();
const KEY_TTL_MS = 3600000;

// Public player metadata can change independently of the YouTube Data API.
// No account, video download or retry against restricted videos.
async function lookup(id, request, signal) {
  const playerJson = key => read(request, origin + "/youtubei/v1/player?key=" + key, {
    signal, method: "POST", headers: PLAYER_HEADERS,
    body: JSON.stringify({ context: { client: { clientName: "ANDROID", clientVersion: "20.10.38" } }, videoId: id }),
  }, 3000000);
  const saved = pageKeys.get(request);
  let text;
  if (saved && saved.until > Date.now()) {
    try {
      text = await playerJson(saved.key);
    } catch (error) {
      if (error instanceof CaptionError || signal.aborted) throw error;
      pageKeys.delete(request);
    }
  }
  if (text === undefined) {
    const page = await read(request, videoUrl(id), { signal }, 4000000, false, keyScanner());
    const key = typeof page === "string" ? extractInnertubeKey(page) : page.key;
    if (!key) throw fail("Unavailable", "bad_format");
    text = await playerJson(key);
    pageKeys.set(request, { key, until: Date.now() + KEY_TTL_MS });
  }
  const player = JSON.parse(text);
  // A 200 can contain a sign-in challenge instead of video metadata.
  // Only a playable video without tracks is evidence of missing captions.
  const status = player.playabilityStatus?.status;
  if (status === "LOGIN_REQUIRED") throw new CaptionError("lookup_blocked", 503);
  if (status !== "OK" || player.videoDetails?.videoId !== id)
    throw new CaptionError("video_unavailable", 422);
  const tracks = player.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  let enManual, enAny, anyManual, anyFirst;
  if (tracks) {
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      const isManual = t.kind !== "asr";
      if (!anyFirst) anyFirst = t;
      if (isManual && !anyManual) anyManual = t;
      if (ENGLISH_LANG_RE.test(t.languageCode)) {
        if (isManual) {
          enManual = t;
          break;
        }
        if (!enAny) enAny = t;
      }
    }
  }
  const track = enManual || enAny || anyManual || anyFirst;
  if (!track) throw new CaptionError("no_captions", 404);
  const url = new URL(track.baseUrl);
  if (url.origin !== origin || url.username || url.password || url.pathname !== "/api/timedtext" ||
      url.searchParams.get("v") !== id || url.searchParams.get("exp") === "xpe") throw fail("Unavailable", "bad_format");
  url.searchParams.set("fmt", "json3");
  const cues = parseCaptions(JSON.parse(await read(request, url.href, { signal }, 6000000)));
  if (!cues.length) throw fail("Empty track", "empty_input");
  return { title: String(player.videoDetails.title || id).slice(0, 200),
    language: track.languageCode, automatic: track.kind === "asr", cues };
}

// When configured, the same ToolDrawer lookup runs on our private caption
// origin. Never forward request headers, user URLs or credentials to YouTube.
async function fromOrigin(id, request, signal, env) {
  const captionOrigin = new URL(env.CAPTION_ORIGIN);
  if (captionOrigin.protocol !== "https:" || captionOrigin.origin !== env.CAPTION_ORIGIN ||
      !CAPTION_TOKEN_RE.test(env.CAPTION_TOKEN || "")) throw fail("Invalid caption configuration", "invalid_state");
  const data = JSON.parse(await read(request, captionOrigin.origin + "/captions/" + id, {
    signal, headers: { authorization: "Bearer " + env.CAPTION_TOKEN },
  }, 4000000, true));
  const { title, language, automatic, cues } = data;
  if (typeof title !== "string" || typeof language !== "string" || typeof automatic !== "boolean" ||
      !Array.isArray(cues) || !cues.length || cues.length > 15000) throw fail("Bad caption data", "bad_format");
  let remaining = 500000;
  const n = cues.length;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const cue = cues[i];
    const ms = cue.ms;
    const text = cue.text;
    if (!Number.isSafeInteger(ms) || ms < 0 || typeof text !== "string" || text.length === 0) {
      throw fail("Invalid caption", "bad_format");
    }
    const c0 = text.charCodeAt(0);
    if ((c0 <= 32 || c0 >= 127) && !text.trim()) throw fail("Invalid caption", "bad_format");
    if ((remaining -= text.length) < 0) throw fail("Invalid caption", "bad_format");
    out[i] = { ms, text };
  }
  return { title: title.slice(0, 200), language: language.slice(0, 32), automatic, cues: out };
}

// onError receives only unexpected failures (never a CaptionError outcome) so
// the Worker can record a bounded category. It must not change the reply.
export async function youtubeResponse(id, request = fetch, env = {}, onError) {
  if (!validVideoId(id)) return new Response(INVALID_BODY, INVALID_INIT);
  const controller = new AbortController();
  const hosted = !!(env.CAPTION_ORIGIN || env.CAPTION_TOKEN);
  const timer = setTimeout(() => controller.abort(new DOMException("Caption lookup timed out", "TimeoutError")),
    hosted ? 15000 : 12000);
  try {
    const result = hosted ? await fromOrigin(id, request, controller.signal, env)
      : await lookup(id, request, controller.signal);
    return Response.json(result, { status: 200, headers: YOUTUBE_HEADERS });
  } catch (err) {
    if (err instanceof CaptionError) {
      return new Response(JSON.stringify({ error: err.message }), { status: err.status, headers: YOUTUBE_JSON_HEADERS });
    }
    if (typeof onError === "function") {
      try { onError(err); } catch { /* Reporting never changes the reply. */ }
    }
    return new Response(UNAVAILABLE_BODY, UNAVAILABLE_INIT);
  } finally { clearTimeout(timer); }
}

const OPENAI_SANDBOX_RE = /^https:\/\/(?:[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)?web-sandbox\.oaiusercontent\.com$/;
const CLAUDE_SANDBOX_RE = /^https:\/\/[a-f0-9]{32}\.claudemcpcontent\.com$/;

// Browser callers: the site itself and the hosted panels (the configured chat
// sandboxes, Claude/ChatGPT custom connector sandboxes, opaque sandboxes and
// Grok Bot), as the panel collector allows. Requests without an Origin
// (agents, scripts) are served without CORS.
function allowedOrigin(request, env) {
  const origin = request.headers.get("origin");
  if (origin === null) return { ok: true };
  let own;
  try { own = new URL(request.url).origin; } catch { own = ""; }
  if (origin === own) return { ok: true };
  const panels = typeof env?.PANEL_ORIGINS === "string" && env.PANEL_ORIGINS ? env.PANEL_ORIGINS.split(",") : [];
  const ok = (origin.startsWith("https://") && (panels.includes(origin) || OPENAI_SANDBOX_RE.test(origin) || CLAUDE_SANDBOX_RE.test(origin))) ||
    origin === "null" || origin === "https://grok.com" || /^sand-mcp-app:\/\/[a-z0-9.-]*$/i.test(origin);
  return ok ? { ok, cors: origin } : { ok: false };
}

function withCors(response, origin) {
  if (!origin) return response;
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", origin);
  headers.set("vary", "Origin");
  return new Response(response.body, { status: response.status, headers });
}

// The public /api/youtube/<id> route. Each lookup fans out to upstream
// fetches, so unknown browser origins are refused and every address shares
// one YOUTUBE_LIMIT budget keyed by the connecting IP.
export async function youtubeRoute(id, request, env = {}, onError, upstream = fetch) {
  const access = allowedOrigin(request, env);
  if (!access.ok) return new Response(FORBIDDEN_BODY, FORBIDDEN_INIT);
  if (env.YOUTUBE_LIMIT && validVideoId(id)) {
    const key = request.headers.get("CF-Connecting-IP") || "local";
    if (!(await env.YOUTUBE_LIMIT.limit({ key })).success) {
      const headers = new Headers(YOUTUBE_JSON_HEADERS);
      headers.set("retry-after", "60");
      return withCors(new Response(BUSY_BODY, { status: 429, headers }), access.cors);
    }
  }
  return withCors(await youtubeResponse(id, upstream, env, onError), access.cors);
}
