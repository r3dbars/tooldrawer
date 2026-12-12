import { transport } from "./transport.js";
import { createEngine } from "./engine.js";
import { encodeWav, splitSentences } from "./voice.js";
import { appendShare, el, line, button, select, editor, playFile, save } from "./controls.js";
import { phrases, subtitles, timestamp } from "./formats.js";
import { infer } from "./inference.js";
import { recordCaptions } from "./video.js";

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
    if (e.name !== "AbortError") media.controls = true;
  });
}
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
function wav(samples, rate) {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
  return encodeWav([out], rate);
}
async function mono(file, rate) {
  const decoder = new OfflineAudioContext(1, 1, rate);
  let buffer;
  try {
    buffer = await decoder.decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error("No readable audio track. Try WAV, MP3 or a video with AAC audio.");
  }
  const mix = buffer.getChannelData(0);
  if (buffer.numberOfChannels === 1) return mix;
  const other = buffer.getChannelData(1);
  for (let i = 0; i < mix.length; i++) mix[i] = (mix[i] + other[i]) / 2;
  return mix;
}
function waveform(data) {
  const canvas = el("canvas", "signal");
  canvas.width = 1200;
  canvas.height = 160;
  const g = canvas.getContext("2d"),
    step = data.length / 240;
  g.fillStyle = "#ff7745";
  for (let i = 0; i < 240; i++) {
    let max = 0;
    for (let j = Math.floor(i * step); j < (i + 1) * step; j += Math.max(1, Math.floor(step / 160)))
      max = Math.max(max, Math.abs(data[j]));
    const y = Math.max(1, Math.sqrt(max) * 78);
    g.fillRect(i * 5, 80 - y, 3, 2 * y);
  }
  return canvas;
}
async function denoise(ctx, pcm) {
  const url = "https://cdn.jsdelivr.net/npm/@shiguredo/rnnoise-wasm@2025.1.5/dist/rnnoise.js";
  const { Rnnoise } = await import(url);
  const model = await Rnnoise.load();
  const state = model.createDenoiseState(),
    size = model.frameSize;
  const frame = new Float32Array(size),
    out = new Float32Array(pcm.length);
  try {
    // Flush one frame of latency at EOF.
    for (let i = 0; i < pcm.length + size; i += size) {
      for (let j = 0; j < size; j++) frame[j] = (pcm[i + j] || 0) * 32768;
      state.processFrame(frame);
      if (i) for (let j = 0; j < size && i + j - size < out.length; j++) out[i + j - size] = frame[j] / 32768;
      if (i % (size * 300) === 0) {
        ctx.status("Quieting background noise…", i / pcm.length);
        await new Promise((r) => setTimeout(r, 0));
      }
    }
  } finally {
    state.destroy();
  }
  const clean = wav(out, 48000),
    original = wav(pcm, 48000),
    player = playFile(ctx, clean);
  const sources = [ctx.url(original), player.src],
    plots = [null, waveform(out)],
    display = line(plots[1]);
  const choices = ["Original", "Cleaned"].map((label, i) =>
    button(label, () => {
      if (player.src === sources[i]) return;
      const time = player.currentTime,
        playing = !player.paused;
      player.src = sources[i];
      seekTo(player, time);
      if (playing) play(player);
      display.replaceChildren(plots[i] ??= waveform(pcm));
      choices.forEach((b, n) => (b.ariaPressed = String(n === i)));
    }),
  );
  choices[1].ariaPressed = "true";
  choices[0].ariaPressed = "false";
  const compare = line(...choices);
  arrows(compare, "ArrowLeft", "ArrowRight");
  const plot = el("div", "plot");
  plot.append(display);
  ctx.show(
    compare,
    transport(player, plot),
    line(
      button("Save clean WAV", () => save(clean, "clean.wav"), true),
      button("Transcribe", () =>
        ctx.openLocal("transcribe", new File([clean], "clean.wav", { type: "audio/wav" })),
      ),
    ),
  );
}
export async function soundTool(ctx, file) {
  const clean = ctx.tool.id === "clean-audio";
  const pcm = await mono(file, clean ? 48000 : 16000);
  ctx.signal.throwIfAborted();
  if (clean) return denoise(ctx, pcm);
  const words = await infer(ctx, "speech", pcm.slice());
  if (!words.length) throw new Error("No English speech found. Try a clearer recording.");
  if (ctx.tool.id === "caption") captions(ctx, file, phrases(words));
  else clip(ctx, pcm, words);
}
function clip(ctx, pcm, words) {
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
    field.onkeydown = (event) => {
      if (event.isComposing || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
      const value = seconds(field);
      if (!Number.isFinite(value)) return;
      event.preventDefault();
      const next = Math.round(value * 100) + (event.key === "ArrowUp" ? 1 : -1);
      field.value = (Math.max(0, Math.min(next, Math.floor(duration * 100))) / 100).toFixed(2);
      field.oninput();
    };
    field.oninput = () => {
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
    cancelAnimationFrame(frame);
    if (player.paused) return;
    if (player.currentTime >= to) player.pause();
    else frame = requestAnimationFrame(checkEnd);
  }
  const preview = button("Play clip", () => {
    seekTo(player, from);
    play(player);
    player.ontimeupdate = checkEnd;
    checkEnd();
  });
  const download = button(
    "Save clip WAV",
    () => save(wav(pcm.subarray(Math.floor(from * 16000), Math.ceil(to * 16000)), 16000), "clip.wav"),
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
  const norm = (s) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9' ]/g, "")
      .trim();
  arrows(list);
  const groups = phrases(words);
  function render() {
    const q = norm(search.value),
      n = q.split(/\s+/).length;
    const hits = q
      ? words.flatMap((word, i) => {
          const slice = words.slice(i, i + n);
          if (!norm(slice.map((w) => w.text).join(" ")).includes(q)) return [];
          return [
            {
              start: word.start,
              end: slice.at(-1).end,
              text: words
                .slice(Math.max(0, i - 3), i + n + 3)
                .map((w) => w.text)
                .join(" "),
            },
          ];
        })
      : groups;
    list.replaceChildren();
    list.scrollTop = 0;
    let selected;
    function mark(row, active) {
      row.ariaPressed = String(active);
      row.tabIndex = active ? 0 : -1;
    }
    if (!hits.length) {
      list.append(el("p", "note", "No match. Try a shorter phrase."));
      player.pause();
      start.value = end.value = "";
      sync();
    }
    for (const h of hits) {
      const row = button("", () => {
        choose(h.start, h.end);
        if (selected) mark(selected, false);
        selected = row;
        mark(row, true);
      });
      mark(row, false);
      row.append(el("small", "", timestamp(h.start).slice(0, 8)), el("span", "", h.text));
      list.append(row);
    }
    if (hits.length) list.firstChild.click();
  }
  search.oninput = render;
  render();
  const trim = el("div", "trim");
  for (const [label, field] of [
    ["Start", start],
    ["End", end],
  ]) {
    const set = button("Set " + label.toLowerCase(), () => {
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
function captions(ctx, file, rows) {
  const video = file.type.startsWith("video/") || /\.(mp4|mov|webm)$/i.test(file.name);
  const player = playFile(ctx, file, video);
  const list = el("div", "quotes"),
    track = player.addTextTrack("captions", "English", "en");
  arrows(list);
  track.mode = "showing";
  const result = el("div"),
    label = "Send to chat";
  let send;
  for (const row of rows) {
    const cue = new VTTCue(row.start, row.end, row.text);
    track.addCue(cue);
    const input = el("textarea", "cue");
    input.rows = 2;
    input.spellcheck = false;
    input.value = row.text;
    input.setAttribute("aria-label", "Caption at " + timestamp(row.start));
    input.oninput = () => {
      cue.text = row.text = input.value.replace(/\s+/g, " ");
      if (send) send.textContent = label;
      if (result.querySelector("video")) clearMedia(result);
    };
    const seek = button(timestamp(row.start).slice(0, 8), () => {
      seekTo(player, row.start);
      play(player);
    });
    const entry = line(seek, input);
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
  const bar = line(
    ...["srt", "vtt"].map((ext) =>
      button("Save " + ext.toUpperCase(), () =>
        save(new Blob([subtitles(rows, ext === "vtt")], { type: "text/plain" }), "captions." + ext),
      ),
    ),
  );
  if (!ctx.isStandalone()) {
    send = button(label, async () => {
      const text = subtitles(rows);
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
        () =>
          ctx.run(async (job) => {
            player.pause();
            clearMedia(result);
            const blob = await recordCaptions(job, player.src, rows);
            job.signal.throwIfAborted();
            const ext = blob.type.includes("mp4") ? "mp4" : "webm";
            const rendered = playFile(job, blob, true);
            rendered.onplay = () => player.pause();
            result.append(
              rendered,
              button("Save " + ext.toUpperCase(), () => save(blob, "captioned." + ext), true),
            );
          }),
        true,
      ),
    );
  } else if (video)
    result.append(el("p", "note", "Video rendering is unavailable here. Use Chrome or save the subtitles."));
  player.onplay = () => result.querySelector("video")?.pause();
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
    voice = select("Narrator", {
      af_heart: "Heart",
      af_bella: "Bella",
      am_michael: "Michael",
      bf_emma: "Emma",
      bm_george: "George",
    });
  const output = el("div", "chapters"),
    count = el("div", "note");
  const engine = createEngine("voice");
  engine.setSmallModel(true);
  ctx.cleanup(() => engine.clear());
  let chapters;
  const generate = button(
    "Make audiobook",
    () =>
      ctx.run(async (job) => {
        clearMedia(output);
        job.signal.addEventListener("abort", () => engine.cancel(), { once: true });
        const book = [],
          players = [];
        let rate;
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
          const deck = transport(media, undefined, true);
          deck.role = "group";
          deck.ariaLabel = "Chapter " + (i + 1);
          media.onplay = () => {
            deck.ariaCurrent = "true";
            players.forEach((other) => {
              if (media !== other) other.pause();
            });
          };
          media.onpause = () => (deck.ariaCurrent = null);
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
  update();
  ctx.show(count, area, line(voice, generate), output);
}
