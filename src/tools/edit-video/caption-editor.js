// A row stays put while you edit it, even when you change its punctuation.
// Only that row is aligned again, always against the recording's original clock.
import { button, el, followWords, leaveField } from "../controls.js";
import { glyph } from "../../ui/components/controls.js";
import { formatTime } from "../../ui/components/clock.js";
import { captionRows, retimeWords } from "./caption-text.js";

export function transcript(words, video, play, update, keep) {
  const panel = el("div", "cc-edit"), list = el("div", "cc-transcript");
  const follow = followWords(list);
  list.setAttribute("role", "group");
  list.setAttribute("aria-label", "Transcript");
  const rows = captionRows(words).map(original => ({
    original, words: original, start: original[0].start, text: original.map(w => w.text).join(" "),
  }));
  // Same as fadeMore in controls.js. Borrowing that one from the page would add it to every page.
  const fade = () => list.classList.toggle("has-more", list.scrollHeight - list.clientHeight - list.scrollTop > 2);
  list.addEventListener("scroll", fade, { passive: true });
  if (typeof ResizeObserver === "function") new ResizeObserver(fade).observe(list);
  if (rows.length > 40) list.classList.add("cc-long");
  const past = [], future = [];
  let current, listening, group, lastWord, composing;
  const back = historyKey("Undo", "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3", past, future);
  const next = historyKey("Redo", "m15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3", future, past);
  const tools = el("div", "cc-history");
  tools.append(back, next);
  const hint = el("span", "cc-hint", "Transcript");
  const skip = button("Skip to Save video", () => keep.focus());
  skip.className = "cc-skip";
  const head = el("div", "cc-edit-head");
  head.append(hint, tools);
  panel.append(skip, head, list);

  function historyKey(name, path, from, to) {
    const key = button("", () => travel(from, to));
    key.className = "cc-history-key";
    key.innerHTML = glyph(path);
    key.title = name;
    key.setAttribute("aria-label", name);
    key.disabled = true;
    key.onpointerdown = key.onmousedown = e => e.preventDefault();
    return key;
  }
  function travel(from, to) {
    if (composing || !from.length) return;
    group = null;
    const { row, text, caret } = from.pop();
    const { field } = row;
    to.push({ row, text: field.value, caret: field.selectionStart });
    field.value = text;
    field.setSelectionRange(caret, caret);
    apply(row);
    if (list.contains(document.activeElement)) field.focus({ preventScroll: true });
    reveal(row);
  }
  function input(row, composition) {
    const now = performance.now();
    const separate = row.deleteRange || composition;
    if (separate || group?.row !== row || now - group.time > 1000) {
      past.push(composition ?? { row, text: row.text, caret: row.caret ?? row.text.length });
      if (past.length > 100) past.shift();
    }
    group = separate ? null : { row, time: now };
    row.deleteRange = false;
    future.length = 0;
    apply(row);
  }
  function apply(row) {
    row.text = row.field.value;
    row.words = retimeWords(row.original, row.text);
    // Imported times can overlap. A split at the end of this row must
    // never cross the first spoken word in the following row.
    if (row.words.at(-1)?.start >= row.end) {
      const bounded = row.original.map(w => ({ ...w, end: Math.min(w.end, row.end) }));
      row.words = retimeWords(bounded, row.text);
    }
    row.mirror.textContent = row.text + "\u200b";
    fade();
    lastWord = null;
    back.disabled = !!composing || !past.length;
    next.disabled = !!composing || !future.length;
    const revised = rows.flatMap(r => r.words);
    hint.textContent = revised.length ? "Transcript" : "Add text to save";
    try { update(revised); }
    finally { if (composing && keep) keep.disabled = true; }
    seekCaret(row);
  }

  // Map the timed tokens back to the text as typed, including extra spaces,
  // separated punctuation and imported times that cover several words.
  function ranges(row) {
    let cursor = 0;
    const space = /[\s\u200b\u2060]/u;
    const advance = () => {
      while (cursor < row.text.length && space.test(row.text[cursor])) cursor++;
    };
    return row.words.map(word => {
      advance();
      const start = cursor;
      for (let i = 0; i < word.text.length; i++) {
        if (space.test(word.text[i])) continue;
        advance();
        cursor++;
      }
      return { start, end: cursor };
    });
  }
  // A click or arrow key checks the word at the caret. Leave native text
  // selection, double-click, long press and the phone keyboard alone.
  function seekCaret(row) {
    const { field } = row, pos = field.selectionStart;
    const found = ranges(row).findIndex(range => range.end >= pos);
    const index = found < 0 ? row.words.length - 1 : found;
    const word = row.words[index];
    video.pause();
    const at = word?.start ?? row.start;
    // Step inside the word to avoid rounding the media clock to the prior one.
    const until = Math.min(row.words[index + 1]?.start ?? row.end, word?.end ?? at);
    const time = at + Math.min(0.04, (until - at) / 2);
    if (Math.abs(video.currentTime - time) > 0.001) video.currentTime = time;
  }
  function reveal(row) {
    const box = list.getBoundingClientRect(), rect = row.node.getBoundingClientRect();
    // The last 40 pixels fade out while there is more below.
    const bottom = box.bottom - 40;
    if (rect.height > box.height && row.field === document.activeElement) {
      // Follow the caret, even if the mirror has a highlighted word in it.
      const text = document.createTreeWalker(row.mirror, NodeFilter.SHOW_TEXT);
      let node = text.nextNode(), offset = row.field.selectionEnd;
      while (node && offset > node.length) { offset -= node.length; node = text.nextNode(); }
      if (!node) return;
      const range = document.createRange();
      range.setStart(node, offset);
      range.collapse(true);
      const caret = range.getBoundingClientRect();
      if (caret.bottom > bottom) list.scrollTop += caret.bottom - bottom + 6;
      else if (caret.top < box.top) list.scrollTop += caret.top - box.top - 6;
    } else if (rect.top < box.top || rect.bottom > bottom)
      list.scrollTop += rect.top - box.top - Math.max(0, (box.height - rect.height) / 2);
  }
  function listen(row) {
    if (row === listening && !video.paused) return video.pause();
    video.currentTime = row.start;
    listening = row;
    if (video.paused) play.click();
  }
  const stopLine = () => { listening = null; };
  video.addEventListener("pause", stopLine);
  play.parentElement.querySelector(".scrub").addEventListener("input", stopLine, true);

  function makeRow(row, i) {
    const stamp = formatTime(Math.round(row.start));
    const node = row.node = el("div", "cc-row");
    const time = row.time = button("", () => listen(row));
    time.className = "cc-stamp";
    time.innerHTML = glyph("M7 4 20 12 7 20Z", "cc-start") + glyph("M8 5v14M16 5v14", "cc-pause");
    time.append(stamp);
    time.setAttribute("aria-label", "Play caption at " + stamp);
    const copy = el("div", "cc-copy");
    // The mirror sizes the field without reading layout on every keystroke.
    // It also paints a background behind the spoken word during playback.
    const mirror = row.mirror = el("div", "cc-mirror", row.text + "\u200b");
    mirror.setAttribute("aria-hidden", "true");
    const field = row.field = el("textarea");
    field.rows = 1;
    field.value = row.text;
    field.placeholder = "No caption";
    field.enterKeyHint = "done";
    field.setAttribute("aria-label", "Caption " + (i + 1) + " at " + stamp);
    field.onfocus = () => { video.pause(); reveal(row); };
    field.onclick = () => seekCaret(row);
    field.onkeyup = e => {
      if (!e.isComposing && /^(Arrow|Home|End)/.test(e.key)) { seekCaret(row); reveal(row); }
    };
    field.onblur = () => { group = null; };
    field.onbeforeinput = e => {
      row.caret = field.selectionStart;
      // Undo a word or selection deletion separately from typing on either side.
      row.deleteRange = !e.isComposing && /^delete/.test(e.inputType) &&
        (field.selectionEnd > row.caret || /^deleteWord/.test(e.inputType));
      if (e.isComposing || !e.cancelable) return;
      if (e.inputType === "insertLineBreak") { e.preventDefault(); field.blur(); }
      if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
        e.preventDefault();
        if (e.inputType === "historyUndo") travel(past, future);
        else travel(future, past);
      }
    };
    field.addEventListener("compositionstart", () => {
      composing = { row, text: row.text, caret: field.selectionStart };
      back.disabled = next.disabled = true;
      if (keep) keep.disabled = true;
    });
    field.addEventListener("compositionend", () => {
      const before = composing;
      composing = null;
      if (before && before.text !== field.value) input(row, before);
      else apply(row);
    });
    field.oninput = () => {
      if (composing) apply(row);
      else if (row.text !== field.value) input(row);
      reveal(row);
    };
    field.onkeydown = e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); group = null; leaveField(field); }
      if (!(e.ctrlKey || e.metaKey) || e.altKey || !/^[zy]$/i.test(e.key)) return;
      e.preventDefault();
      if (e.shiftKey || e.key.toLowerCase() === "y") travel(future, past);
      else travel(past, future);
    };
    copy.append(mirror, field);
    node.append(time, copy);
    list.append(node);
  }
  function track(word, open = false) {
    const at = video.currentTime;
    if (listening && at >= listening.end && !video.paused) {
      const { start, end } = listening;
      video.pause();
      // Hold the last frame of this line even when the next one starts immediately.
      video.currentTime = Math.max(start, end - 0.02);
      return;
    }
    if (!open && panel.hidden) return;
    let lo = 0, hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rows[mid].start <= at) lo = mid + 1;
      else hi = mid;
    }
    const row = rows[Math.max(0, lo - 1)];
    if (current !== row || lastWord !== word) {
      if (current) {
        current.node.classList.remove("cc-now");
        current.mirror.textContent = current.text + "\u200b";
      }
      current = row;
      lastWord = word;
      row.node.classList.add("cc-now");
      const index = word && row.words.indexOf(word);
      const match = word && ranges(row)[index];
      if (match) row.mirror.replaceChildren(row.text.slice(0, match.start),
        el("mark", "", row.text.slice(match.start, match.end)), row.text.slice(match.end) + "\u200b");
      if (!list.contains(document.activeElement) || document.activeElement.tagName !== "TEXTAREA") follow(row.node);
    }
    if (open) reveal(row);
    const playing = listening && !video.paused ? listening : null;
    if (playing !== active) {
      for (const r of [active, playing]) if (r) {
        r.time.classList.toggle("cc-playing", r === playing);
        r.time.setAttribute("aria-label", (r === playing ? "Pause" : "Play") + " caption at " + formatTime(Math.round(r.start)));
      }
      active = playing;
    }
  }
  let active;
  rows.forEach((r, i) => {
    r.end = Math.min(rows[i + 1]?.start ?? Infinity, r.original.at(-1).end + 0.1);
    makeRow(r, i);
  });
  function revealFocus() {
    const row = rows.find(r => r.field === document.activeElement);
    if (row) reveal(row);
  }
  return { panel, track, stopLine, revealFocus };
}
