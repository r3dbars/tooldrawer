import { el } from "./controls.js";
import { videoUrl } from "../youtube.js";
import { control, reportError } from "../ui/metrics.js";
import { editShape } from "../telemetry/vocab.js";

// Bounded codes for the caption lookup's own error replies. The video link
// and ID never reach telemetry.
const LOOKUP_CODES = { lookup_blocked: "host_refused", busy: "busy", video_unavailable: "not_supported", bad_json: "parse_failed" };

// Report a failed caption lookup. `error` is the lookup reply's error label
// (or "bad_json"), `status` its HTTP status, `err` a thrown fetch error.
// "No captions" and an empty caption list are answers, not failures, and a
// cancelled lookup is the person's choice, so none of them is reported.
export function reportCaptionLookup({ error, status, err, timedOut, cancelled, empty } = {}) {
  try {
    if (cancelled || empty || error === "no_captions") return;
    let failure;
    if (timedOut) failure = { name: "TimeoutError", code: "timeout", message: "Caption lookup timed out" };
    else if (LOOKUP_CODES[error]) failure = { name: "CaptionError", code: LOOKUP_CODES[error], message: "Caption lookup " + error };
    else if (error) failure = { name: "CaptionError", status: Number.isInteger(status) ? status : undefined, message: "Caption lookup failed" };
    else failure = err ?? { name: "CaptionError", message: "Caption lookup failed" };
    reportError("network", failure, { tool: "youtube", err_site: "caption_lookup" });
  } catch {}
}

export const youtubeForm = `
  <form id="yt-form" hidden novalidate>
    <label for="yt-url">YouTube video link</label>
    <input type="url" id="yt-url" placeholder="https://youtu.be/…" autocomplete="off" maxlength="2048" required>
    <small>Paste a link to get public captions from YouTube. Only the video ID is sent.</small>
    <button id="yt-submit">Get transcript</button>
    <p id="yt-issue" role="alert" hidden></p>
    <details id="yt-import">
      <summary>Paste a transcript</summary>
      <small><span id="yt-open"></span> In the video description, choose Show transcript. Copy the text with timestamps and paste it here. It stays on your device.</small>
      <textarea id="yt-paste" rows="4" aria-label="Transcript text" placeholder="0:00 Welcome…" spellcheck="false"></textarea>
      <button type="button" class="hw-btn" id="yt-use">Use pasted transcript</button>
    </details>
  </form>`;

// "en" reads as "English". An unknown or malformed code stays as it came.
export function languageName(code) {
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(code) || code; } catch { return code; }
}

export function captionView(id, { title, cues, language, automatic, pasted }, browserLink) {
  const view = el("div", "yt-view");
  const image = el("img");
  image.alt = "";
  image.referrerPolicy = "no-referrer";
  image.onerror = () => image.remove();
  if (!pasted) image.src = "https://i.ytimg.com/vi/" + id + "/mqdefault.jpg";
  const heading = el("div", "yt-heading");
  const info = el("div");
  info.append(el("strong", "", title), el("small", "", pasted ? "Pasted on this device" : [language && languageName(language), automatic ? "Auto captions" : "YouTube captions"].filter(Boolean).join(" · ")));
  if (!pasted) heading.append(image);
  heading.append(info);
  const search = el("input");
  search.type = "search";
  search.placeholder = "Search transcript";
  search.setAttribute("aria-label", search.placeholder);
  const count = el("small"), list = el("div", "yt-list");
  count.setAttribute("role", "status");
  const more = el("button", "ghost", "Show more");
  more.type = "button";
  more.setAttribute("data-td-control", "video.caption_more");
  view.append(heading, search, count, list, more);
  let filtered, index;
  function append() {
    const end = Math.min(index + 50, filtered.length);
    for (; index < end; index++) {
      const { ms, text, time } = filtered[index];
      const row = el("div");
      if (ms == null) {
        row.textContent = text;
        list.append(row);
        continue;
      }
      const link = browserLink();
      link.href = videoUrl(id) + "&t=" + Math.floor(ms / 1000) + "s";
      link.textContent = time;
      link.setAttribute("aria-label", "Open YouTube at " + time);
      const at = index;
      // browserLink owns onclick, so listen beside it.
      link.addEventListener?.("click", (event) => {
        if (event.isTrusted) control("video.caption_jump", { tool: "youtube", index: at, position_s: Math.floor(ms / 1000) });
      });
      row.append(link, el("span", "", text));
      list.append(row);
    }
    more.hidden = index === filtered.length;
  }
  more.onclick = () => {
    const next = list.childElementCount;
    append();
    const row = list.children[next];
    row.tabIndex = -1;
    (row.querySelector("a") || row).focus();
  };
  // One search session per focus: lengths and match count only, never the words.
  let searchStart = null;
  search.onfocus = () => { searchStart = search.value; };
  search.onblur = () => {
    if (searchStart !== null && searchStart !== search.value)
      control("video.caption_search", { tool: "youtube", ...editShape(searchStart, search.value), count: filtered.length });
    searchStart = null;
  };
  search.oninput = () => {
    const phrase = search.value.trim().toLowerCase();
    filtered = phrase ? cues.filter(c => c.text.toLowerCase().includes(phrase)) : cues;
    count.textContent = filtered.length ? filtered.length + (filtered.length === 1 ? " caption" : " captions") : "No matches";
    index = 0;
    list.replaceChildren();
    list.scrollTop = 0;
    append();
  };
  search.oninput();
  return view;
}
