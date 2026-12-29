// Add Captions (add-captions). The only model this drawer needs is the video
// editor's timed transcriber.
import { el, button, line, outputName, save } from "../controls.js";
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
  if (!file || files.length !== (json ? 2 : 1)) throw fail("Choose one video, optionally with its timed words JSON file.");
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
  if (!words) {
    const sound = await readSound(media, file, ctx).catch(unread);
    length = sound.length;
    ({ words } = await analyze(sound.pcm, data => {
      if (signal.aborted) return;
      if (data.type === "words") ctx.status("Timing the words…", 0.1 + (data.fraction - 0.08) * 1.48);
      else ctx.status(data.label, 0.04 + data.fraction * 0.75, data.transfer);
    }, signal, { wordsOnly: true }));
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
  let cues = phrases(words), style = 0, editor, made, disposed = false;
  const life = new AbortController();
  const tints = styles.map(s => s[2]);
  const version = () => JSON.stringify([style, tints[style], cues.map(({ word }) => [word.start, word.end, word.text])]);
  let saved = version();
  function painter() {
    const timed = cues, kind = styles[style][0], color = colors[tints[style]][1];
    return (context, time) => paint(context, cueAt(timed, time, kind), time, kind, color, motion);
  }
  let draw = painter(), fill;
  function preview() {
    if (disposed) return;
    g.clearRect(0, 0, layer.width, layer.height);
    draw(g, video.currentTime);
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
  frame.append(video, layer);
  stage.append(frame);
  stage.onclick = () => play.click();
  video.onloadedmetadata = () => {
    if (disposed) return;
    const ratio = video.videoWidth / video.videoHeight;
    root.style.setProperty("--ratio", ratio);
    root.classList.toggle("cc-tall", ratio < 0.92);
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
    if (!disposed) message.textContent = "Could not preview this video. Try an MP4 copy.";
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
    c.translate(-canvas.width / 2, -canvas.height * (kind === "classic" ? 0.79 : 0.705));
    paint(c, { word, lines }, word.start + 0.3, kind, colors[tints[i]][1], false);
    c.restore();
  }
  function select() {
    root.style.setProperty("--band", styles[style][0] === "classic" ? "-79%" : "-70.5%");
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
  document.fonts.ready.then(() => {
    if (disposed) return;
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
    if (made?.version !== wanted) {
      files.drop(made);
      made = null;
      let result, signal;
      await ctx.run(async job => {
        signal = job.signal;
        job.status("Adding captions…", 0);
        result = await media.exportVideo(file, [[0, length]], {
          signal, overlay: draw, onProgress(f) { if (!signal.aborted) job.status("Adding captions…", f); },
        }).catch(failedAt("export", { tool: "add-captions", err_site: "video_save" }, signal));
        signal.throwIfAborted();
      });
      if (stale()) return files.drop(result);
      if (document.activeElement === play || document.activeElement === document.body)
        keep.focus({ preventScroll: true });
      if (!result || signal.aborted) return files.drop(result);
      made = { ...result, version: wanted };
    }
    const name = outputName(file.name, "captioned." + (made.mp4 ? "mp4" : "webm"));
    try {
      const saving = Promise.resolve(save(made.blob, name));
      files.reading(made, saving);
      const ok = await saving;
      if (stale()) return;
      if (ok) saved = wanted;
      message.textContent = ok ? "Captioned video ready." : "Press Save video to try again.";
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
