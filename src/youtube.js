const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const FAST_YT_RE =
  /^https:\/\/(?:(?:www\.|m\.|music\.)?youtube\.com\/(?:watch\?v=([A-Za-z0-9_-]{11})(?:&(?!(?:[^#]*&)?v(?:=|&|#|$))[^\x00-\x20#%\\]*)?|(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})\/?(?:\?[^\x00-\x20#\\]*)?)|youtu\.be\/([A-Za-z0-9_-]{11})\/?(?:\?[^\x00-\x20#\\]*)?)(?:#[^\x00-\x1f]*)?$/;
const HAS_YOUTU_RE = /youtu/i;
const SPECIAL_URL_CHAR_RE = /[^\x20-\x7e]|%/;

// Keep share tokens, playlist IDs and tracking parameters out of lookups.
export const validVideoId = id => typeof id === "string" && VIDEO_ID_RE.test(id);
export const videoUrl = id => "https://www.youtube.com/watch?v=" + id;

function isYoutubeHost(host) {
  return (
    host === "www.youtube.com" ||
    host === "youtube.com" ||
    host === "m.youtube.com" ||
    host === "music.youtube.com"
  );
}

export function youtubeId(input) {
  if (typeof input !== "string" || input.length > 2048) return null;
  const trimmed = input.trim();

  const fast = FAST_YT_RE.exec(trimmed);
  if (fast) return fast[1] || fast[2] || fast[3];

  // Fast reject strings that cannot parse into an https:// YouTube URL without throwing.
  // Only plain ASCII without % reaches the URL parser unchanged. The parser maps
  // full-width letters, drops soft hyphens and decodes % in hosts, so anything
  // else takes the full path. "https:youtu.be/" plus an ID is the shortest match.
  if (!SPECIAL_URL_CHAR_RE.test(trimmed)) {
    const c0 = trimmed.charCodeAt(0) | 32;
    if (trimmed.length < 26 || c0 !== 104 || trimmed.slice(0, 6).toLowerCase() !== "https:" || !HAS_YOUTU_RE.test(trimmed)) {
      return null;
    }
  }

  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    const pathname = url.pathname;
    const s1 = pathname.indexOf("/", 1);
    let path, segment;
    if (s1 === -1) {
      path = pathname.slice(1);
      segment = "";
    } else {
      path = pathname.slice(1, s1);
      const s2 = pathname.indexOf("/", s1 + 1);
      if (s2 === -1) {
        segment = pathname.slice(s1 + 1);
      } else {
        if (s2 !== pathname.length - 1) return null;
        segment = pathname.slice(s1 + 1, s2);
      }
    }
    let id;
    if (url.hostname === "youtu.be" && !segment) id = path;
    else if (isYoutubeHost(url.hostname)) {
      if (path === "watch" && !segment) {
        const vs = url.searchParams.getAll("v");
        if (vs.length === 1) id = vs[0];
      } else if (path === "shorts" || path === "embed" || path === "live") {
        id = segment;
      }
    }
    return validVideoId(id) ? id : null;
  } catch {
    return null;
  }
}
