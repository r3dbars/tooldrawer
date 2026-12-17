import { modelBytes } from "./cached-model.js";
import { button, editor, el, followWords, line, playFile, save, select } from "./controls.js";
import { field, note, report } from "./workflow-kit.js";
import { timestamp, phrases } from "./formats.js";
import { mono, wav } from "./sound.js";
import { audioStrip } from "./transport.js";
import { infer } from "./inference.js";
const rate = 16000;
// Count timed items that fall outside the recording or run backwards.
function badRanges(items, seconds, ordered = true) {
  let issues = 0, last = 0;
  for (const { start, end } of items) {
    if (!(Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end >= start && end <= seconds + 0.05 && (!ordered || start >= last - 0.05))) issues++;
    else last = Math.max(last, start);
  }
  return issues;
}
export function parseCues(text) {
  const cues = [];
  for (const block of text
    .replace(/^\uFEFF/, "")
    .replace(/\r/g, "")
    .trim()
    .split(/\n[ \t]*\n/)) {
    const lines = block.split("\n");
    if (/^(WEBVTT|NOTE|STYLE|REGION)\b/.test(lines[0])) continue;
    const id = lines[0].includes("-->") ? "" : lines.shift();
    const timing = lines.shift();
    if (
      !timing?.match(/^(?:\d+:)?\d\d:\d\d[.,]\d{3}\s+-->\s+(?:\d+:)?\d\d:\d\d[.,]\d{3}/) ||
      !lines.join("").trim()
    )
      throw Error("Check caption timing and blank lines between cues.");
    cues.push({ id, timing, text: lines.join(" ") });
  }
  if (!cues.length || cues.length > 150) throw Error("Select 1 to 150 timed Spanish captions.");
  return cues;
}
export function exportCues(cues, vtt) {
  return (
    (vtt ? "WEBVTT\n\n" : "") +
    cues
      .map(({ id, timing, text }, i) => {
        const stamp = timing.replace(/(\d+):(\d\d)[.,](\d{3})/g, "$1:$2" + (vtt ? "." : ",") + "$3");
        const times = vtt
          ? stamp
          : stamp
              .split(/\s+-->\s+/)
              .map((s) => s.split(" ")[0])
              .map((s) => (s.split(":").length === 2 ? "00:" + s : s))
              .join(" --> ");
        return [id || String(i + 1), times, text].join("\n");
      })
      .join("\n\n") +
    "\n"
  );
}
export async function subtitlesWorkflow(ctx, file) {
  const cues = parseCues(await file.text());
  if (cues.some((c) => c.text.length > 500)) throw Error("Split long captions into cues under 500 characters.");
  const english = await infer(
    ctx,
    "translate-subtitles",
    cues.map((c) => c.text),
  );
  ctx.measure?.(
    "subtitle_cue_translations",
    cues.length,
    cues.filter((c, i) => {
      const n = english[i]?.trim().length || 0;
      return !n || n > c.text.length * 4 + 20 || n * 4 + 20 < c.text.length;
    }).length,
  );
  const list = el("div", "wf-list");
  function download(vtt) {
    save(
      new Blob([exportCues(cues, vtt)], { type: vtt ? "text/vtt" : "text/plain" }),
      vtt ? "english.vtt" : "english.srt",
    );
  }
  const bar = line(
    button("Save SRT", () => download(false), true),
    button("Save VTT", () => download(true)),
  );
  for (const [i, cue] of cues.entries()) {
    const box = editor(english[i], "English cue " + (i + 1));
    const card = el("section", "wf-card");
    card.append(note(cue.timing), el("div", "", cue.text), box);
    cue.text = box.value;
    box.oninput = () => {
      cue.text = box.value.trim();
      for (const b of bar.children) b.disabled = cues.some((c) => !c.text);
    };
    list.append(card);
  }
  ctx.show(list, bar);
}
export function editPCM(pcm, words, mode) {
  const copy = pcm.slice();
  const ranges = [];
  for (const word of words) {
    const pad = mode === "cut" ? 0 : 1280;
    const start = Math.max(0, Math.floor(word.start * rate) - pad);
    const end = Math.min(copy.length, Math.ceil(word.end * rate) + pad);
    if (end <= start) continue;
    if (ranges.length && ranges.at(-1)[1] >= start) ranges.at(-1)[1] = Math.max(end, ranges.at(-1)[1]);
    else ranges.push([start, end]);
  }
  let from = 0,
    to = 0;
  for (const [a, b] of ranges) {
    if (mode === "cut") {
      for (let j = 0; j < 64; j++) {
        if (a - 1 - j >= from) copy[a - 1 - j] *= j / 64;
        if (b + j < copy.length) copy[b + j] *= j / 64;
      }
      copy.copyWithin(to, from, a);
      to += a - from;
      from = b;
    } else
      for (let i = a; i < b; i++)
        copy[i] =
          mode === "mute"
            ? 0
            : 0.18 * Math.sin(((i - a) * Math.PI) / 8) * Math.min(1, (i - a) / 80, (b - i - 1) / 80);
  }
  copy.copyWithin(to, from);
  return copy.subarray(0, to + copy.length - from);
}
const normalizeWord = s => s.toLowerCase().replace(/[^\p{L}\d]/gu, "");

// Suggest the second copy of adjacent phrases, never cut without a preview.
// Bound the phrase length so a long transcript stays quick to open.
export function repeatedWords(words) {
  const tokens = words.map(w => normalizeWord(w.text));
  const repeats = [];
  for (let i = 0; i < words.length - 3; i++) {
    for (let n = 2; n <= 12 && i + n * 2 <= words.length; n++) {
      let j = 0;
      while (j < n && tokens[i + j] && tokens[i + j] === tokens[i + n + j]) j++;
      if (j !== n) continue;
      repeats.push(...words.slice(i + n, i + n * 2));
      i += n - 1;
      break;
    }
  }
  return repeats;
}
// Translate recognizer times to the shorter preview without moving the word buttons.
export function wordTimeline(words, cuts) {
  let removed = 0, last = 0;
  const timeline = [];
  words.forEach((word, index) => {
    if (cuts?.has(word)) {
      const start = Math.max(last, Math.floor(word.start * rate));
      last = Math.max(start, Math.ceil(word.end * rate));
      removed += last - start;
    } else {
      timeline.push({ index, start: word.start - removed / rate, end: word.end - removed / rate });
    }
  });
  return timeline;
}

function modify(ctx, pcm, words) {
  const cut = ctx.tool.id === "edit-audio";
  const original = playFile(ctx, wav(pcm, rate));
  const choices = el("div", "wf-words"),
    out = el("div", "wf-audition"),
    find = field("Mark a word or phrase");
  const mode = select("Replacement", { bleep: "Bleep", mute: "Mute" });
  const marked = new Set();
  const keepInView = followWords(choices);
  let current, measured = false;
  function follow(cuts) {
    const timeline = wordTimeline(words, cuts);
    let i = 0;
    return time => {
      if (time == null && (!original.paused || out.querySelector("audio")?.paused === false)) return;
      if (time != null) {
        while (i && timeline[i - 1].end > time) i--;
        while (i < timeline.length && timeline[i].end <= time) i++;
      }
      const next = time != null && timeline[i]?.start <= time ? choices.children[timeline[i].index] : null;
      if (current === next) return;
      keepInView(next);
      current?.removeAttribute("aria-current");
      current = next;
      if (!current) return;
      current.setAttribute("aria-current", "true");
    };
  }
  const preview = button(
    "Preview edit",
    event => {
      clear();
      const audio = editPCM(
        pcm,
        words.filter((w) => marked.has(w)),
        cut ? "cut" : mode.value,
      );
      if (!measured) {
        // First preview only: marked words that cover no samples, or an edit that removes everything.
        measured = true;
        const silent = [...marked].filter((w) => !(Math.ceil(w.end * rate) > Math.floor(w.start * rate))).length;
        ctx.measure?.("audio_edit_first_preview", marked.size, silent + (audio.length ? 0 : 1));
      }
      if (!audio.length) return out.append(note("Keep some of the recording."));
      const result = wav(audio, rate);
      original.pause();
      const player = playFile(ctx, result);
      original.onplay = () => player.pause();
      player.onplay = () => original.pause();
      const detail = cut ? ((pcm.length - audio.length) / rate).toFixed(1) + "s shorter" : "Edited recording";
      out.append(
        audioStrip(player, audio, "Edited recording", follow(cut ? marked : null)),
        line(note(detail), button("Save WAV", () => save(result, ctx.tool.id + ".wav"), true)),
      );
      const moveFocus = !event.detail || document.activeElement === preview;
      preview.hidden = true;
      if (moveFocus) out.querySelector(".round").focus({ preventScroll: true });
      out.scrollIntoView({ block: "nearest" });
      player.play().catch(() => {}); // The user can still press Play if the host blocks autoplay.
    },
    true,
  );
  function clear() {
    preview.hidden = false;
    original.onplay = null;
    const player = out.querySelector("audio");
    if (player) {
      player.pause();
      URL.revokeObjectURL(player.src);
    }
    out.replaceChildren();
  }
  const count = note("");
  const reset = button("Reset", () => {
    marked.clear();
    refresh();
  });
  count.setAttribute("aria-live", "polite");
  function refresh() {
    clear();
    [...choices.children].forEach((b, i) => b.setAttribute("aria-pressed", String(marked.has(words[i]))));
    count.textContent = marked.size === 1 ? "1 word marked" : marked.size + " words marked";
    reset.disabled = preview.disabled = !marked.size;
  }
  mode.onchange = refresh;
  for (const w of words) {
    const b = button(w.text, () => {
      if (marked.has(w)) marked.delete(w);
      else marked.add(w);
      refresh();
    });
    b.title = timestamp(w.start);
    choices.append(b);
  }
  const mark = button("Mark all", () => {
    const q = find.value.trim().split(/\s+/).map(normalizeWord);
    if (!q[0]) return find.focus();
    let found = false;
    words.forEach((_, i) => {
      if (q.every((t, j) => words[i + j] && normalizeWord(words[i + j].text) === t)) {
        found = true;
        q.forEach((_, j) => marked.add(words[i + j]));
      }
    });
    if (!found) {
      count.textContent = "No match. Try a shorter phrase.";
      return;
    }
    refresh();
  });
  find.enterKeyHint = "search";
  find.onkeydown = event => {
    if (event.key === "Enter" && !event.isComposing) mark.click();
  };
  const suggest = button(cut ? "Suggest fillers" : "Mark numbers", () => {
    const pattern = cut ? /^(uh+|um+|erm+|ah+)\b/i : /\d|\b(one|two|three|four|five|six|seven|eight|nine|zero)\b/i;
    const hits = words.filter(w => pattern.test(w.text));
    if (!hits.length) {
      count.textContent = cut ? "No fillers found. Tap any word to cut it." : "No numbers found. Tap words to mask them.";
      return;
    }
    hits.forEach(w => marked.add(w));
    refresh();
  });
  const repeats = cut ? repeatedWords(words) : [];
  const shortcuts = line(suggest);
  shortcuts.classList.add("wf-mark");
  if (repeats.length) {
    shortcuts.prepend(button("Mark repeats", () => {
      repeats.forEach(w => marked.add(w));
      refresh();
    }));
  }
  const search = el("details", "wf-find");
  search.append(el("summary", "", "Find a word or phrase"), line(find, mark));
  const editBar = line(...(cut ? [] : [mode]), preview);
  editBar.classList.add("wf-listen");
  ctx.show(
    audioStrip(original, pcm, "Original recording", follow()),
    shortcuts,
    choices,
    line(count, reset),
    search,
    editBar,
    out,
    note(cut ? "Tap a word again to keep it. Listen to the cut before saving." : "Listen for missed speech before sharing."),
  );
  refresh();
}
async function sounds(ctx, pcm) {
  const cdn = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-audio@0.10.21/";
  const { AudioClassifier, FilesetResolver } = await import(cdn + "audio_bundle.mjs");
  const model = await AudioClassifier.createFromOptions(await FilesetResolver.forAudioTasks(cdn + "wasm"), {
    baseOptions: {
      modelAssetBuffer: await modelBytes(
        "https://storage.googleapis.com/mediapipe-models/audio_classifier/yamnet/float32/1/yamnet.tflite",
        "4d8b4a53282dc83ef04e3e7dbc4fbc98082e34e44ed798e16c3a0cdd4c584faf", 4126810, ctx.signal),
    },
    maxResults: 4,
  });
  const events = [];
  let unlabeled = 0;
  try {
    for (let i = 0; i < pcm.length; i += rate) {
      ctx.status("Listening for sounds…", i / pcm.length);
      const frame = new Float32Array(rate);
      frame.set(pcm.subarray(i, i + rate));
      const [prediction] = model.classify(frame, rate);
      const labels = prediction.classifications[0].categories;
      if (!labels.length) unlabeled++;
      events.push({
        start: i / rate,
        end: Math.min(i + rate, pcm.length) / rate,
        text: labels.map((c) => c.categoryName).join(" · "),
      });
      if (events.length % 5 === 0) await new Promise((r) => setTimeout(r, 0));
    }
  } finally {
    model.close();
  }
  ctx.measure?.("sound_label_frames", events.length, unlabeled);
  return events;
}
function clips(ctx, pcm, events, sound, words = events) {
  const q = field(sound ? "Search sound labels" : "Search the transcript"),
    list = el("div", "wf-list"),
    out = el("div");
  const source = playFile(ctx, wav(pcm, rate));
  const start = field("Start seconds"),
    end = field("End seconds");
  start.inputMode = end.inputMode = "decimal";
  function show() {
    const old = out.querySelector("audio");
    if (old) {
      old.pause();
      URL.revokeObjectURL(old.src);
    }
    out.replaceChildren();
    const a = Number(start.value.replace(",", ".")),
      b = Number(end.value.replace(",", "."));
    if (
      !start.value ||
      !Number.isFinite(a) ||
      !Number.isFinite(b) ||
      !(a >= 0 && b > a && b <= pcm.length / rate + 0.001)
    )
      return out.append(note("Check start and end seconds."));
    const excerpt = pcm.subarray(Math.floor(a * rate), Math.ceil(b * rate));
    const blob = wav(excerpt, rate);
    const quote = words
      .filter((e) => e.end > a && e.start < b)
      .map((e) => e.text)
      .join(" ");
    const player = playFile(ctx, blob);
    source.onplay = () => player.pause();
    player.onplay = () => source.pause();
    out.append(
      audioStrip(player, excerpt, "Selected excerpt"),
      line(button("Save WAV", () => save(blob, "excerpt.wav"), true)),
      report(ctx, timestamp(a) + " – " + timestamp(b) + "\n" + quote),
    );
  }
  function filter() {
    list.replaceChildren();
    const target = q.value.toLowerCase().trim();
    const matches = events.filter((e) => e.text.toLowerCase().includes(target));
    if (!sound && !matches.length && target) {
      const clean = (s) => s.toLowerCase().replace(/[^\p{L}\d]/gu, "");
      const terms = target.split(/\s+/).map(clean);
      for (let i = 0; i <= words.length - terms.length; i++) {
        if (!terms.every((t, j) => clean(words[i + j].text) === t)) continue;
        const excerpt = words.slice(i, i + terms.length);
        matches.push({
          start: excerpt[0].start,
          end: excerpt.at(-1).end,
          text: excerpt.map((w) => w.text).join(" "),
        });
      }
    }
    if (!matches.length) list.append(note("No match. Try a shorter phrase."));
    for (const e of matches) {
      const b = button(timestamp(e.start).slice(0, 8) + " · " + e.text, () => {
        source.pause();
        start.value = Math.max(0, e.start - (sound ? 0 : 2)).toFixed(3);
        end.value = Math.min(pcm.length / rate, e.end + (sound ? 0 : 2)).toFixed(3);
        show();
      });
      list.append(b);
    }
  }
  start.onchange = end.onchange = show;
  start.oninput = end.oninput = () => {
    const audio = out.querySelector("audio");
    if (audio) {
      audio.pause();
      URL.revokeObjectURL(audio.src);
    }
    out.replaceChildren();
  };
  q.oninput = filter;
  list.style.cssText = "max-height:calc(var(--panel-height) * .32);overflow:auto;grid-auto-rows:max-content";
  const from = el("label", "note", "Start (s)");
  const to = el("label", "note", "End (s)");
  from.append(start);
  to.append(end);
  start.placeholder = "0.00";
  end.placeholder = (pcm.length / rate).toFixed(2);
  ctx.show(
    note(
      sound
        ? "Predicted sounds · tap a second to check it."
        : "Tap a passage for two seconds of context on each side.",
    ),
    audioStrip(source, pcm, "Original recording"),
    q,
    list,
    line(from, to),
    out,
  );
  filter();
}
async function speakers(ctx, pcm, words) {
  const turns = await infer(ctx, "speaker-turns", pcm);
  const list = el("div", "wf-list"),
    out = el("div");
  const names = [field("Speaker A", "Speaker A"), field("Speaker B", "Speaker B")];
  const filter = select("Keep turns", { all: "Both speakers", 0: "A only", 1: "B only" });
  const blocks = [];
  const player = playFile(ctx, wav(pcm, rate));
  ctx.measure?.("speaker_turn_times", turns.length, badRanges(turns, pcm.length / rate, false));
  let uncovered = 0;
  for (const w of words) {
    const mid = (w.start + w.end) / 2;
    const t = turns.find((t) => t.start <= mid && t.end >= mid);
    if (!t) uncovered++;
    const id = t?.id ?? blocks.at(-1)?.id ?? 0;
    const last = blocks.at(-1);
    if (!last || last.id !== id || w.start - last.end > 1.2 || w.start - last.start > 10)
      blocks.push({ ...w, id });
    else {
      last.text += " " + w.text;
      last.end = w.end;
    }
  }
  ctx.measure?.("speaker_word_coverage", words.length, uncovered);
  function refresh() {
    out.replaceChildren(
      report(
        ctx,
        blocks
          .filter((b) => filter.value === "all" || filter.value == b.pick.value)
          .map((b) => timestamp(b.start) + " " + names[b.pick.value].value + " · " + b.area.value)
          .join("\n"),
      ),
    );
  }
  for (const b of blocks) {
    b.pick = select("Speaker at " + timestamp(b.start), { 0: "A", 1: "B" });
    b.pick.value = String(b.id % 2);
    b.area = editor(b.text, "Words at " + timestamp(b.start));
    list.append(
      line(
        button(timestamp(b.start), () => {
          player.currentTime = b.start;
          player.play().catch(() => {});
        }),
        b.pick,
      ),
      b.area,
    );
  }
  list.oninput = filter.onchange = names[0].oninput = names[1].oninput = refresh;
  ctx.show(
    note("Estimated A/B labels can switch. Replay each turn and correct before sharing."),
    audioStrip(player, pcm, "Original recording"),
    line(...names),
    list,
    filter,
    out,
  );
  refresh();
}
export async function audioWorkflow(ctx, file) {
  const pcm = await mono(file, rate),
    id = ctx.tool.id;
  if (!pcm.length || pcm.length > rate * (id === "speaker-turns" ? 120 : 600))
    throw Error("Choose up to 2 minutes for speakers or 10 minutes for audio edits.");
  if (id === "find-sound") return clips(ctx, pcm, await sounds(ctx, pcm), true);
  const words = await infer(ctx, "speech", pcm.slice());
  ctx.measure?.("speech_word_times", words.length, badRanges(words, pcm.length / rate));
  if (!words.length) throw Error("No clear speech found.");
  if (id === "speaker-turns") return speakers(ctx, pcm, words);
  if (id === "clip-proof") {
    const passages = phrases(words);
    ctx.measure?.("clip_passage_times", passages.length, badRanges(passages, pcm.length / rate));
    return clips(ctx, pcm, passages, false, words);
  }
  modify(ctx, pcm, words);
}
