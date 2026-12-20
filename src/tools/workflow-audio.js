import { modelBytes } from "./cached-model.js";
import { verifiedImport } from "./verified-import.js";
import { button, editor, el, followWords, line, playFile, save, select } from "./controls.js";
import { field, note, report, coded, ctl, editSession, markReported as reported } from "./workflow-kit.js";
import { unknownWorkflow } from "./workflow-list.js";
import { timestamp, phrases } from "./formats.js";
import { mono, wav } from "./sound.js";
import { audioStrip } from "./transport.js";
import { infer } from "./inference.js";
import { timeModel } from "./workflow-models.js";
import { control, modelTimer, reportError } from "../ui/metrics.js";
import { modelLabels } from "../telemetry/vocab.js";
import { editShape } from "../telemetry/vocab.js";
import { turnAt, speakerLabel } from "./speaker-labels.js";
import { editPCM, phraseMatches, repeatedWords, suggestedWords, wordTimeline } from "./word-edit.js";
import { findPassages, passageBounds } from "./quote-search.js";
import { YAMNET, labelFrames } from "./sound-labels.js";
export { editPCM, repeatedWords, wordTimeline };
import { parseCues, exportCues } from "./subtitle-cues.js";
export { parseCues, exportCues };
const rate = 16000;
// MODEL_IDS has no sound classifier label yet; modelTimer records "other" until it does.
const SOUND_MODEL = "yamnet";
// Count timed items that fall outside the recording or run backwards.
function badRanges(items, seconds, ordered = true) {
  let issues = 0, last = 0;
  for (const { start, end } of items) {
    if (!(Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end >= start && end <= seconds + 0.05 && (!ordered || start >= last - 0.05))) issues++;
    else last = Math.max(last, start);
  }
  return issues;
}
export async function subtitlesWorkflow(ctx, file) {
  const cues = parseCues(await file.text());
  if (cues.some((c) => c.text.length > 500)) throw coded("Split long captions into cues under 500 characters.", "too_large");
  // Load timing and model-stage failures: model_load / error with the translation model label.
  const english = await timeModel(ctx, "translate-subtitles", (c) =>
    infer(
      c,
      "translate-subtitles",
      cues.map((cue) => cue.text),
    ),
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
    button("Save SRT", () => {
      ctl(ctx, "studio.save_srt", { count: cues.length });
      download(false);
    }, true),
    button("Save VTT", () => {
      ctl(ctx, "studio.save_vtt", { count: cues.length });
      download(true);
    }),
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
    editSession(box, (shape) => ctl(ctx, "studio.cue_edit", { ...shape, index: i, count: cues.length }));
    list.append(card);
  }
  ctx.show(list, bar);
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
      ctl(ctx, "studio.preview_edit", { count: marked.size });
      if (!audio.length) return out.append(note("Keep some of the recording."));
      const result = wav(audio, rate);
      original.pause();
      const player = playFile(ctx, result);
      original.onplay = () => player.pause();
      player.onplay = () => original.pause();
      const detail = cut ? ((pcm.length - audio.length) / rate).toFixed(1) + "s shorter" : "Edited recording";
      out.append(
        audioStrip(player, audio, "Edited recording", follow(cut ? marked : null)),
        line(note(detail), button("Save WAV", () => {
          ctl(ctx, "studio.save_wav", { count: marked.size });
          save(result, ctx.tool.id + ".wav");
        }, true)),
      );
      const moveFocus = !event.detail || document.activeElement === preview;
      preview.hidden = true;
      if (moveFocus) out.querySelector(".round").focus({ preventScroll: true });
      out.scrollIntoView({ block: "nearest" });
      // The user can still press Play if the host blocks autoplay.
      player.play().catch((err) => reportError("playback", err, { tool: ctx.tool.id }));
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
    ctl(ctx, "studio.reset_marks", { count: marked.size });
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
  mode.addEventListener("change", () => ctl(ctx, "studio.replacement", { index: mode.selectedIndex }));
  for (const [i, w] of words.entries()) {
    const b = button(w.text, () => {
      if (marked.has(w)) marked.delete(w);
      else marked.add(w);
      ctl(ctx, "studio.word_toggle", { on: marked.has(w), index: i, count: marked.size });
      refresh();
    });
    b.title = timestamp(w.start);
    choices.append(b);
  }
  const mark = button("Mark all", () => {
    const hits = phraseMatches(words, find.value);
    if (!hits) return find.focus();
    const found = hits.matches > 0, matches = hits.matches;
    hits.words.forEach((w) => marked.add(w));
    ctl(ctx, "studio.mark_phrase", { on: found, count: matches });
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
    const hits = suggestedWords(words, cut);
    ctl(ctx, cut ? "studio.suggest_fillers" : "studio.mark_numbers", { count: hits.length });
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
      ctl(ctx, "studio.mark_repeats", { count: repeats.length });
      repeats.forEach(w => marked.add(w));
      refresh();
    }));
  }
  const search = el("details", "wf-find");
  search.append(el("summary", "", "Find a word or phrase"), line(find, mark));
  search.addEventListener("toggle", () => ctl(ctx, "studio.find_open", { on: search.open }));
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
  const cdn = YAMNET.bundle;
  const tool = ctx.tool.id,
    timer = modelTimer(SOUND_MODEL, { backend: "wasm", ...modelLabels("mediapipe-models/yamnet", "fp32", "@mediapipe/tasks-audio@0.10.21") });
  let model, stage = "model_fetch";
  try {
    timer.mark("start", { tool });
    timer.mark("fetch_start");
    const { AudioClassifier, FilesetResolver } = await verifiedImport(cdn + "audio_bundle.mjs", YAMNET.bundleSha256);
    const fileset = await FilesetResolver.forAudioTasks(cdn + "wasm");
    const modelAssetBuffer = await modelBytes(YAMNET.url, YAMNET.sha256, YAMNET.bytes, ctx.signal);
    timer.mark("fetch_done", { bytes_mb: 4 });
    stage = "model_session";
    model = await AudioClassifier.createFromOptions(fileset, {
      baseOptions: { modelAssetBuffer },
      maxResults: YAMNET.maxResults,
    });
    timer.mark("session_created");
    timer.done();
  } catch (err) {
    if (ctx.signal.aborted) timer.mark("cancelled");
    else {
      timer.fail(err, stage, { tool });
      reported(err);
    }
    throw err;
  }
  let events, unlabeled = 0, first = true;
  try {
    events = await labelFrames(pcm, rate, (frame, r) => {
      const [prediction] = model.classify(frame, r);
      if (first) timer.mark("first_infer");
      first = false;
      const labels = prediction.classifications[0].categories;
      if (!labels.length) unlabeled++;
      return labels;
    }, (i) => {
      // Cancel stops listening here, so no clips are built from a partial pass.
      ctx.signal.throwIfAborted();
      ctx.status("Listening for sounds…", i / pcm.length);
    });
  } catch (err) {
    if (!ctx.signal.aborted) {
      reportError("model_infer", err, { tool, model_id: SOUND_MODEL, backend: "wasm" });
      reported(err);
    }
    throw err;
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
      line(button("Save WAV", () => {
        ctl(ctx, "studio.save_wav", { position_s: a });
        save(blob, "excerpt.wav");
      }, true)),
      report(ctx, timestamp(a) + " – " + timestamp(b) + "\n" + quote),
    );
  }
  function filter() {
    list.replaceChildren();
    const matches = findPassages(events, words, q.value, sound);
    if (!matches.length) list.append(note("No match. Try a shorter phrase."));
    for (const [index, e] of matches.entries()) {
      const b = button(timestamp(e.start).slice(0, 8) + " · " + e.text, () => {
        ctl(ctx, "studio.clip_pick", { index, count: matches.length, position_s: e.start });
        source.pause();
        const span = passageBounds(e, pcm.length / rate, sound);
        start.value = span.start;
        end.value = span.end;
        show();
      });
      list.append(b);
    }
  }
  start.onchange = end.onchange = show;
  for (const [input, id] of [[start, "studio.clip_start"], [end, "studio.clip_end"]])
    input.addEventListener("change", () => {
      const s = Number(input.value.replace(",", "."));
      ctl(ctx, id, Number.isFinite(s) && s >= 0 ? { position_s: s } : {});
    });
  start.oninput = end.oninput = () => {
    const audio = out.querySelector("audio");
    if (audio) {
      audio.pause();
      URL.revokeObjectURL(audio.src);
    }
    out.replaceChildren();
  };
  q.oninput = filter;
  editSession(q, (shape) => ctl(ctx, "studio.clip_search", { ...shape, count: list.querySelectorAll("button").length }));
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
  const turns = await timeModel(ctx, "speaker-turns", (c) => infer(c, "speaker-turns", pcm));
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
    const t = turnAt(turns, mid);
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
  for (const [index, b] of blocks.entries()) {
    b.pick = select("Speaker at " + timestamp(b.start), { 0: "A", 1: "B" });
    b.pick.value = String(speakerLabel(b.id));
    b.pick.addEventListener("change", () => ctl(ctx, "studio.speaker_pick", { index, count: blocks.length }));
    b.area = editor(b.text, "Words at " + timestamp(b.start));
    editSession(b.area, (shape) => ctl(ctx, "studio.turn_edit", { ...shape, index }));
    list.append(
      line(
        button(timestamp(b.start), () => {
          ctl(ctx, "studio.turn_play", { index, position_s: b.start });
          player.currentTime = b.start;
          player.play().catch((err) => reportError("playback", err, { tool: ctx.tool.id }));
        }),
        b.pick,
      ),
      b.area,
    );
  }
  list.oninput = filter.onchange = names[0].oninput = names[1].oninput = refresh;
  filter.addEventListener("change", () => ctl(ctx, "studio.speaker_filter", { index: filter.selectedIndex }));
  names.forEach((name, index) => editSession(name, (shape) => ctl(ctx, "studio.speaker_name", { ...shape, index })));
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
const AUDIO_WORKFLOWS = new Set(["speaker-turns", "bleep", "clip-proof", "edit-audio", "find-sound"]);
export async function audioWorkflow(ctx, file) {
  // Refuse an id this file has no flow for before decoding the recording.
  if (!AUDIO_WORKFLOWS.has(ctx.tool.id)) throw unknownWorkflow(ctx.tool.id);
  const pcm = await mono(file, rate),
    id = ctx.tool.id;
  if (!pcm.length || pcm.length > rate * (id === "speaker-turns" ? 120 : 600))
    throw coded("Choose up to 2 minutes for speakers or 10 minutes for audio edits.", pcm.length ? "too_large" : "empty_input");
  if (id === "find-sound") return clips(ctx, pcm, await sounds(ctx, pcm), true);
  const words = await infer(ctx, "speech", pcm.slice());
  ctx.measure?.("speech_word_times", words.length, badRanges(words, pcm.length / rate));
  if (!words.length) throw coded("No clear speech found.", "empty_input");
  if (id === "speaker-turns") return speakers(ctx, pcm, words);
  if (id === "clip-proof") {
    const passages = phrases(words);
    ctx.measure?.("clip_passage_times", passages.length, badRanges(passages, pcm.length / rate));
    return clips(ctx, pcm, passages, false, words);
  }
  modify(ctx, pcm, words);
}
