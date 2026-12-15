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
  const baseHref = videoUrl(id) + "&t=";
  let filtered, filteredIdx = null, index, lower = null, lastPhrase = "";
  function buildBatch() {
    const end = Math.min(index + 50, filtered.length);
    const frag = document.createDocumentFragment();
    for (; index < end; index++) {
      const { ms, text, time } = filtered[index];
      const row = el("div");
      if (ms == null) {
        row.textContent = text;
        frag.appendChild(row);
        continue;
      }
      const link = browserLink();
      link.href = baseHref + Math.floor(ms / 1000) + "s";
      link.textContent = time;
      link.setAttribute("aria-label", "Open YouTube at " + time);
      row.append(link, el("span", "", text));
      frag.appendChild(row);
    }
    more.hidden = index === filtered.length;
    return frag;
  }
  more.onclick = () => {
    const next = list.childElementCount;
    list.append(buildBatch());
    const row = list.children[next];
    row.tabIndex = -1;
    (row.querySelector("a") || row).focus();
  };
  search.oninput = () => {
    const phrase = search.value.trim().toLowerCase();
    if (!phrase) {
      filtered = cues;
      filteredIdx = null;
    } else {
      if (!lower) {
        const n = cues.length;
        lower = new Array(n);
        for (let i = 0; i < n; i++) lower[i] = cues[i].text.toLowerCase();
      }
      const nextFiltered = [];
      const nextIdx = [];
      if (lastPhrase && filteredIdx && phrase.startsWith(lastPhrase)) {
        for (let i = 0; i < filteredIdx.length; i++) {
          const ci = filteredIdx[i];
          if (lower[ci].includes(phrase)) {
            nextFiltered.push(cues[ci]);
            nextIdx.push(ci);
          }
        }
      } else {
        for (let i = 0; i < lower.length; i++) {
          if (lower[i].includes(phrase)) {
            nextFiltered.push(cues[i]);
            nextIdx.push(i);
          }
        }
      }
      filtered = nextFiltered;
      filteredIdx = nextIdx;
    }
    lastPhrase = phrase;
    count.textContent = filtered.length ? filtered.length + (filtered.length === 1 ? " caption" : " captions") : "No matches";
    index = 0;
    list.scrollTop = 0;
    list.replaceChildren(buildBatch());
  };
  search.oninput();
  return view;
}
