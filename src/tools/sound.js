import { mixMono } from "./mono.js";
import { transport, waveform, playFailed } from "./transport.js";
import { createEngine } from "./engine.js";
import { encodeWav } from "./encode-wav.js";
import { splitSentences } from "./voice-sentences.js";
import { KOKORO_VOICES } from "./kokoro-voices.js";
import { appendShare, el, line, button, select, editor, playFile, save } from "./controls.js";
import { phrases, subtitles, timestamp } from "./formats.js";
import { infer } from "./inference.js";
import { recordCaptions } from "./video.js";
import { watchPlayback } from "./playback.js";
import { shortenPauses } from "./pauses.js";
import { control, firstValue, outcome, reportError, modelTimer } from "../ui/metrics.js";
import { editShape } from "../telemetry/vocab.js";
import { actionKey } from "../ui/components/controls.js";

function arrows(group, back = "ArrowUp", forward = "ArrowDown") {
  group.onkeydown = (e) => {
    if (e.target.tagName !== "BUTTON" || e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key !== back && e.key !== forward) return;
    e.preventDefault();
    const row = e.target.parentNode === group ? e.target : e.target.parentNode;
    const sibling = e.key === forward ? row.nextElementSibling : row.previousElementSibling;
    if (!sibling) return;
    const target = row === e.target ? sibling : sibling.firstChild;
    target.focus();
    target.click();
  };
}
function seekTo(media, time) {
  // Some mobile players discard seeks made before metadata loads.
  media.onloadedmetadata = media.readyState ? null : () => {
    media.onloadedmetadata = null;
    media.currentTime = time;
  };
  media.currentTime = time;
}
function play(media) {
  media.play().catch((e) => {
    if (e.name === "AbortError") return;
    media.controls = true;
    // Same classification as the shared player: a blocked play is autoplay_blocked.
    playFailed(e);
  });
}
// An error this file already reported. studio.js skips it instead of reporting it again.
const REPORTED = Symbol.for("td.reported");
function reported(error) {
  try { if (error && typeof error === "object") error[REPORTED] = true; } catch {}
  return error;
}
const CLEAN = "clean-audio";
// Telemetry for Caption and Clip presses: fixed control labels, counts, lengths
// and positions only, never the words. Never throws.
function ctl(ctx, id, data) {
  try {
    control(id, { tool: ctx.tool.id, ...data });
  } catch {}
}
// One event per editing session: change fires once after a person edits a
// field and leaves it. Programmatic value changes fire nothing.
function editSession(input, onEdit) {
  let before = input.value;
  input.addEventListener("focus", () => (before = input.value));
  input.addEventListener("change", () => {
    try {
      onEdit(editShape(before, input.value));
    } catch {}
    before = input.value;
  });
}
const since = (start) => Math.round(performance.now() - start);
function clearMedia(output) {
  for (const media of output.querySelectorAll("audio,video")) {
    media.onended = null;
    media.pause();
    URL.revokeObjectURL(media.src);
    media.removeAttribute("src");
    media.load();
  }
  output.replaceChildren();
}
function quantize(sample) {
  return Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
}
export function wav(samples, rate) {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = quantize(samples[i]);
  return encodeWav([out], rate);
}

// Both versions travel through the same decoder and clock. Split the preview
// into two mono signals so a comparison changes only the mix, even mid-word.
function comparison(ctx, player, clean, original) {
  let audio;
  try {
    audio = new AudioContext();
    const splitter = audio.createChannelSplitter(2);
    const levels = [1, 0].map((value, channel) => {
      const node = audio.createGain();
      node.gain.value = value;
      splitter.connect(node, channel);
      node.connect(audio.destination);
      return node.gain;
    });
    const pair = new Int16Array(clean.length * 2);
    for (let i = 0; i < clean.length; i++) {
      pair[2 * i] = quantize(clean[i]);
      pair[2 * i + 1] = quantize(original[i]);
    }
    const src = ctx.url(encodeWav([pair], 48000, 2));
    audio.createMediaElementSource(player).connect(splitter);
    // Release the audio device while idle, including when leaving the tool.
    const idle = () => {
      if (player.paused && audio.state !== "closed") audio.suspend().catch(() => {});
    };
    const resume = () => audio.resume().catch(() => {});
    idle();
    player.addEventListener("pause", idle);
    player.addEventListener("play", resume);
    ctx.cleanup(() => {
      player.removeEventListener("pause", idle);
      player.removeEventListener("play", resume);
      audio.close();
    });
    return {
      src, resume,
      select(channel) {
        // Complementary gains avoid a volume bump on correlated speech.
        const now = audio.currentTime;
        levels.forEach((gain, i) => {
          const target = Number(channel === i);
          if (player.paused) gain.setValueAtTime(target, now);
          else gain.setTargetAtTime(target, now, 0.003);
        });
      },
    };
  } catch (error) {
    // Some chat hosts allow native playback only.
    reportError("playback", error, { tool: CLEAN, fallback: true });
    audio?.close();
  }
}
export async function mono(file, rate) {
  const decoder = new OfflineAudioContext(1, 1, rate);
  let buffer, data;
  try {
    data = await file.arrayBuffer();
    buffer = await decoder.decodeAudioData(data);
  } catch (error) {
    // Report the browser's own error before replacing it with the readable one.
    reportError(data ? "input_decode" : "input_read", error);
    throw reported(new DOMException("No readable audio track. Try WAV, MP3 or a video with AAC audio.", "EncodingError"));
  }
  try {
    return mixMono(buffer);
  } catch (error) {
    reportError("input_decode", error);
    throw reported(error);
  }
}
let noiseModel, firstDenoise = false;
// The module fetch is the download; Rnnoise.load() compiles and starts the bundled Wasm.
async function loadNoiseModel() {
  const url = "https://cdn.jsdelivr.net/npm/@shiguredo/rnnoise-wasm@2025.1.5/dist/rnnoise.js";
  const timer = modelTimer("denoise", { backend: "wasm" });
  let stage = "model_fetch";
  try {
    timer.mark("start", { tool: CLEAN });
    timer.mark("fetch_start");
    const { Rnnoise } = await import(url);
    timer.mark("fetch_done");
    stage = "model_session";
    const model = await Rnnoise.load();
    timer.mark("session_created");
    timer.done();
    firstDenoise = true;
    return model;
  } catch (error) {
    timer.fail(error, stage, { tool: CLEAN });
    throw error;
  }
}
// Let the page draw and take input, then carry on at once. A chained setTimeout(0) waits at least
// 4 ms after a few rounds (far longer in a hidden tab), which made long files take half as long
// again. scheduler.yield() runs ahead of the page's frames in Chrome, so it would stall the page.
function nextTask() {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); resolve(); };
    port2.postMessage(null);
  });
}
async function denoise(ctx, pcm, model) {
  const state = model.createDenoiseState(),
    size = model.frameSize;
  const frame = new Float32Array(size),
    out = new Float32Array(pcm.length);
  // Work in slices of a few milliseconds and let the page run between them: the panel shares its
  // thread with the page around it (a scroll, a story), which must not stall while it works.
  let slice = performance.now();
  // Time the first frame after a fresh load on its own, apart from decoding the file.
  let first = firstDenoise ? modelTimer("denoise", { backend: "wasm" }) : null;
  firstDenoise = false;
  try {
    // Pinned Shiguredo 2025.1.5 delays speech by 960 samples at 48 kHz.
    // Process two padded frames so the final syllable survives at EOF.
    const delay = 2 * size;
    for (let i = 0; i < pcm.length + delay; i += size) {
      // Reads past the end of a typed array are slow, so pad the last frame instead.
      const read = Math.min(size, pcm.length - i);
      for (let j = 0; j < read; j++) frame[j] = (pcm[i + j] || 0) * 32768;
      if (read < size) frame.fill(0, Math.max(0, read));
      state.processFrame(frame);
      if (first) {
        first.mark("first_infer", { tool: CLEAN });
        first = null;
      }
      if (i >= delay) for (let j = 0; j < size && i + j - delay < out.length; j++) out[i + j - delay] = frame[j] / 32768;
      const progress = i % (size * 300) === 0;
      if (progress) ctx.status("Quieting background noise…", Math.min(1, i / pcm.length));
      if (progress || performance.now() - slice > 8) {
        await nextTask();
        ctx.signal.throwIfAborted();
        slice = performance.now();
      }
    }
  } catch (error) {
    if (!ctx.signal.aborted) reportError("model_infer", reported(error), { tool: CLEAN, model_id: "denoise", backend: "wasm" });
    throw error;
  } finally {
    state.destroy();
  }
  const silent = !out.some(v => Math.abs(v) > 1e-4);
  ctx.measure?.("clean_audio_output", 1, silent ? 1 : 0);
  const report = outcome("audio_control", "clean-audio");
  function version(samples, name) {
    let file, encodeMs;
    return {
      name, plot: waveform(samples), label: "Save " + name + " WAV",
      get file() {
        if (file) return file;
        const start = performance.now();
        try {
          file = new File([wav(samples, 48000)], name + ".wav", { type: "audio/wav" });
        } catch (error) {
          reportError("output", error, { tool: CLEAN });
          throw reported(error);
        }
        encodeMs = since(start);
        return file;
      },
      // The WAV encode time, once, on the first save or transcribe after it.
      timing() {
        const ms = encodeMs;
        encodeMs = undefined;
        return ms === undefined ? undefined : { encode_ms: ms };
      },
    };
  }
  const clean = version(out, "clean"), original = version(pcm, "original");
  const player = el("audio"), display = line(clean.plot);
  player.playsInline = true;
  const mix = comparison(ctx, player, out, pcm);
  if (mix) original.src = mix.src;
  player.src = clean.src = mix?.src ?? ctx.url(clean.file);
  let shortened, selected = clean;
  // While a new source loads, the element can report 0 s and paused.
  // Keep the listener's moment until the new source has its metadata.
  let pending = null;
  player.addEventListener("loadedmetadata", () => (pending = null));
  player.addEventListener("play", () => pending && (pending.playing = true));
  player.addEventListener("pause", () => pending && player.paused && (pending.playing = false));
  const download = actionKey(clean.label, { primary: true });
  download.title = "clean.wav";
  download.addEventListener("click", () => {
    const file = selected.file;
    report("save_" + selected.name, selected.timing());
    save(file, file.name);
  });
  const keys = el("div", "transport td-keys");
  keys.append(download);
  const before = button("Original", () => choose(original)),
    after = button("Cleaned", () => choose(clean)),
    shorter = button("Shortened", () => choose(shortened));
  before.ariaPressed = "false";
  after.ariaPressed = "true";
  const compare = line(before, after);
  compare.setAttribute("role", "group");
  compare.setAttribute("aria-label", "Compare recordings");
  arrows(compare, "ArrowLeft", "ArrowRight");
  function choose(next) {
    if (selected === next) return;
    report("compare_" + next.name);
    // Only the shortened edit has a different timeline. Native-only players
    // also need to change files, so preserve their last known position.
    if (next.src !== selected.src) {
      const from = pending ?? { time: player.currentTime, playing: !player.paused };
      const time = selected === shortened || next === shortened ? 0 : from.time;
      player.src = next.src ??= ctx.url(next.file);
      pending = { time, playing: from.playing };
      if (time) seekTo(player, time);
      if (from.playing) play(player);
    }
    mix?.select(next === original ? 1 : 0);
    selected = next;
    display.replaceChildren(next.plot);
    download.firstChild.textContent = next.label;
    download.title = next.name + ".wav";
    before.ariaPressed = String(next === original);
    after.ariaPressed = String(next === clean);
    shorter.ariaPressed = String(next === shortened);
  }
  const hint = silent ? "The cleaned track sounds silent. Check Original before saving." : "";
  const result = el("span", "note", hint);
  result.setAttribute("aria-live", "polite");
  const edit = button("Shorten pauses", () => {
    if (shorter.parentNode) {
      report("undo_shorten");
      choose(clean);
      shorter.remove();
      edit.textContent = "Shorten pauses";
      result.textContent = hint;
      return;
    }
    if (!shortened) {
      const start = performance.now();
      let edited;
      try {
        edited = shortenPauses(out, 48000);
      } catch (error) {
        reportError("output", error, { tool: CLEAN });
        throw reported(error);
      }
      const { audio, cuts, removedSeconds } = edited;
      report("shorten", { count: cuts, ms: since(start) });
      if (!cuts) {
        result.textContent = "No long pauses found.";
        edit.disabled = true;
        return;
      }
      shortened = version(audio, "shortened");
      shortened.summary = removedSeconds.toFixed(1) + " s saved";
    } else report("shorten");
    compare.append(shorter);
    choose(shortened);
    edit.textContent = "Undo";
    result.textContent = shortened.summary;
  });
  const plot = el("div", "plot");
  plot.append(display);
  const deck = transport(player, plot, {
    onControl(action) {
      // Safari needs resume inside the tap, before the asynchronous play event.
      if (action === "play") mix?.resume();
      report(action);
    },
  });
  deck.append(result);
  const more = el("details", "more");
  more.ontoggle = () => { if (more.open) report("more_opened"); };
  more.append(
    el("summary", "", "More options"),
    line(edit, button("Transcribe", () => {
      const file = selected.file;
      report("transcribe_" + selected.name, selected.timing());
      ctx.openLocal("transcribe", file);
    })),
  );
  // Time to first value: the cleaned preview is ready to play.
  firstValue(ctx.tool.id, "first_preview", { model_id: "denoise", backend: "wasm" });
  ctx.show(compare, deck, keys, more);
}
export async function soundTool(ctx, file) {
  const clean = ctx.tool.id === "clean-audio";
  const [pcm, model] = await Promise.all([
    mono(file, clean ? 48000 : 16000),
    clean && (noiseModel ??= loadNoiseModel().catch(error => {
      noiseModel = null;
      throw error;
    })),
  ]);
  ctx.signal.throwIfAborted();
  if (clean) return denoise(ctx, pcm, model);
  const words = await infer(ctx, "speech", pcm.slice());
  if (!words.length) throw new Error("No English speech found. Try a clearer recording.");
  if (ctx.tool.id === "caption") captions(ctx, file, phrases(words), pcm.length / 16000);
  else clip(ctx, pcm, words);
}

// Keep every row available for keyboard navigation and find, but let the
// browser defer layout outside the scrollport and remember measured heights.
function deferRow(row, height) {
  row.style.contentVisibility = "auto";
  row.style.containIntrinsicBlockSize = "auto " + height + "px";
}

const normalize = (text) => text.toLowerCase().replace(/[^a-z0-9' ]/g, "");

function indexTranscript(words) {
  const offsets = [0];
  const text = words
    .map((word) => {
      const part = normalize(word.text);
      offsets.push(offsets.at(-1) + part.length + 1);
      return part;
    })
    .join(" ");

  return (query) => {
    const count = query.split(/\s+/).length;
    const hits = [];
    // Keep the first occurrence at or after each window's start. A match
    // must fit inside the same timed word window as the original search.
    let match = -1;
    for (let i = 0; i < words.length; i++) {
      if (match < offsets[i]) match = text.indexOf(query, offsets[i]);
      if (match === -1) break;
      const end = Math.min(i + count, words.length);
      if (match + query.length > offsets[end] - 1) continue;
      hits.push({
        start: words[i].start,
        end: words[end - 1].end,
        text: words
          .slice(Math.max(0, i - 3), end + 3)
          .map((word) => word.text)
          .join(" "),
      });
    }
    return hits;
  };
}

function clip(ctx, pcm, words) {
  ctx.measure?.("clip_words", words.length, badTimes(words, pcm.length / 16000));
  const player = playFile(ctx, wav(pcm, 16000));
  const search = el("input");
  search.type = "search";
  search.placeholder = "Find a word or phrase…";
  search.setAttribute("aria-label", "Search transcript");
  const list = el("div", "quotes"),
    duration = pcm.length / 16000;
  const start = el("input"),
    end = el("input"),
    plot = el("div", "plot"),
    band = el("div", "band");
  plot.append(waveform(pcm), band);
  for (const [field, label] of [
    [start, "Start in seconds"],
    [end, "End in seconds"],
  ]) {
    // Keep the keyboard's decimal separator intact until we parse it.
    field.type = "text";
    field.inputMode = "decimal";
    field.style.font = "17px var(--mono)";
    field.style.textAlign = "center";
    field.style.paddingInline = "7px";
    field.setAttribute("aria-label", label);
    // One event per typed change or run of arrow steps, with the new position.
    const id = field === start ? "studio.clip_start" : "studio.clip_end";
    let nudged = 0;
    const report = (data) => {
      const s = seconds(field);
      ctl(ctx, id, { ...(Number.isFinite(s) && s >= 0 ? { position_s: s } : {}), ...data });
    };
    field.addEventListener("change", () => {
      nudged = 0;
      report();
    });
    field.addEventListener("blur", () => {
      if (nudged) report({ count: nudged });
      nudged = 0;
    });
    field.onkeydown = (event) => {
      if (event.isComposing || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
      const value = seconds(field);
      if (!Number.isFinite(value)) return;
      event.preventDefault();
      nudged++;
      const next = Math.round(value * 100) + (event.key === "ArrowUp" ? 1 : -1);
      field.value = (Math.max(0, Math.min(next, Math.floor(duration * 100))) / 100).toFixed(2);
      field.oninput();
    };
    field.oninput = () => {
      if (selected) selected.ariaPressed = "false";
      player.pause();
      sync();
    };
  }
  function seconds(field) {
    const value = field.value.trim().replace(",", ".");
    return /^(?:\d*\.)?\d+$/.test(value) ? Number(value) : NaN;
  }
  let frame, from, to;
  function checkEnd() {
    if (!player.paused && player.currentTime >= to) player.pause();
  }
  function tick() {
    checkEnd();
    if (!player.paused) frame = requestAnimationFrame(tick);
  }
  const preview = button("Play clip", () => {
    ctl(ctx, "video.clip_play", { position_s: from });
    seekTo(player, from);
    play(player);
    player.ontimeupdate = checkEnd;
    cancelAnimationFrame(frame);
    tick();
  });
  const download = button(
    "Save clip WAV",
    () => {
      ctl(ctx, "studio.save_wav", { position_s: from });
      return save(wav(pcm.subarray(Math.floor(from * 16000), Math.ceil(to * 16000)), 16000), "clip.wav");
    },
    true,
  );
  function sync() {
    from = seconds(start);
    to = seconds(end);
    preview.disabled = download.disabled = !(from >= 0 && to > from && to <= duration + 0.001);
    start.ariaInvalid = String(preview.disabled && !(from >= 0 && from < duration));
    end.ariaInvalid = String(!(to > 0 && to <= duration + 0.001) || to <= from);
    band.hidden = preview.disabled;
    if (band.hidden) return;
    band.style.left = (from / duration) * 100 + "%";
    band.style.width = ((to - from) / duration) * 100 + "%";
  }
  function choose(a, b) {
    player.pause();
    start.value = Math.max(0, a - 0.12).toFixed(2);
    end.value = (Math.floor(Math.min(b + 0.16, duration) * 100) / 100).toFixed(2);
    sync();
    seekTo(player, from);
  }
  player.onpause = () => {
    if (!player.paused) return;
    cancelAnimationFrame(frame);
    player.ontimeupdate = null;
  };
  arrows(list);
  const groups = phrases(words);
  const buttons = [];
  const empty = el("p", "note", "No match. Try a shorter phrase.");
  let find, selected, lastQuery;
  let hits = [];
  function mark(row, active) {
    row.ariaPressed = String(active);
    row.tabIndex = active ? 0 : -1;
  }
  function selectHit(i) {
    choose(hits[i].start, hits[i].end);
    if (selected === buttons[i] && selected.ariaPressed === "true") return;
    if (selected) mark(selected, false);
    selected = buttons[i];
    mark(selected, true);
  }
  function render() {
    const q = normalize(search.value).trim();
    list.scrollTop = 0;
    const previous = hits;
    if (q !== lastQuery) {
      if (q) find ??= indexTranscript(words);
      hits = q ? find(q) : groups;
      lastQuery = q;
    }
    while (buttons.length > hits.length) buttons.pop().remove();
    if (!hits.length) {
      selected = null;
      if (!empty.parentNode) list.append(empty);
      player.pause();
      start.value = end.value = "";
      sync();
      return;
    }
    if (hits === previous) return selectHit(0);
    empty.remove();
    const added = document.createDocumentFragment();
    for (let i = 0; i < hits.length; i++) {
      let row = buttons[i];
      if (!row) {
        row = button("", () => {
          ctl(ctx, "studio.clip_pick", { index: i, count: hits.length, position_s: hits[i]?.start });
          selectHit(i);
        });
        mark(row, false);
        row.append(el("small"), el("span"));
        if (i >= 20) deferRow(row, 54);
        buttons.push(row);
        added.append(row);
      }
      if (previous[i]?.start !== hits[i].start)
        row.firstChild.textContent = timestamp(hits[i].start).slice(0, 8);
      if (previous[i]?.text !== hits[i].text) row.lastChild.textContent = hits[i].text;
    }
    list.append(added);
    selectHit(0);
  }
  search.oninput = render;
  editSession(search, (shape) => ctl(ctx, "studio.clip_search", { ...shape, count: hits.length }));
  render();
  const trim = el("div", "trim");
  for (const [label, field] of [
    ["Start", start],
    ["End", end],
  ]) {
    const set = button("Set " + label.toLowerCase(), () => {
      ctl(ctx, field === start ? "video.clip_set_start" : "video.clip_set_end", { position_s: player.currentTime });
      player.pause();
      field.value = Math.min(player.currentTime, Math.floor(duration * 100) / 100).toFixed(2);
      sync();
    });
    set.title = "Use the playhead position";
    const control = el("div", "point");
    control.append(el("small", "", label + " · seconds"), field, set);
    trim.append(control);
  }
  ctx.show(search, list, transport(player, plot), trim, line(preview, download));
}
// Count rows with no text or a time range outside the recording.
function badTimes(rows, duration = Infinity) {
  return rows.filter((r) => !r.text?.trim() || !(r.end > r.start) || r.start < 0 || r.end > duration + 0.5).length;
}
function captions(ctx, file, rows, duration) {
  ctx.measure?.("caption_rows", rows.length, badTimes(rows, duration));
  const video = file.type.startsWith("video/") || /\.(mp4|mov|webm)$/i.test(file.name);
  const player = playFile(ctx, file, video);
  watchPlayback(player, ctx.tool.id);
  const list = el("div", "quotes"),
    track = player.addTextTrack("captions", "English", "en");
  arrows(list);
  track.mode = "showing";
  const result = el("div"),
    label = "Send to chat";
  const saveText = button("Save TXT", () => {
    ctl(ctx, "video.caption_save_txt", { count: rows.length });
    const text = rows.map((row) => row.text.trim()).filter(Boolean).join("\n");
    if (text) return save(new Blob([text], { type: "text/plain" }), "captions.txt");
  });
  const timed = ["srt", "vtt"].map((ext) =>
    button("Save " + ext.toUpperCase(), () => {
      ctl(ctx, "studio.save_" + ext, { count: rows.length });
      return save(new Blob([subtitles(rows, ext === "vtt")], { type: "text/plain" }), "captions." + ext);
    }),
  );
  const updateExports = () => {
    const empty = !rows.some((row) => row.text.trim());
    for (const control of [...timed, saveText]) control.disabled = empty;
  };
  updateExports();
  let send;
  for (const [i, row] of rows.entries()) {
    const time = timestamp(row.start);
    const cue = new VTTCue(row.start, row.end, row.text);
    track.addCue(cue);
    const input = el("textarea", "cue");
    input.rows = 2;
    input.spellcheck = false;
    input.value = row.text;
    input.setAttribute("aria-label", "Caption at " + time);
    editSession(input, (shape) => ctl(ctx, "studio.cue_edit", { ...shape, index: i, count: rows.length }));
    input.oninput = () => {
      const text = input.value.replace(/\s+/g, " ");
      if (row.text !== text) cue.text = row.text = text;
      updateExports();
      if (send && send.textContent !== label) send.textContent = label;
      if (result.firstElementChild?.tagName === "VIDEO") clearMedia(result);
    };
    const seek = button(time.slice(0, 8), () => {
      ctl(ctx, "video.cue_seek", { index: i, position_s: row.start });
      seekTo(player, row.start);
      play(player);
    });
    const entry = line(seek, input);
    if (i >= 20) deferRow(entry, 66);
    list.append(entry);
    cue.onenter = () => {
      seek.ariaCurrent = "time";
      entry.classList.add("current");
    };
    cue.onexit = () => {
      seek.ariaCurrent = null;
      entry.classList.remove("current");
    };
  }
  const bar = line(...timed, saveText);
  if (!ctx.isStandalone()) {
    send = button(label, async () => {
      const text = subtitles(rows);
      ctl(ctx, "host.send_context");
      if (!text) return (send.textContent = "No captions");
      send.disabled = true;
      let ok;
      try {
        ok = await ctx.onSendToHost({ summary: text, structured: { text } });
      } catch {
        ok = false;
      }
      send.disabled = false;
      if (text === subtitles(rows)) send.textContent = ok ? "Sent" : "Retry send";
    });
    appendShare(ctx, bar, send);
  }
  if (video && window.MediaRecorder && HTMLCanvasElement.prototype.captureStream) {
    bar.prepend(
      button(
        "Create video",
        () => {
          ctl(ctx, "video.render", { count: rows.length });
          return ctx.run(async (job) => {
            player.pause();
            clearMedia(result);
            const blob = await recordCaptions(job, player.src, rows);
            job.signal.throwIfAborted();
            const ext = blob.type.includes("mp4") ? "mp4" : "webm";
            const rendered = playFile(job, blob, true);
            watchPlayback(rendered, ctx.tool.id);
            rendered.onplay = () => player.pause();
            result.append(
              rendered,
              button("Save " + ext.toUpperCase(), () => {
                ctl(ctx, "video.save_video");
                return save(blob, "captioned." + ext);
              }, true),
            );
          });
        },
        true,
      ),
    );
  } else if (video)
    result.append(el("p", "note", "Video rendering is unavailable here. Use Chrome or save the subtitles."));
  player.onplay = () => result.querySelector("video")?.pause();
  firstValue(ctx.tool.id, "captions_ready", typeof ctx.warm === "boolean" ? { warm: ctx.warm } : {});
  ctx.show(
    player,
    el("div", "note", "Tap a time to listen. Edit each caption before export."),
    list,
    bar,
    result,
  );
}
export function narrate(ctx, text) {
  const area = editor(text, "Book text"),
    voice = select("Narrator", Object.fromEntries(KOKORO_VOICES.map(v => [v.id, v.name])));
  const output = el("div", "chapters"),
    count = el("div", "note");
  const engine = createEngine("voice", { tool: "audiobook" });
  engine.setSmallModel(true);
  ctx.cleanup(() => engine.clear());
  let chapters, audible = false;
  // Time to first value: narration is audible (a chapter's clock moved past
  // its start while playing). The input's clock started at paste, prefill or
  // file; the chapter list before it is setup. Never throws.
  function heard(event) {
    const media = event.target;
    if (audible || media.paused || !(media.currentTime > 0)) return;
    audible = true;
    try { firstValue(ctx.tool.id, "first_audio"); } catch {}
  }
  const generate = button(
    "Make audiobook",
    () =>
      ctx.run(async (job) => {
        clearMedia(output);
        job.signal.addEventListener("abort", () => {
          engine.cancel();
          clearMedia(output);
        }, { once: true });
        const book = [],
          players = [];
        let rate, empty = 0;
        for (let i = 0; i < chapters.length; i++) {
          const audio = [];
          for (const [j, sentence] of chapters[i].entries()) {
            job.status(
              "Chapter " + (i + 1) + " of " + chapters.length + " · " + (j + 1) + " / " + chapters[i].length,
              (i + j / chapters[i].length) / chapters.length,
            );
            const part = await engine.run({ text: sentence, voice: voice.value }, (e) => {
              if (e.mb && !job.signal.aborted) job.status("Loading narrator · " + Math.round(e.mb) + " MB");
            });
            job.signal.throwIfAborted();
            rate = part.sampling_rate;
            audio.push(part.audio, new Uint8Array(Math.round(rate * 0.18) * 2));
          }
          if (!audio.some((a, k) => k % 2 === 0 && a?.length)) empty++;
          const blob = encodeWav(audio, rate);
          book.push(...audio);
          const media = playFile(job, blob);
          players.push(media);
          media.onended = () => {
            const next = players[i + 1];
            if (next) {
              next.currentTime = 0;
              play(next);
            }
          };
          const deck = transport(media, undefined, { speed: true });
          deck.role = "group";
          deck.ariaLabel = "Chapter " + (i + 1);
          media.onplay = () => {
            deck.ariaCurrent = "true";
            players.forEach((other) => {
              if (media !== other) other.pause();
            });
          };
          media.onpause = () => (deck.ariaCurrent = null);
          media.addEventListener("timeupdate", heard);
          output.append(
            line(
              el("b", "", deck.ariaLabel),
              button("Save WAV", () => save(blob, "chapter-" + (i + 1) + ".wav")),
            ),
            deck,
          );
        }
        if (players.length > 1)
          output.prepend(
            button("Save full audiobook", () => save(encodeWav(book, rate), "audiobook.wav"), true),
          );
        job.measure?.("audiobook_chapters", chapters.length, empty);
        engine.deactivate();
      }),
    true,
  );
  const update = () => {
    chapters = [];
    let length = 0;
    for (const s of splitSentences(area.value)) {
      if (!chapters.length || length + s.length > 2400 || /^chapter\s/i.test(s)) {
        chapters.push([]);
        length = 0;
      }
      chapters.at(-1).push(s);
      length += s.length;
    }
    generate.disabled = !chapters.length || area.value.length > 30000;
    count.textContent =
      area.value.length > 30000
        ? "Select up to 30,000 characters per book part."
        : chapters.length +
          (chapters.length === 1 ? " chapter" : " chapters") +
          " · about " +
          Math.ceil(area.value.split(/\s+/).length / 150) +
          " min";
    clearMedia(output);
  };
  area.oninput = voice.onchange = update;
  // Telemetry: which narrator and how much the text changed, never the text.
  // One event per pick and one per editing session (focus to change).
  voice.addEventListener("change", () => {
    try { control("studio.narrator", { tool: ctx.tool.id, voice_id: voice.value }); } catch {}
  });
  let before = area.value;
  area.addEventListener("focus", () => (before = area.value));
  area.addEventListener("change", () => {
    try { control("studio.book_edit", { tool: ctx.tool.id, ...editShape(before, area.value) }); } catch {}
    before = area.value;
  });
  update();
  ctx.show(count, area, line(voice, generate), output);
}
