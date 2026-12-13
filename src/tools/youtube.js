import { el } from "./controls.js";
import { videoUrl } from "../youtube.js";

export const youtubeForm = `
  <div class="tx-source" role="group" aria-label="Transcript source">
    <button type="button" aria-pressed="true" id="tx-audio">Audio</button>
    <button type="button" aria-pressed="false" id="tx-youtube">YouTube</button>
  </div>
  <form id="yt-form" hidden>
    <label for="yt-url">YouTube video link</label>
    <input type="url" id="yt-url" placeholder="https://youtu.be/…" autocomplete="off" maxlength="2048" required>
    <small>ToolDrawer sends the video ID to YouTube for public captions. No video download.</small>
    <button id="yt-submit">Get transcript</button>
    <p id="yt-issue" role="alert" hidden></p>
    <details id="yt-import">
      <summary>Paste a transcript</summary>
      <small><span id="yt-open"></span> In the video description, choose Show transcript. Copy the text with timestamps and paste it here. It stays on your device.</small>
      <textarea id="yt-paste" rows="4" aria-label="Transcript text" placeholder="0:00 Welcome…" spellcheck="false"></textarea>
      <button type="button" class="hw-btn" id="yt-use">Use pasted transcript</button>
    </details>
  </form>`;

export function captionView(id, { title, cues, language, automatic, pasted }, browserLink) {
  const view = el("div", "yt-view");
  const image = el("img");
  image.alt = "";
  image.referrerPolicy = "no-referrer";
  image.onerror = () => image.remove();
  if (!pasted) image.src = "https://i.ytimg.com/vi/" + id + "/mqdefault.jpg";
  const heading = el("div", "yt-heading");
  const info = el("div");
  info.append(el("strong", "", title), el("small", "", pasted ? "Pasted on this device" : [language, automatic ? "Auto captions" : "YouTube captions"].filter(Boolean).join(" · ")));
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
