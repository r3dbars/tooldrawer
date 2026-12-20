// Keep share tokens, playlist IDs and tracking parameters out of lookups.
export const validVideoId = id => typeof id === "string" && /^[A-Za-z0-9_-]{11}$/.test(id);
export const videoUrl = id => "https://www.youtube.com/watch?v=" + id;

// A link typed or copied without its scheme ("youtube.com/watch?v=…").
const BARE_LINK = /^(?:(?:www|m|music)\.)?(?:youtube\.com|youtu\.be)\//i;

export function youtubeId(input) {
  if (typeof input !== "string" || input.length > 2048) return null;
  try {
    const text = input.trim();
    const url = new URL(BARE_LINK.test(text) ? "https://" + text : text);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    const [, path, segment, ...rest] = url.pathname.split("/");
    if (rest.length && rest.join("/") !== "") return null;
    let id;
    if (url.hostname === "youtu.be" && !segment) id = path;
    if (["www.youtube.com", "youtube.com", "m.youtube.com", "music.youtube.com"].includes(url.hostname)) {
      if (path === "watch" && !segment && url.searchParams.getAll("v").length === 1) id = url.searchParams.get("v");
      if (["shorts", "embed", "live"].includes(path)) id = segment;
    }
    return validVideoId(id) ? id : null;
  } catch { return null; }
}
