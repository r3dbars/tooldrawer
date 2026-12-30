// Add Captions (add-captions). The only model this drawer needs is the video
// editor's timed transcriber.
import { el, button, line, save } from "../controls.js";
import { outputName } from "../output-name.js";
import { transport } from "../transport.js";
import { transcript } from "./caption-editor.js";
import { finishCaption } from "./caption-text.js";
import { actionKey, glyph } from "../../ui/components/controls.js";
import { editedTimings, failedAt, finishedFiles, holdVideo, readSound, tooLong } from "../edit-video.js";
import { MAX_VIDEO_MINUTES } from "../limits.js";
import { analyze } from "./analyze.js";
import { videoLine } from "./timeline.js";
import * as media from "./media.js";
import { readWordTimes, phrases, cueAt, paint, styles, colors } from "./caption-paint.js";

const fail = (message, code = "unsupported_format") => Object.assign(new Error(message), { plain: true, code });
const timingFile = f => /\.json$/i.test(f.name) || f.type === "application/json";

export async function runCaptions(ctx, files) {
  const { signal } = ctx;
  const file = files.find(f => !timingFile(f)), json = files.find(timingFile);
  if (!file || files.length !== (json ? 2 : 1)) throw fail(json ? "Choose one video, optionally with its timed words JSON file." : "Choose one video at a time.");
  holdVideo(ctx, file);
  ctx.status("Opening your video…", 0);
  const unread = failedAt("input_decode", { tool: "add-captions", err_site: "video_read" }, signal);
  const carried = !json && editedTimings(file);
  let words, length;
  if (json || carried) {
    if (json?.size > 4e6) throw fail("Choose a timed words JSON file up to 4 MB. If the video has speech, you can choose it alone.", "too_large");
    // Supplied timings replace transcription, including for a silent clip.
    const opened = await media.openVideo(file, { allowSilent: true }).catch(unread);
    length = opened.length;
    opened.input.dispose();
    if (length > MAX_VIDEO_MINUTES * 60) return unread(tooLong());
    const raw = await json?.text();
    signal.throwIfAborted();
    try { words = readWordTimes(carried || JSON.parse(raw), length); }
    catch (e) {
      // An edited file whose timings don't fit can still be transcribed.
      if (json) throw e.plain ? e : fail("Could not read timed words. Choose a valid JSON file or a video with speech.");
    }
  }
  if (words) ctx.usedModel = false;
  if (!words) {
    const sound = await readSound(media, file, ctx).catch(unread);
    length = sound.length;
    ({ words } = await analyze(sound.pcm, data => {
      if (signal.aborted) return;
      if (data.type === "words") ctx.status("Timing the words…", 0.1 + (data.fraction - 0.08) * 1.48);
      else ctx.status(data.label, 0.04 + data.fraction * 0.75, data.transfer);
    }, signal, { wordsOnly: true }));
    ctx.usedModel = true;
    words = finishCaption(words, sound.pcm);
  }
  signal.throwIfAborted();
  if (!words.length) throw fail("No speech found. Try a video with a clear voice.", "empty_input");
  ctx.measure?.("add_captions_results", words.length);
  ctx.show(editor(ctx, file, words, length));
}

function editor(ctx, file, words, length) {
  const root = el("div", "cc"), stage = el("div", "cc-stage"), video = el("video"), layer = el("canvas");
  const g = layer.getContext("2d"), motion = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const options = el("div", "cc-options"), grid = el("div", "cc-grid"), palette = el("div", "cc-palette");
  const message = el("div", "note cc-note"), sheet = el("div", "cc-sheet");
  const keep = actionKey("Save video", { primary: true }), keys = el("div", "transport td-keys");
  const files = finishedFiles(media.clearSaved);
  const grip = el("div", "cc-grip");
  let cues = phrases(words), style = 0, editor, made, disposed = false;
  // Where the words are, and where the person put them, from the top of the picture.
  let at = 0.5, place, drag, moved;
  const life = new AbortController();
  const tints = styles.map(s => s[2]);
  const version = () => JSON.stringify([style, tints[style], place, cues.map(({ word }) => [word.start, word.end, word.text])]);
  let saved = version();
  function painter(paintOptions) {
    const timed = cues, kind = styles[style][0], color = colors[tints[style]][1], y = place;
    return (context, time) => paint(context, cueAt(timed, time, kind), time, kind, color, motion, y, paintOptions);
  }
  let draw = painter(), fill;
  function preview() {
    if (disposed) return;
    g.clearRect(0, 0, layer.width, layer.height);
    const spot = draw(g, video.currentTime);
    // Between captions there is nothing to hold, so a finger there scrolls the page.
    grip.style.pointerEvents = spot ? "" : "none";
    if (spot) {
      at = spot.at;
      grip.style.height = 100 * spot.tall + "%";
      grip.style.width = 100 * spot.wide + "%";
      grip.setAttribute("aria-valuenow", Math.round(100 - 100 * at));
      stage.style.setProperty("--at", at);
    }
    fill?.(video.currentTime / video.duration);
    editor?.track(cueAt(cues, video.currentTime)?.word);
  }
  function changed() {
    draw = painter();
    message.textContent = "";
    preview();
  }
  video.playsInline = true;
  video.preload = "auto";
  video.setAttribute("aria-label", "Caption preview");
  const player = transport(video, undefined, { onTime: preview });
  const play = player.querySelector(".round");
  play.setAttribute("data-focus-result", "");
  player.querySelector(".plot")?.remove();
  fill = videoLine(player.querySelector(".scrub"));
  layer.setAttribute("aria-hidden", "true");
  const frame = el("div", "cc-frame");
  frame.append(video, layer, grip);
  stage.append(frame);
  // The words themselves are the handle. The rest of the picture still scrolls the page.
  grip.tabIndex = 0;
  for (const [name, value] of Object.entries({
    role: "slider", "aria-label": "Caption position", "aria-orientation": "vertical", "aria-valuemin": 10, "aria-valuemax": 90,
  })) grip.setAttribute(name, value);
  function move(y) {
    place = Math.max(0.1, Math.min(0.9, y));
    changed();
  }
  grip.onkeydown = e => {
    const by = { ArrowUp: -0.02, ArrowDown: 0.02, PageUp: -0.1, PageDown: 0.1, Home: 1, End: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    move(at + by);
  };
  stage.onpointerdown = e => {
    moved = false;
    if (e.target !== grip || e.button) return;
    drag = { id: e.pointerId, y: e.clientY, at };
    grip.setPointerCapture(e.pointerId);
  };
  grip.onpointermove = e => {
    if (e.pointerId !== drag?.id) return;
    const by = e.clientY - drag.y;
    if (!moved && Math.abs(by) < 5) return;
    moved = true;
    move(drag.at + by / frame.clientHeight);
  };
  grip.onlostpointercapture = () => { drag = null; };
  stage.onclick = () => {
    if (!moved) play.click();
    moved = false;
  };
  // Side by side when the picture is upright, or the phone is sideways. A chat
  // card is as tall as what it shows, so its height says nothing about the phone.
  let ratio;
  const low = matchMedia("(max-height:560px)");
  const arrange = () => root.classList.toggle("cc-tall", ratio < 0.92 || Boolean(ctx.isStandalone?.()) && low.matches);
  low.onchange = arrange;
  video.onloadedmetadata = () => {
    if (disposed) return;
    ratio = video.videoWidth / video.videoHeight;
    root.style.setProperty("--ratio", ratio);
    arrange();
    const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
    layer.width = Math.round(video.videoWidth * scale);
    layer.height = Math.round(video.videoHeight * scale);
    // The media clock can round an exact onset down to just before the word.
    // Seek inside it without stepping past even a very short first caption.
    const { start, end } = words[0], until = Math.min(end, words[1]?.start ?? Infinity);
    video.currentTime = start + Math.min(0.001, (until - start) / 2);
    preview();
  };
  video.onerror = () => {
    if (!disposed) message.textContent = "This browser can’t play this video. Try an MP4 copy.";
  };
  video.src = ctx.url(file);

  // Paint the swatches with the same type, stroke and colors as the export.
  const example = [{ text: "This", start: 0 }, { text: "podcast", start: 1 }];
  function thumbnail(i) {
    const [kind] = styles[i], canvas = grid.children[i].querySelector("canvas");
    const c = canvas.getContext("2d");
    const lines = kind === "stack" ? example.map(w => [w]) : [example];
    const word = example[kind === "sing" || kind === "serif" ? 0 : 1];
    c.clearRect(0, 0, canvas.width, canvas.height);
    c.save();
    c.translate(canvas.width / 2, canvas.height / 2);
    const zoom = kind === "solo" ? 1 : kind === "classic" ? 1.4 : 1.14;
    c.scale(zoom, zoom);
    c.translate(-canvas.width / 2, -canvas.height / 2);
    paint(c, { word, lines }, word.start + 0.3, kind, colors[tints[i]][1], false, 0.5);
    c.restore();
  }
  function select() {
    [...grid.children].forEach((b, i) => b.setAttribute("aria-pressed", i === style));
    [...palette.children].forEach((b, i) => b.setAttribute("aria-pressed", i === tints[style]));
    preview();
  }
  grid.setAttribute("role", "group");
  grid.setAttribute("aria-label", "Caption style");
  styles.forEach(([, title], i) => {
    const pick = button("", () => {
      if (style === i) return;
      style = i;
      select();
      changed();
    });
    pick.className = "cc-pick";
    const face = el("div", "cc-face"), canvas = el("canvas");
    canvas.width = 360;
    canvas.height = 440;
    canvas.setAttribute("aria-hidden", "true");
    face.append(canvas);
    pick.append(face, title);
    grid.append(pick);
    thumbnail(i);
  });
  palette.setAttribute("role", "group");
  palette.setAttribute("aria-label", "Caption color");
  colors.forEach(([name, color], i) => {
    const swatch = button("", () => {
      if (tints[style] === i) return;
      tints[style] = i;
      thumbnail(style);
      select();
      changed();
    });
    swatch.className = "cc-color";
    swatch.setAttribute("aria-label", name);
    swatch.style.setProperty("--tint", color);
    palette.append(swatch);
  });
  select();
  let fontsReady = false;
  const interReady = () => document.fonts.check?.("16px InterLocal") ?? fontsReady;
  document.fonts.ready.then(() => {
    if (disposed) return;
    fontsReady = true;
    styles.forEach((_, i) => thumbnail(i));
    preview();
  });

  const look = button("Style", () => switchMode(false));
  const text = button("Edit text", () => switchMode(true));
  look.insertAdjacentHTML("afterbegin", glyph("M3 7h4m5 0h9M3 17h9m5 0h4M7 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0m5 10a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0"));
  text.insertAdjacentHTML("afterbegin", glyph("m15 5 4 4M4 20l5-1L21 7l-4-4L5 15Z"));
  const modes = line(look, text);
  modes.classList.add("cc-modes");
  modes.setAttribute("role", "group");
  modes.setAttribute("aria-label", "Caption controls");
  function switchMode(editing) {
    if (editing && !editor) {
      editor = transcript(words, video, play, revised => {
        cues = phrases(revised);
        keep.disabled = !cues.length;
        changed();
      }, keep);
      sheet.append(editor.panel);
    }
    look.setAttribute("aria-pressed", !editing);
    text.setAttribute("aria-pressed", editing);
    options.inert = editing;
    root.classList.toggle("cc-editing", editing);
    if (!editing) root.classList.remove("cc-keyboard");
    if (!editor) return;
    editor.panel.hidden = !editing;
    if (editing) {
      editor.track(cueAt(cues, video.currentTime)?.word, true);
      // Keep the player and first correction together on a narrow screen.
      if (root.getBoundingClientRect().width < 520 && ctx.isStandalone?.()) {
        const rect = root.getBoundingClientRect();
        if (rect.top < 0 || rect.bottom > innerHeight) root.scrollIntoView({ block: "start" });
      }
    } else editor.stopLine();
  }
  switchMode(false);
  // The phone keyboard shrinks the visual viewport while CSS vh can stay
  // unchanged. Keep a readable crop of the caption and the active line above
  // the keyboard. The media and overlay share the crop, never the export.
  const viewport = window.visualViewport;
  if (viewport && ctx.isStandalone?.()) {
    let timer;
    const resize = () => {
      const narrow = root.clientWidth < 520 && viewport.scale === 1;
      const typing = narrow && innerHeight - viewport.height > 110 &&
        root.contains(document.activeElement) && document.activeElement.tagName === "TEXTAREA";
      clearTimeout(timer);
      if (typing) {
        root.classList.add("cc-keyboard");
        root.style.setProperty("--visible", viewport.height + "px");
        timer = setTimeout(() => {
          if (disposed || !root.contains(document.activeElement)) return;
          editor.revealFocus();
          window.scrollBy(0, root.getBoundingClientRect().top - viewport.offsetTop - 6);
        }, 90);
      } else if (root.classList.contains("cc-keyboard")) {
        // Let a tap on Play or Undo complete before anything moves.
        timer = setTimeout(() => root.classList.remove("cc-keyboard"), 140);
      }
    };
    viewport.addEventListener("resize", resize, { signal: life.signal });
    root.addEventListener("focusin", resize);
    root.addEventListener("focusout", resize);
    life.signal.addEventListener("abort", () => clearTimeout(timer));
  }
  const unsaved = () => saved !== version();
  ctx.guard(unsaved);
  if (ctx.isStandalone?.()) addEventListener("beforeunload", event => {
    if (!unsaved()) return;
    event.preventDefault();
    event.returnValue = true;
  }, { signal: life.signal });
  ctx.cleanup(() => {
    disposed = true;
    low.onchange = null;
    life.abort();
    video.pause();
    files.drop(made);
    layer.width = layer.height = 0;
  });
  message.setAttribute("role", "status");
  if (ctx.isSample) message.textContent = "This sample comes with timed words. Your video is transcribed on this device.";
  keep.addEventListener("click", async () => {
    video.pause();
    const wanted = version(), activation = ctx.activation;
    const stale = () => disposed || wanted !== version() || activation !== ctx.activation;
    message.textContent = "";
    // Pin one font for the whole video. A late font changes the next export
    // without making the person's edits unsaved again.
    const fallback = styles[style][0] !== "serif" && !interReady();
    if (made?.version !== wanted || made.fallback !== fallback) {
      files.drop(made);
      made = null;
      const overlay = fallback ? painter({ font: "system-ui,sans-serif" }) : draw;
      let result, signal;
      await ctx.run(async job => {
        signal = job.signal;
        job.status("Adding captions…", 0);
        result = await media.exportVideo(file, [[0, length]], {
          signal, overlay, onProgress(f) { if (!signal.aborted) job.status("Adding captions…", f); },
        }).catch(failedAt("export", { tool: "add-captions", err_site: "video_save" }, signal));
        signal.throwIfAborted();
      });
      if (stale()) return files.drop(result);
      if (document.activeElement === play || document.activeElement === document.body)
        keep.focus({ preventScroll: true });
      if (!result || signal.aborted) return files.drop(result);
      made = { ...result, version: wanted, fallback };
    }
    const name = outputName(file.name, "captioned." + (made.mp4 ? "mp4" : "webm"));
    try {
      const saving = Promise.resolve(save(made.blob, name));
      files.reading(made, saving);
      const ok = await saving;
      if (stale()) return;
      if (ok) saved = wanted;
      else message.textContent = "Not saved yet. Press Save video to try again.";
    } catch {
      if (!stale()) message.textContent = "The download was blocked. Press Save video to try again.";
    }
  });
  keys.append(keep);
  const group = el("div", "cc-media");
  group.append(stage, player);
  options.append(grid, line(el("span", "", "Color"), palette));
  sheet.append(modes, options);
  root.append(group, sheet, keys, message);
  return root;
}
