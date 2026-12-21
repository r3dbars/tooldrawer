import { readFile, stat } from "node:fs/promises";
import { ensureReadableFile, sha256, writeOutputFile } from "../core/io.mjs";
import { step as stageStep } from "../core/stage.mjs";
import { EXIT_CODES, ToolError, inputError, networkError } from "../core/errors.mjs";
import { validVideoId, videoUrl, youtubeId } from "../shared/youtube-url.js";
import { subtitles } from "../shared/formats.js";

const YOUTUBE_ORIGIN = "https://www.youtube.com";
const INNERTUBE_KEY_PREFIX = '"INNERTUBE_API_KEY"';
const INNERTUBE_KEY_TAIL_RE = /^:\s*"([A-Za-z0-9_-]+)"/;
const INNERTUBE_KEY_FULL_RE = /"INNERTUBE_API_KEY":\s*"([A-Za-z0-9_-]+)"/;
const ENGLISH_LANG_RE = /^en(-|$)/i;
const WS_RUN_RE = /\s+/g;
const NEEDS_WS_COLLAPSE_RE = /[^\S ]|  /;
const PLAYER_HEADERS = Object.freeze({ "content-type": "application/json" });

const WATCH_PAGE_LIMIT = 4000000;
const PLAYER_JSON_LIMIT = 3000000;
const TIMEDTEXT_LIMIT = 6000000;
const MAX_CAPTION_CHARS = 500000;
const MAX_CAPTION_CUES = 15000;
const KEY_TTL_MS = 3600000;
const DEFAULT_FINAL_CUE_DURATION_S = 3;
const VALID_FORMATS = new Set(["text", "txt", "srt", "vtt", "json"]);

// Reuse the public Innertube page key per fetch implementation for one hour
// and refetch it if YouTube rotates or rejects it.
const pageKeys = new WeakMap();

class CaptionLookupError extends Error {
  constructor(reason, message, extra = {}) {
    super(message);
    this.name = "CaptionLookupError";
    this.reason = reason;
    this.status = extra.status;
    this.playabilityStatus = extra.playabilityStatus;
  }
}

// Fallback parser identical to ../shared/pasted-captions.js in case that
// vendored browser file still imports ../ui/metrics.js in this environment.
function parsePastedCaptionsFallback(source) {
  if (typeof source !== "string" || source.length > MAX_CAPTION_CHARS) return [];
  const cues = [];
  let lines = [];
  let ms = null;
  function flush() {
    if (lines.length) cues.push({ ms, text: lines.join(" ") });
    lines = [];
  }
  const input = source.trim().split(/\r\n?|\n/);
  const hasSubtitleArrows = input.some((line) => /\d\d:\d\d[.,]\d+\s+-->/.test(line));
  for (let i = 0; i < input.length; i++) {
    const line = input[i].trim();
    if (!line) continue;
    if (
      hasSubtitleArrows &&
      (/^WEBVTT\b/.test(line) || (/^\d+$/.test(line) && input[i + 1]?.includes("-->")))
    ) {
      continue;
    }
    const stamp = line.match(
      /^\[?(?:(\d{1,3}):)?(\d{1,3}):([0-5]\d)(?:[.,](\d{1,3}))?\]?(?:\s+|$)(.*)$/,
    );
    if (stamp) {
      flush();
      const [, hours, minutes, seconds, fraction = "", words] = stamp;
      ms =
        ((Number(hours || 0) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000 +
        Number(fraction.padEnd(3, "0"));
      if (words && !words.startsWith("-->")) lines.push(words);
    } else if (ms !== null) {
      lines.push(line);
    } else if (!hasSubtitleArrows) {
      cues.push({ ms, text: line });
    }
    if (cues.length >= MAX_CAPTION_CUES) return [];
  }
  flush();
  return cues;
}

let cachedPastedCaptions = null;

async function loadPastedCaptions() {
  if (cachedPastedCaptions) return cachedPastedCaptions;
  try {
    const mod = await import("../shared/pasted-captions.js");
    if (typeof mod?.pastedCaptions === "function") {
      cachedPastedCaptions = mod.pastedCaptions;
      return cachedPastedCaptions;
    }
  } catch (err) {
    if (err?.code !== "ERR_MODULE_NOT_FOUND") throw err;
  }
  cachedPastedCaptions = parsePastedCaptionsFallback;
  return cachedPastedCaptions;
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
  if (i > 0) {
    const prefixEnd = prevSpace ? i - 1 : i;
    if (prefixEnd > 0) out = raw.slice(0, prefixEnd);
    pos = i;
  }
  while (pos < len) {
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
    out = out ? `${out} ${chunk}` : chunk;
  }
  return out;
}

export function parseCaptions(data) {
  if (!data || typeof data !== "object") return [];
  const events = data.events;
  if (!events) return [];
  const cues = [];
  let length = 0;
  const isArr = Array.isArray(events);
  const count = isArr ? events.length : 0;
  if (isArr) {
    for (let i = 0; i < count; i++) {
      const event = events[i];
      if (!event || typeof event !== "object") continue;
      const ms = event.tStartMs;
      if (!Number.isSafeInteger(ms) || ms < 0) continue;
      const segs = event.segs;
      if (!Array.isArray(segs)) continue;
      const segLen = segs.length;
      if (segLen === 0) continue;
      let raw;
      if (segLen === 1) {
        const u = segs[0]?.utf8;
        if (typeof u !== "string" || u.length === 0 || u === "\n") continue;
        raw = u;
      } else {
        raw = "";
        for (let j = 0; j < segLen; j++) {
          const u = segs[j]?.utf8;
          if (typeof u === "string") raw += u;
        }
        if (raw.length === 0 || raw === "\n") continue;
      }
      const text = normalizeCaptionText(raw);
      if (!text) continue;
      length += text.length;
      if (length > MAX_CAPTION_CHARS || cues.length >= MAX_CAPTION_CUES) {
        throw new CaptionLookupError("too_large", "YouTube caption track exceeded size limit.");
      }
      cues.push({ ms, text });
    }
    return cues;
  }
  for (const event of events) {
    if (!event || typeof event !== "object") continue;
    const ms = event.tStartMs;
    if (!Number.isSafeInteger(ms) || ms < 0 || !Array.isArray(event.segs)) continue;
    const segs = event.segs;
    let raw = "";
    for (let j = 0; j < segs.length; j++) {
      const u = segs[j]?.utf8;
      if (typeof u === "string") raw += u;
    }
    if (!raw || raw === "\n") continue;
    const text = normalizeCaptionText(raw);
    if (!text) continue;
    length += text.length;
    if (length > MAX_CAPTION_CHARS || cues.length >= MAX_CAPTION_CUES) {
      throw new CaptionLookupError("too_large", "YouTube caption track exceeded size limit.");
    }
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

// The key sits in the watch page head, about 60 KB into a ~1.4 MB document.
// Settle as soon as extractInnertubeKey's answer can no longer change.
function keyScanner() {
  let pos = 0;
  let whole = false;
  return (body) => {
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
      } else {
        pos = after;
      }
    }
  };
}

// Bound decoded bytes even for chunked or compressed responses. Never follow
// a redirect, carry user headers, or read unbounded upstream payloads.
async function readBounded(fetchFn, url, options, limit, scan) {
  const res = await fetchFn(url, { ...options, redirect: "manual" });
  if (!res || typeof res !== "object") {
    throw new CaptionLookupError("upstream_error", "Empty response from YouTube.");
  }
  if (res.status === 403 || res.status === 429) {
    throw new CaptionLookupError("lookup_blocked", `YouTube blocked the caption lookup (HTTP ${res.status}).`, {
      status: res.status,
    });
  }
  if (res.status >= 300 && res.status < 400) {
    throw new CaptionLookupError("redirect_blocked", `YouTube returned a redirect (HTTP ${res.status}).`, {
      status: res.status,
    });
  }
  if (!res.ok) {
    throw new CaptionLookupError("upstream_error", `YouTube returned HTTP ${res.status}.`, {
      status: res.status,
    });
  }
  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let body = "";
    let remaining = limit;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return body + decoder.decode();
        remaining -= value.byteLength;
        if (remaining < 0) {
          throw new CaptionLookupError("too_large", "YouTube response exceeded size limit.");
        }
        body += decoder.decode(value, { stream: true });
        const found = scan?.(body);
        if (found) return found;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  if (typeof res.text === "function") {
    const body = await res.text();
    if (Buffer.byteLength(body, "utf8") > limit) {
      throw new CaptionLookupError("too_large", "YouTube response exceeded size limit.");
    }
    return scan?.(body) || body;
  }
  throw new CaptionLookupError("empty_input", "YouTube returned an empty response body.");
}

function mapLookupError(err, videoId) {
  if (err instanceof ToolError) return err;
  if (err instanceof CaptionLookupError) {
    if (err.reason === "lookup_blocked") {
      const msg =
        err.playabilityStatus === "LOGIN_REQUIRED"
          ? "YouTube requires sign-in to look up captions (LOGIN_REQUIRED)."
          : err.message;
      return new ToolError(msg, {
        code: "lookup_blocked",
        exitCode: EXIT_CODES.NETWORK,
        hint: "Open the video on YouTube, click Show transcript, and pass the text with paste (--paste) or pasteFile (--paste-file).",
        details: {
          reason: "lookup_blocked",
          videoId,
          ...(err.status !== undefined ? { status: err.status } : {}),
          ...(err.playabilityStatus ? { playabilityStatus: err.playabilityStatus } : {}),
        },
      });
    }
    if (err.reason === "video_unavailable") {
      return new ToolError("YouTube video is unavailable or cannot be played.", {
        code: "video_unavailable",
        exitCode: EXIT_CODES.INPUT,
        hint: "Verify the video is public and check the URL or 11-character video ID.",
        details: {
          reason: "video_unavailable",
          videoId,
          playabilityStatus: err.playabilityStatus ?? null,
        },
      });
    }
    if (err.reason === "no_captions") {
      return new ToolError("No public captions found for this YouTube video.", {
        code: "no_captions",
        exitCode: EXIT_CODES.INPUT,
        hint: "Paste the transcript with paste (--paste) or pasteFile (--paste-file), or transcribe the audio locally with transcribe.",
        details: { reason: "no_captions", videoId },
      });
    }
    if (err.reason === "empty_input") {
      return inputError(
        "YouTube returned an empty caption track.",
        "Try pasting the transcript with paste (--paste) or pasteFile (--paste-file).",
        { reason: "empty_input", videoId },
      );
    }
    return networkError(
      err.message || "YouTube caption lookup failed.",
      "Retry in a moment, or paste the transcript with paste (--paste) or pasteFile (--paste-file).",
      {
        reason: err.reason,
        videoId,
        ...(err.status !== undefined ? { status: err.status } : {}),
      },
    );
  }
  return networkError(
    `YouTube caption lookup failed: ${err?.message || String(err)}`,
    "Check network connectivity, or paste the transcript with paste (--paste) or pasteFile (--paste-file).",
    { reason: "network_error", videoId },
  );
}

function resolveVideoId(input) {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (validVideoId(trimmed)) return trimmed;
  return youtubeId(trimmed);
}

function formatCueTime(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  if (hours > 0) {
    return `${String(hours).padStart(2, "0")}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function formatCuesToRows(cues) {
  if (!Array.isArray(cues) || cues.length === 0) return [];
  const clean = [];
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (!cue || typeof cue.text !== "string") continue;
    const text = cue.text.trim();
    if (!text) continue;
    const hasMs = typeof cue.ms === "number" && Number.isFinite(cue.ms) && cue.ms >= 0;
    clean.push({ ms: hasMs ? cue.ms : null, text });
  }

  const rows = [];
  let cursor = 0;
  for (let i = 0; i < clean.length; i++) {
    const cue = clean[i];
    const start = cue.ms !== null ? cue.ms / 1000 : cursor;
    const next = clean[i + 1];
    const nextStart = next && next.ms !== null ? next.ms / 1000 : null;
    const end =
      nextStart !== null && nextStart > start
        ? nextStart
        : start + DEFAULT_FINAL_CUE_DURATION_S;
    cursor = end;
    rows.push({ start, end, text: cue.text });
  }
  return rows;
}

export function formatPlainTranscript(cues, { timestamps = true } = {}) {
  if (!Array.isArray(cues) || cues.length === 0) return "";
  const parts = [];
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (!cue || typeof cue.text !== "string") continue;
    const text = cue.text.trim();
    if (!text) continue;
    if (timestamps && typeof cue.ms === "number" && Number.isFinite(cue.ms) && cue.ms >= 0) {
      parts.push(`[${formatCueTime(cue.ms)}] ${text}`);
    } else {
      parts.push(text);
    }
  }
  return timestamps ? parts.join("\n") : parts.join(" ");
}

export async function fetchYouTubeCaptions(
  videoId,
  { fetchFn = fetch, signal, timeoutMs = 12000 } = {},
) {
  if (!validVideoId(videoId)) {
    throw inputError(
      "Invalid YouTube video ID.",
      "Provide an 11-character YouTube video ID (letters, digits, '_' or '-').",
      { videoId: typeof videoId === "string" ? videoId.slice(0, 64) : null },
    );
  }
  if (typeof fetchFn !== "function") {
    throw inputError("fetchFn must be a function.");
  }
  if (signal?.aborted) {
    throw networkError("YouTube caption lookup was aborted.", null, { reason: "aborted", videoId });
  }

  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort(signal.reason);
  if (signal) {
    signal.addEventListener("abort", onExternalAbort, { once: true });
  }
  let timer = null;
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new DOMException("Caption lookup timed out", "TimeoutError"));
    }, timeoutMs);
  }

  try {
    const playerJson = (key) =>
      readBounded(
        fetchFn,
        `${YOUTUBE_ORIGIN}/youtubei/v1/player?key=${key}`,
        {
          signal: controller.signal,
          method: "POST",
          headers: PLAYER_HEADERS,
          body: JSON.stringify({
            context: { client: { clientName: "ANDROID", clientVersion: "20.10.38" } },
            videoId,
          }),
        },
        PLAYER_JSON_LIMIT,
      );

    const saved = pageKeys.get(fetchFn);
    let text;
    if (saved && saved.until > Date.now()) {
      try {
        text = await playerJson(saved.key);
      } catch (error) {
        if (
          (error instanceof CaptionLookupError && error.reason === "lookup_blocked") ||
          controller.signal.aborted
        ) {
          throw error;
        }
        pageKeys.delete(fetchFn);
      }
    }

    if (text === undefined) {
      const page = await readBounded(
        fetchFn,
        videoUrl(videoId),
        { signal: controller.signal },
        WATCH_PAGE_LIMIT,
        keyScanner(),
      );
      const key = typeof page === "string" ? extractInnertubeKey(page) : page?.key;
      if (!key) {
        throw new CaptionLookupError(
          "bad_format",
          "Could not extract INNERTUBE_API_KEY from YouTube watch page.",
        );
      }
      text = await playerJson(key);
      pageKeys.set(fetchFn, { key, until: Date.now() + KEY_TTL_MS });
    }

    let player;
    try {
      player = JSON.parse(text);
    } catch {
      throw new CaptionLookupError("bad_format", "YouTube returned invalid player metadata.");
    }
    if (!player || typeof player !== "object") {
      throw new CaptionLookupError("bad_format", "YouTube returned invalid player metadata.");
    }

    // A 200 response can contain a sign-in challenge instead of video metadata.
    // Only a playable video without tracks is evidence of missing captions.
    const status = player.playabilityStatus?.status;
    if (status === "LOGIN_REQUIRED") {
      throw new CaptionLookupError("lookup_blocked", "YouTube requires sign-in (LOGIN_REQUIRED).", {
        playabilityStatus: status,
      });
    }
    if (status !== "OK" || player.videoDetails?.videoId !== videoId) {
      throw new CaptionLookupError(
        "video_unavailable",
        "YouTube video is unavailable or cannot be played.",
        { playabilityStatus: status },
      );
    }

    const tracks = player.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    let enManual;
    let enAny;
    let anyManual;
    let anyFirst;
    if (Array.isArray(tracks)) {
      for (let i = 0; i < tracks.length; i++) {
        const t = tracks[i];
        if (!t || typeof t !== "object" || typeof t.baseUrl !== "string") continue;
        const isManual = t.kind !== "asr";
        if (!anyFirst) anyFirst = t;
        if (isManual && !anyManual) anyManual = t;
        if (typeof t.languageCode === "string" && ENGLISH_LANG_RE.test(t.languageCode)) {
          if (isManual) {
            enManual = t;
            break;
          }
          if (!enAny) enAny = t;
        }
      }
    }

    const track = enManual || enAny || anyManual || anyFirst;
    if (!track) {
      throw new CaptionLookupError("no_captions", "No public captions found for this YouTube video.");
    }

    let timedtextUrl;
    try {
      timedtextUrl = new URL(track.baseUrl);
    } catch {
      throw new CaptionLookupError("bad_format", "YouTube returned an invalid caption track URL.");
    }
    if (
      timedtextUrl.origin !== YOUTUBE_ORIGIN ||
      timedtextUrl.username ||
      timedtextUrl.password ||
      timedtextUrl.pathname !== "/api/timedtext" ||
      timedtextUrl.searchParams.get("v") !== videoId ||
      timedtextUrl.searchParams.get("exp") === "xpe"
    ) {
      throw new CaptionLookupError("bad_format", "YouTube returned an untrusted caption track URL.");
    }
    timedtextUrl.searchParams.set("fmt", "json3");

    const captionBody = await readBounded(
      fetchFn,
      timedtextUrl.href,
      { signal: controller.signal },
      TIMEDTEXT_LIMIT,
    );
    let captionData;
    try {
      captionData = JSON.parse(captionBody);
    } catch {
      throw new CaptionLookupError("bad_format", "YouTube returned invalid caption track JSON.");
    }
    const cues = parseCaptions(captionData);
    if (!cues.length) {
      throw new CaptionLookupError("empty_input", "YouTube caption track was empty.");
    }

    return {
      videoId,
      url: videoUrl(videoId),
      title: String(player.videoDetails.title || videoId).slice(0, 200),
      language: typeof track.languageCode === "string" ? track.languageCode.slice(0, 32) : "",
      automatic: track.kind === "asr",
      cues,
    };
  } catch (err) {
    if (timedOut) {
      throw networkError(
        `YouTube caption lookup timed out after ${timeoutMs} ms.`,
        "Retry in a moment, or paste the transcript with paste (--paste) or pasteFile (--paste-file).",
        { reason: "timeout", videoId, timeoutMs },
      );
    }
    if (signal?.aborted) {
      throw networkError("YouTube caption lookup was aborted.", null, {
        reason: "aborted",
        videoId,
      });
    }
    throw mapLookupError(err, videoId);
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onExternalAbort);
  }
}

export async function youtubeTranscript({
  url,
  paste,
  pasteFile,
  outputPath,
  format = "json",
  timestamps = true,
  overwrite = false,
  fetchFn = fetch,
  signal,
} = {}) {
  const rawFormat = format == null ? "json" : String(format).trim().toLowerCase();
  if (!VALID_FORMATS.has(rawFormat)) {
    throw inputError(
      `Unsupported output format: ${format}`,
      'Choose one of: "json", "text", "srt", or "vtt".',
      { format },
    );
  }
  const normalizedFormat = rawFormat === "txt" ? "text" : rawFormat;

  const hasPasteText = paste !== undefined && paste !== null;
  const hasPasteFile = pasteFile !== undefined && pasteFile !== null;
  if (hasPasteText && hasPasteFile) {
    throw inputError(
      "Provide either paste or pasteFile, not both.",
      "Pass pasted transcript text with paste or a file path with pasteFile.",
    );
  }

  let source;
  let videoId = null;
  let canonicalUrl = null;
  let title = null;
  let language = null;
  let automatic = null;
  let cues;

  if (hasPasteText || hasPasteFile) {
    source = "paste";
    let rawPaste;
    if (hasPasteFile) {
      const absPasteFile = await ensureReadableFile(pasteFile);
      const fileInfo = await stat(absPasteFile);
      if (fileInfo.size > MAX_CAPTION_CHARS * 4) {
        throw inputError(
          `Transcript file exceeds the ${MAX_CAPTION_CHARS.toLocaleString("en-US")}-character limit.`,
          "Trim the pasted transcript file and try again.",
          { path: absPasteFile, bytes: fileInfo.size },
        );
      }
      rawPaste = await readFile(absPasteFile, "utf8");
    } else {
      if (typeof paste !== "string") {
        throw inputError("paste must be a string.");
      }
      rawPaste = paste;
    }

    if (rawPaste.length > MAX_CAPTION_CHARS) {
      throw inputError(
        `Pasted transcript exceeds the ${MAX_CAPTION_CHARS.toLocaleString("en-US")}-character limit.`,
        "Shorten the pasted transcript and try again.",
        { length: rawPaste.length },
      );
    }

    const parsePasted = await loadPastedCaptions();
    cues = parsePasted(rawPaste);
    if (!cues.length) {
      throw inputError(
        "No transcript captions found in pasted text.",
        "Paste YouTube transcript lines, SRT/VTT subtitles, or plain text (up to 500,000 characters and 15,000 cues).",
      );
    }
  } else {
    if (typeof url !== "string" || !url.trim()) {
      throw inputError(
        "A YouTube URL/video ID (url), pasted transcript (paste), or transcript file (pasteFile) is required.",
        "Pass an https://youtube.com/watch?v=... link, bare 11-character ID, paste (--paste) or pasteFile (--paste-file).",
      );
    }
    const resolvedId = resolveVideoId(url);
    if (!resolvedId) {
      throw inputError(
        "Invalid YouTube URL or video ID.",
        "Provide an https://youtube.com/watch?v=... link, https://youtu.be/... link, Shorts/Live/Embed URL, or bare 11-character video ID.",
      );
    }

    source = "youtube";
    const result = await stageStep("network", () => fetchYouTubeCaptions(resolvedId, { fetchFn, signal }));
    videoId = resolvedId;
    canonicalUrl = videoUrl(resolvedId);
    title = result.title;
    language = result.language;
    automatic = result.automatic;
    cues = result.cues;
  }

  const includeTimestamps = Boolean(timestamps);
  const rows = formatCuesToRows(cues);
  const text = formatPlainTranscript(cues, { timestamps: includeTimestamps });
  const plainText = formatPlainTranscript(cues, { timestamps: false });
  const srt = subtitles(rows, false);
  const vtt = subtitles(rows, true);

  let writtenPath = null;
  let bytes = null;
  let hash = null;

  if (outputPath !== undefined && outputPath !== null && outputPath !== "") {
    if (typeof outputPath !== "string" || !outputPath.trim()) {
      throw inputError("outputPath must be a non-empty file path string.");
    }
    let serialized;
    if (normalizedFormat === "text") {
      serialized = text;
    } else if (normalizedFormat === "srt") {
      serialized = srt;
    } else if (normalizedFormat === "vtt") {
      serialized = vtt;
    } else {
      serialized =
        JSON.stringify(
          {
            tool: "youtube",
            source,
            videoId,
            url: canonicalUrl,
            title,
            language,
            automatic,
            cueCount: cues.length,
            text,
            plainText,
            cues,
            srt,
            vtt,
          },
          null,
          2,
        ) + "\n";
    }
    const buffer = Buffer.from(serialized, "utf8");
    writtenPath = await writeOutputFile(outputPath, buffer, { overwrite, inputPaths: [pasteFile] });
    bytes = buffer.byteLength;
    hash = sha256(buffer);
  }

  return {
    tool: "youtube",
    source,
    videoId,
    url: canonicalUrl,
    title,
    language,
    automatic,
    cueCount: cues.length,
    text,
    plainText,
    cues,
    srt,
    vtt,
    outputPath: writtenPath,
    bytes,
    sha256: hash,
  };
}
