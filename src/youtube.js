// Keep share tokens, playlist IDs and tracking parameters out of lookups.
export const validVideoId = id => typeof id === "string" && /^[A-Za-z0-9_-]{11}$/.test(id);
export const videoUrl = id => "https://www.youtube.com/watch?v=" + id;

export function youtubeId(input) {
  if (typeof input !== "string" || input.length > 2048) return null;
  try {
    const url = new URL(input.trim());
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
