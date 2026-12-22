// The only model this drawer needs is the video editor's timed transcriber.
import { el, button, line, outputName, save } from "../controls.js";
import { transport } from "../transport.js";
import { actionKey } from "../../ui/components/controls.js";
import { finishedFiles, readSound } from "../edit-video.js";
import { analyze } from "./analyze.js";
import * as media from "./media.js";
import { readWordTimes, phrases, cueAt, paint, styles, colors } from "./caption-paint.js";

const fail = (message, code = "unsupported_format") => Object.assign(new Error(message), { plain: true, code });
const timingFile = f => /\.json$/i.test(f.name) || f.type === "application/json";

export async function runCaptions(ctx, files) {
  const { signal } = ctx;
  const file = files.find(f => !timingFile(f)), json = files.find(timingFile);
  if (!file || files.length !== (json ? 2 : 1)) throw fail("Choose one video, optionally with its timed words JSON file.");
  ctx.status("Opening your video…", 0);
  let words, length;
  if (json) {
    if (json.size > 4e6) throw fail("The timing file is too large. Choose the video alone to transcribe it.", "too_large");
    const opened = await media.openVideo(file);
    length = opened.length;
    opened.input.dispose();
    if (length > 1800) throw fail("Choose a video up to 30 minutes long.", "too_large");
    const raw = await json.text();
    signal.throwIfAborted();
    try { words = readWordTimes(JSON.parse(raw), length); }
    catch (e) { throw e.plain ? e : fail("Could not read timed words. Choose the video alone to transcribe it."); }
  } else {
    const sound = await readSound(media, file, ctx);
    length = sound.length;
    ({ words } = await analyze(sound.pcm, data => {
      if (signal.aborted) return;
      if (data.type === "words") ctx.status("Timing the words…", 0.1 + (data.fraction - 0.08) * 1.48);
      else ctx.status(data.label, 0.04 + data.fraction * 0.75, data.transfer);
    }, signal, { wordsOnly: true }));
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
  const message = el("div", "note cc-note"), edit = el("details", "cc-edit");
  const keep = actionKey("Save video", { primary: true }), keys = el("div", "transport td-keys");
  const files = finishedFiles(media.clearSaved);
  let cues = phrases(words), style = 0, revision = 0, saved = 0, made, disposed = false;
  const tints = styles.map(s => s[2]);
  const draw = (context, time) => paint(context, cueAt(cues, time), time, styles[style][0], colors[tints[style]][1], motion);
  function preview() {
    if (disposed) return;
    g.clearRect(0, 0, layer.width, layer.height);
    draw(g, video.currentTime);
  }
  function changed() {
    revision++;
    message.textContent = "";
    preview();
  }
  video.playsInline = true;
  video.preload = "auto";
  video.setAttribute("aria-label", "Caption preview");
  const player = transport(video, undefined, { onTime: preview });
  player.querySelector(".round").setAttribute("data-focus-result", "");
  player.querySelector(".plot")?.remove();
  stage.append(video, layer);
  stage.onclick = () => player.querySelector(".round").click();
  video.onloadedmetadata = () => {
    if (disposed) return;
    const ratio = video.videoWidth / video.videoHeight;
    stage.style.aspectRatio = ratio;
    stage.style.maxWidth = Math.round(435 * ratio) + "px";
    root.classList.toggle("cc-tall", ratio < 0.92);
    const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
    layer.width = Math.round(video.videoWidth * scale);
    layer.height = Math.round(video.videoHeight * scale);
    // Show the first spoken word, even when a recording opens in silence.
    video.currentTime = words[0].start;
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

  edit.append(el("summary", "", "Edit words"));
  edit.ontoggle = () => {
    if (!edit.open || edit.children.length > 1) return;
    const fields = el("div", "cc-words");
    words.forEach((word, i) => {
      const field = el("input");
      field.value = word.text;
      field.maxLength = 128;
      field.setAttribute("aria-label", "Word " + (i + 1));
      const fit = () => { field.style.width = Math.max(4, field.value.length + 2) + "ch"; };
      fit();
      field.onfocus = () => {
        video.pause();
        video.currentTime = word.start;
        field.select();
      };
      field.oninput = () => {
        fit();
        if (!field.value.trim()) return;
        word.text = field.value.trim();
        cues = phrases(words);
        changed();
      };
      field.onblur = () => { field.value = word.text; fit(); };
      field.onkeydown = e => { if (e.key === "Enter") field.blur(); };
      fields.append(field);
    });
    edit.append(el("p", "note", "Select a word to check it or fix its spelling. Timing stays the same."), fields);
  };
  ctx.guard(() => saved !== revision);
  ctx.cleanup(() => {
    disposed = true;
    video.pause();
    files.drop(made);
    layer.width = layer.height = 0;
  });
  message.setAttribute("role", "status");
  keep.addEventListener("click", async () => {
    video.pause();
    const version = revision;
    message.textContent = "";
    if (made?.version !== version) {
      files.drop(made);
      made = null;
      let result, signal;
      await ctx.run(async job => {
        signal = job.signal;
        job.status("Adding captions…", 0);
        result = await media.exportVideo(file, [[0, length]], {
          signal, overlay: draw, onProgress: f => job.status("Adding captions…", f),
        });
        signal.throwIfAborted();
      });
      if (!result || disposed || signal.aborted || revision !== version) return files.drop(result);
      made = { ...result, version };
    }
    const name = outputName(file.name, "captioned." + (made.mp4 ? "mp4" : "webm"));
    try {
      const saving = Promise.resolve(save(made.blob, name));
      files.reading(made, saving);
      const ok = await saving;
      if (disposed || version !== revision) return;
      if (ok) saved = version;
      message.textContent = ok ? "Captioned video ready." : "Press Save video to try again.";
    } catch {
      if (!disposed) message.textContent = "The download was blocked. Press Save video to try again.";
    }
  });
  keys.append(keep);
  const group = el("div", "cc-media");
  group.append(stage, player);
  options.append(el("strong", "", "Caption style"), grid, line(el("span", "", "Color"), palette));
  root.append(group, options, edit, keys, message);
  return root;
}
