import { el, line, button, save, select, scrollSafe } from "./controls.js";
import { raster, png, readPDF, reportOnce, fault, watchSlider, tag, markReported } from "./local-vision.js";
import { recordCaptions } from "./video.js";
import { visualWorker, sources } from "./visual-model.js";
import { corners, rectify, watchCorners, watchFinish, boardFailed } from "./board.js";
import { claim, keep, prepare } from "./warm.js";
import { control, modelTimer, setBackend } from "../ui/metrics.js";
import { classifyError, sessionReason, modelLabels } from "../telemetry/vocab.js";

const note = (text) => el("span", "note", text);
// The message stays the person's guidance. err.code is a fixed reason for diagnostics.
const coded = (message, code) => Object.assign(Error(message), { code });
const clamp = (v) => Math.max(0, Math.min(1, v));
function surface(w, h) {
  const c = el("canvas", "visual-photo");
  c.width = w;
  c.height = h;
  return c;
}
// Model family per tool, from the fixed MODEL_IDS list. Every one runs on WebAssembly.
export const MODEL_OF = { grab: "segment", charts: "detect", whiteboard: "detect", attention: "vision", takes: "vision" };
const BACKEND = "wasm";
// Which pinned file, weights and library each tool's load uses (visual-model.js).
// Precision: Gesture Recognizer is MediaPipe's float16 task file, byte for byte;
// PP-DocLayout holds only FP32 weights; UniSal and M-LSD are `_fp16` files.
// EdgeTAM pairs an FP16 encoder with a Q4F16 decoder. A Grab fallback switches
// to MagicTouch, whose task file holds int8 encoder and decoder graphs.
const ORT = "onnxruntime-web@1.23.2", MEDIAPIPE = "@mediapipe/tasks-vision@1.4.0", LITERT = "@litertjs/core@2.6.0";
export const LABELS_OF = {
  grab: modelLabels("onnx-community/EdgeTAM-ONNX", "mixed", ORT),
  takes: modelLabels("litert-community/MediaPipe-GestureRecognizer", "fp16", MEDIAPIPE),
  charts: modelLabels("stefanj0/PP-DocLayout-S-ONNX", "fp32", ORT),
  attention: modelLabels("litert-community/UniSal-Saliency-LiteRT", "fp16", LITERT),
  whiteboard: modelLabels("litert-community/M-LSD-tiny-LiteRT", "fp16", LITERT),
};
export const FALLBACK_LABELS_OF = {
  grab: modelLabels("litert-community/MediaPipe-InteractiveSegmenter-MagicTouch", "q8", MEDIAPIPE),
};
const loads = new WeakMap();
// Turn the worker's { load } and { fail } messages into model_load and error
// events. A listener, so it keeps working while warm.js parks the worker.
export function watchLoad(worker, id) {
  const model_id = MODEL_OF[id] || "other";
  let timer, attempt = 0, last, ready = false;
  const state = {
    // Loading that has not finished when the job gives up.
    cancel() {
      if (!ready) timer?.mark("cancelled", { tool: id });
    },
    // The worker crashed or never answered: name the stage it was in.
    lost(err) {
      try {
        const stage = ready ? "model_infer" : !last || ["start", "cache_miss", "fetch_start"].includes(last) ? "model_fetch"
          : last === "fetch_done" ? "model_verify" : "model_session";
        if (timer && !ready) timer.fail(err, stage, { tool: id });
        else reportOnce(ready ? "model_infer" : "worker", err, { tool: id, model_id, backend: BACKEND });
        ready = true;
        state.reported = true;
      } catch {}
    },
  };
  try {
    worker.addEventListener("message", ({ data }) => {
      try {
        if (data?.load) {
          if (data.load === "start") {
            timer = modelTimer(model_id, { backend: BACKEND, attempt: Math.min(10, ++attempt), ...LABELS_OF[id] });
            ready = false;
          }
          if (data.load === "session_created") setBackend(BACKEND, undefined, id);
          if (data.load === "ready") ready = true;
          last = data.load;
          // A fallback names why the preferred session failed, from its fixed code.
          // The fallback file's labels carry on to the rest of the load.
          const why = data.load === "fallback" ? { fallback: true, fallback_reason: sessionReason(classifyError(data.cause)),
            ...FALLBACK_LABELS_OF[id] } : {};
          timer?.mark(data.load, { tool: id, bytes_mb: data.bytes_mb, ...why });
        } else if (data?.fail) {
          const { stage, ...err } = data.fail;
          if (timer && !ready && stage !== "model_infer") timer.fail(err, stage, { tool: id });
          else reportOnce(stage === "model_infer" ? "model_infer" : stage, err, { tool: id, model_id, backend: BACKEND, attempt });
          if (!ready) timer = undefined;
          // The job's own error that follows is the same failure.
          state.reported = true;
        }
      } catch {}
    });
    loads.set(worker, state);
  } catch {}
  return state;
}
function spawn(id) {
  const url = URL.createObjectURL(
    new Blob(["(" + visualWorker.toString() + ")()"], { type: "text/javascript" }),
  );
  try {
    const worker = new Worker(url, { type: id === "attention" || id === "whiteboard" ? "classic" : "module" });
    watchLoad(worker, id);
    return worker;
  } catch (error) {
    reportOnce("worker", error, { tool: id, model_id: MODEL_OF[id], backend: BACKEND });
    throw error;
  } finally {
    URL.revokeObjectURL(url);
  }
}
export function prepareVisual(id) {
  prepare("visual:" + id, () => spawn(id), { id, source: sources[id], prepare: true });
}
// How long a job waits for the worker's next message. The weights download
// sends no progress between fetch_start and fetch_done, so it gets a longer budget.
export const WAIT_MS = 90000, DOWNLOAD_WAIT_MS = 600000;
export const waitMs = (stage) => (stage === "fetch_start" ? DOWNLOAD_WAIT_MS : WAIT_MS);
// Transfer the image to the worker. A failed post never transferred it, so
// close it here instead of leaving the decoded pixels to garbage collection.
export function post(worker, message, image) {
  try {
    worker.postMessage(message, [image]);
  } catch (error) {
    image.close?.();
    throw error;
  }
}
async function session(ctx, work) {
  const {
    signal,
    tool: { id },
  } = ctx;
  signal.throwIfAborted();
  let w = claim("visual:" + id), kept = false;
  try {
    ctx.status("Preparing " + ctx.tool.model + " on this device…");
    try {
      w ||= spawn(id);
    } catch {
      throw Error("Local processing is blocked here. Open this tool in your browser.");
    }
    const watched = loads.get(w);
    if (watched) watched.reported = false;
    const result = await work(async (canvas, strokes, photo) => {
      signal.throwIfAborted();
      const image = await createImageBitmap(canvas).catch((error) => {
        reportOnce("input_decode", error, { tool: id });
        throw error;
      });
      if (signal.aborted) {
        image.close();
        signal.throwIfAborted();
      }
      let timeout, abort;
      try {
        return await new Promise((resolve, reject) => {
          const fail = (cause) => {
            // The original crash event or a timeout, before the generic message.
            loads.get(w)?.lost(cause?.type === "error" ? cause : fault("timeout", "TimeoutError"));
            reject(markReported(Error("Local model unavailable. Check your connection or try a different browser.")));
          };
          // Reported once by watchLoad; the drawer shows it without reporting again.
          const known = (error) => (loads.get(w)?.reported ? markReported(error) : error);
          abort = () => reject(signal.reason);
          // Each load stage restarts the clock, so a first-use download is
          // judged by its own budget rather than by the time to run one image.
          const wait = (stage) => {
            clearTimeout(timeout);
            timeout = setTimeout(fail, waitMs(stage));
          };
          wait();
          signal.addEventListener("abort", abort, { once: true });
          w.onerror = fail;
          w.onmessage = ({ data }) => {
            // Load stages and failure details are telemetry for watchLoad, not results.
            if (data.load) return wait(data.load);
            if (data.fail) return;
            data.error ? reject(known(Error(data.error))) : resolve(data.result);
          };
          post(w, { image, id, source: sources[id], strokes, photo }, image);
        });
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener("abort", abort);
      }
    });
    kept = !signal.aborted && keep("visual:" + id, w);
    return result;
  } finally {
    if (!kept) {
      if (w) loads.get(w)?.cancel();
      w?.terminate();
    }
  }
}
function saveImage(ctx, c, id, name = "Save PNG") {
  return tag(
    button(
      name,
      () =>
        ctx.run(async (job) => {
          const blob = await png(c);
          job.signal.throwIfAborted();
          save(blob, ctx.tool.id + ".png");
        }),
      true,
    ),
    id,
  );
}
function attention(ctx, photo, values) {
  const max = values.reduce((a, b) => Math.max(a, b), -Infinity);
  const peak = values.indexOf(max);
  ctx.measure?.("attention_flat_map", 1, Number.isFinite(max) && values.some((v) => v < max) ? 0 : 1);
  const heat = surface(256, 256),
    h = heat.getContext("2d"),
    map = h.createImageData(256, 256);
  values.forEach((v, i) => {
    const x = Math.exp((v - max) * 0.55);
    map.data.set([255 * clamp(x * 3), 32 + 210 * clamp(2 * x - 1), 120 * (1 - clamp(x * 2)), 255], 4 * i);
  });
  h.putImageData(map, 0, 0);
  const result = surface(photo.width, photo.height),
    g = result.getContext("2d");
  const opacity = el("input");
  opacity.type = "range";
  opacity.value = 65;
  opacity.setAttribute("aria-label", "Heatmap strength");
  scrollSafe(opacity);
  watchSlider(opacity, "vision.attention_strength", "attention");
  const level = note("");
  opacity.oninput = () => {
    level.textContent = "Overlay · " + opacity.value + "%";
    g.globalAlpha = 1;
    g.drawImage(photo, 0, 0);
    g.globalAlpha = opacity.value / 100;
    g.drawImage(heat, 0, 0, photo.width, photo.height);
  };
  opacity.oninput();
  const place = [
    "top left",
    "top center",
    "top right",
    "left",
    "center",
    "right",
    "bottom left",
    "bottom center",
    "bottom right",
  ][Math.floor((peak * 3) / 65536) * 3 + Math.floor(((peak % 256) * 3) / 256)];
  ctx.show(
    result,
    el("strong", "", "Predicted focus · " + place),
    note("Yellow marks the strongest predicted focus. Actual viewing patterns may differ."),
    line(level, opacity),
    line(saveImage(ctx, result, "vision.attention_save")),
  );
}
function point(canvas, event) {
  const r = canvas.getBoundingClientRect();
  return [clamp((event.clientX - r.left) / r.width), clamp((event.clientY - r.top) / r.height)];
}
// Each photo gets its own key, so the worker encodes it once and later taps only decode.
let photos = 0;
function grab(ctx, photo) {
  const key = ++photos;
  const output = surface(photo.width, photo.height),
    pick = surface(photo.width, photo.height);
  const g = pick.getContext("2d"),
    hint = note("Tap inside an object. Use the arrow keys and Enter for precise placement.");
  let x = 0.5,
    y = 0.5;
  pick.classList.add("visual-touch");
  pick.tabIndex = 0;
  pick.setAttribute("aria-label", "Object selection point");
  function draw() {
    g.clearRect(0, 0, pick.width, pick.height);
    g.drawImage(photo, 0, 0);
    g.beginPath();
    g.arc(x * pick.width, y * pick.height, pick.width * 0.028, 0, 7);
    g.lineWidth = pick.width * 0.013;
    g.strokeStyle = "#241812";
    g.stroke();
    g.lineWidth *= 0.55;
    g.strokeStyle = "#ff7737";
    g.stroke();
  }
  const download = saveImage(ctx, output, "vision.grab_save", "Save transparent PNG"),
    again = tag(button("Choose another", () => show(false)), "vision.grab_again");
  // Arrow-key moves coalesce into one event per focus visit. Never the point itself.
  let nudges = 0;
  pick.addEventListener("blur", () => {
    if (nudges) control("vision.grab_nudge", { tool: "grab", count: nudges });
    nudges = 0;
  });
  function show(done) {
    output.classList.add("visual-grid");
    ctx.show(
      done ? output : pick,
      done ? note("Check the outline before saving.") : hint,
      done ? line(again, download) : line(tag(button("Select here", choose, true), "vision.grab_select")),
    );
    if (!done) draw();
  }
  function choose() {
    draw();
    ctx.run(async (job) => {
      const mask = await session(job, (infer) =>
        infer(photo, [{ point: [{ x, y }], brushMode: 1, isCompleted: true }], key),
      );
      job.signal.throwIfAborted();
      const c = output.getContext("2d"),
        matte = surface(mask.width, mask.height),
        m = matte.getContext("2d"),
        data = m.createImageData(mask.width, mask.height);
      let count = 0;
      mask.alpha.forEach((v, i) => {
        if (v > 0.5) count++;
        data.data[i * 4 + 3] = 255 * clamp((v - 0.25) * 2);
      });
      job.measure?.("grab_empty_mask", 1, count ? 0 : 1);
      if (!count) throw Error("No object found. Tap closer to its center.");
      m.putImageData(data, 0, 0);
      c.clearRect(0, 0, output.width, output.height);
      c.drawImage(photo, 0, 0);
      c.globalCompositeOperation = "destination-in";
      c.drawImage(matte, 0, 0, output.width, output.height);
      c.globalCompositeOperation = "source-over";
      matte.width = 0;
      show(true);
    });
  }
  pick.onclick = (e) => {
    [x, y] = point(pick, e);
    if (e.isTrusted) control("vision.grab_tap", { tool: "grab" });
    choose();
  };
  pick.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      control("vision.grab_select", { tool: "grab" });
      choose();
      return;
    }
    if (!e.key.startsWith("Arrow")) return;
    nudges++;
    e.preventDefault();
    x = clamp(x + (e.key === "ArrowLeft" ? -0.02 : e.key === "ArrowRight" ? 0.02 : 0));
    y = clamp(y + (e.key === "ArrowUp" ? -0.02 : e.key === "ArrowDown" ? 0.02 : 0));
    draw();
  };
  show(false);
}
function board(ctx, photo, values) {
  const pts = corners(values);
  const fallback = (v) => Math.abs(v - 0.04) < 1e-9 || Math.abs(v - 0.96) < 1e-9;
  ctx.measure?.("board_default_corners", 4, pts.filter((p) => p.every(fallback)).length);
  const frame = el("div", "visual-board");
  const box = surface(photo.width, photo.height),
    g = box.getContext("2d");
  frame.append(box);
  const handles = pts.map(([x, y], i) => {
    const h = button(String(i + 1), null);
    h.setAttribute("aria-label", ["Top left", "Top right", "Bottom right", "Bottom left"][i] + " corner");
    h.onpointerdown = (e) => h.setPointerCapture(e.pointerId);
    h.onpointermove = (e) => {
      if (h.hasPointerCapture(e.pointerId)) {
        pts[i] = point(box, e);
        draw();
      }
    };
    h.onkeydown = (e) => {
      const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!delta) return;
      e.preventDefault();
      pts[i] = pts[i].map((v, j) => clamp(v + delta[j] * (e.shiftKey ? 0.03 : 0.005)));
      draw();
    };
    frame.append(h);
    return h;
  });
  watchCorners(handles);
  function draw() {
    g.drawImage(photo, 0, 0);
    g.beginPath();
    pts.forEach(([x, y], i) => {
      handles[i].style.left = x * 100 + "%";
      handles[i].style.top = y * 100 + "%";
      g.lineTo(x * box.width, y * box.height);
    });
    g.closePath();
    g.strokeStyle = "#ff6228";
    g.lineWidth = box.width * 0.007;
    g.stroke();
    g.rect(0, 0, box.width, box.height);
    g.fillStyle = "#140d0688";
    g.fill("evenodd");
  }
  function adjust() {
    draw();
    ctx.show(
      frame,
      note("Drag the numbered corners to the board edges. Arrow keys fine-tune each corner."),
      line(
        tag(
          button(
            "Straighten",
            () =>
              ctx.run(async (job) => {
                const result = surface(1, 1);
                const tone = select("Whiteboard finish", { clean: "Soften shadows", raw: "Original color" });
                watchFinish(tone);
                const render = () => rectify(photo, pts, result, tone.value === "clean");
                render();
                tone.onchange = () => {
                  try {
                    render();
                  } catch (error) {
                    boardFailed(error);
                    throw error;
                  }
                };
                job.show(
                  result,
                  line(tone, tag(button("Edit corners", adjust), "board.edit_corners")),
                  line(saveImage(ctx, result, "board.save_png")),
                );
              }),
            true,
          ),
          "board.straighten",
        ),
      ),
    );
  }
  adjust();
}
async function charts(ctx, file) {
  const cards = [],
    files = {};
  let bytes = 0,
    pages = 0,
    empty = 0;
  await session(ctx, (infer) =>
    readPDF(file, ctx, async (page, num) => {
      if (num > 30) throw coded("Choose a PDF with up to 30 pages.", "too_large");
      pages = num;
      const c = await raster(page, true);
      try {
        const rows = await infer(c);
        const found = [];
        for (let i = 0; i < rows.length; i += 6) {
          const [label, score, x, y, r, b] = rows.slice(i, i + 6),
            kind = { 1: "Figure", 8: "Table", 18: "Chart" }[label];
          if (!kind || score < 0.4) continue;
          const pad = Math.ceil(c.width * 0.016);
          const left = Math.max(0, Math.floor(x) - pad),
            top = Math.max(0, Math.floor(y) - pad),
            w = Math.min(c.width, Math.ceil(r) + pad) - left,
            h = Math.min(c.height, Math.ceil(b) + pad) - top;
          if (
            w < 16 ||
            h < 16 ||
            found.some(
              ([a, b, d, e]) =>
                Math.max(0, Math.min(left + w, a + d) - Math.max(a, left)) *
                  Math.max(0, Math.min(top + h, b + e) - Math.max(b, top)) >
                0.85 * Math.min(w * h, d * e),
            )
          )
            continue;
          if (cards.length >= 50) throw coded("More than 50 figures. Try a shorter PDF.", "too_large");
          found.push([left, top, w, h]);
          const crop = surface(w, h);
          crop.getContext("2d").drawImage(c, left, top, w, h, 0, 0, w, h);
          const blob = await png(crop, true),
            name = "page-" + num + "-" + kind.toLowerCase() + "-" + (cards.length + 1) + ".png";
          bytes += blob.size;
          if (bytes > 48 * 1024 * 1024) throw coded("Large figures exceed 48 MB. Try a shorter PDF.", "too_large");
          files[name] = blob;
          const img = el("img", "visual-photo");
          img.alt = kind + " on page " + num;
          img.loading = "lazy";
          img.src = ctx.url(blob);
          const card = el("section", "visual-card");
          card.append(
            img,
            line(
              note(kind + " · Page " + num),
              tag(button("Save PNG", () => save(blob, name), true), "vision.charts_save_png"),
            ),
          );
          cards.push(card);
        }
        if (!found.length) empty++;
      } finally {
        c.width = 0;
      }
    }),
  );
  ctx.measure?.("charts_pages_without_figures", pages, empty);
  if (!cards.length) throw coded("No figures found. Try a PDF with larger charts or tables.", "empty_input");
  const all = button("Save all as ZIP", () =>
    ctx.run(async (job) => {
      const { zipSync } = await import("https://cdn.jsdelivr.net/npm/fflate@0.8.2/esm/browser.js").catch((error) => {
        reportOnce("export", error, { tool: "charts" });
        throw error;
      });
      const contents = {};
      for (const [key, blob] of Object.entries(files)) {
        job.signal.throwIfAborted();
        contents[key] = new Uint8Array(await blob.arrayBuffer());
      }
      job.signal.throwIfAborted();
      save(new Blob([zipSync(contents, { level: 0 })], { type: "application/zip" }), "figures.zip");
    }),
  );
  tag(all, "vision.charts_save_zip");
  ctx.show(line(note(cards.length + " found · Check each crop"), all), ...cards);
}
// MediaError codes: 1 aborted, 2 network, 3 decode, 4 source not supported.
function mediaFault(error) {
  const code = ["unknown", "aborted", "fetch_failed", "decode_failed", "unsupported_format"][error?.code] || "unknown";
  return { name: "MediaError", code, message: typeof error?.message === "string" ? error.message : "" };
}
function waitVideo(video, event, signal, action) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail("timeout"), 12000);
    function done() {
      clearTimeout(timer);
      video["on" + event] = video.onerror = null;
      signal.removeEventListener("abort", fail);
    }
    function fail(cause) {
      done();
      const e = Error("Video unavailable. Try a shorter MP4.");
      // The media element's own error, or a stall. Not reported when cancelled.
      if (!signal.aborted) reportOnce("input_decode", cause === "timeout" ? fault("timeout", "TimeoutError") : mediaFault(video.error), { tool: "takes" }, e);
      reject(e);
    }
    video["on" + event] = () => {
      done();
      resolve();
    };
    video.onerror = fail;
    signal.addEventListener("abort", fail, { once: true });
    action();
  });
}
async function takes(ctx, file) {
  const video = el("video", "visual-photo"),
    src = ctx.url(file);
  video.playsInline = true;
  video.preload = "auto";
  ctx.cleanup(() => {
    video.pause();
    video.removeAttribute("src");
    video.load();
  });
  await waitVideo(video, "loadeddata", ctx.signal, () => (video.src = src));
  const duration = video.duration;
  if (!(duration > 0 && duration <= 120 && video.videoWidth))
    throw Error("Choose a video up to two minutes long.");
  const scale = Math.min(1, 512 / Math.max(video.videoWidth, video.videoHeight));
  const c = surface(Math.max(1, video.videoWidth * scale), Math.max(1, video.videoHeight * scale)),
    g = c.getContext("2d"),
    markers = [];
  await session(ctx, async (infer) => {
    for (let t = 0; t < duration; t += 0.25) {
      ctx.status("Finding thumbs-up markers · " + Math.round(t) + "s", t / duration);
      if (t) await waitVideo(video, "seeked", ctx.signal, () => (video.currentTime = t));
      g.drawImage(video, 0, 0, c.width, c.height);
      const score = await infer(c);
      if (score < 0.55) continue;
      const last = markers.at(-1);
      if (last && t - last.last <= 0.75) last.last = t;
      else markers.push({ start: t, last: t });
    }
  });
  ctx.signal.throwIfAborted();
  video.controls = true;
  const ranges = [];
  let from = 0;
  for (const mark of markers) {
    if (mark.start - from >= 0.25) ranges.push([from, mark.start]);
    from = mark.last + 0.25;
  }
  ctx.measure?.("takes_without_markers", 1, ranges.length ? 0 : 1);
  const options = select(
    "Take",
    Object.fromEntries(ranges.map(([s, e], i) => [i, "Take " + (i + 1) + " · " + s + "–" + e + "s"])),
  );
  const fields = ["Start", "End"].map((text) => {
    const label = el("label", "", text + " (s)"),
      input = el("input", "studio-btn");
    input.type = "number";
    input.min = 0;
    input.max = duration;
    input.step = "any";
    input.inputMode = "decimal";
    label.append(input);
    return label;
  });
  const [start, end] = fields.map((l) => l.lastChild);
  // One event per committed edit of a range field: which field, never its value.
  [start, end].forEach((input, index) =>
    input.addEventListener("change", () => control("vision.takes_range", { tool: "takes", index })),
  );
  const range = () => {
    const a = start.valueAsNumber,
      b = end.valueAsNumber;
    if (!(a >= 0 && b <= duration && b - a >= 0.1))
      throw Error("Set start before end, within " + duration.toFixed(2) + " seconds.");
    return { start: a, end: b };
  };
  let stopAt = Infinity;
  video.ontimeupdate = () => {
    if (video.currentTime >= stopAt) {
      video.pause();
      stopAt = Infinity;
    }
  };
  start.oninput = end.oninput = () => {
    video.pause();
    stopAt = Infinity;
  };
  options.onchange = () => {
    video.pause();
    stopAt = Infinity;
    const [a, b] = ranges[options.value] || [0, duration];
    start.value = a;
    end.value = Math.floor(b * 1000) / 1000;
    video.currentTime = a;
  };
  options.onchange();
  // Only a person's pick fires "change"; the call above does not.
  options.addEventListener("change", () => control("vision.takes_pick", { tool: "takes", index: Number(options.value) || 0, count: ranges.length }));
  const preview = button("Preview", () =>
    ctx.run(async (job) => {
      const r = range();
      stopAt = r.end;
      video.currentTime = r.start;
      const cancel = () => video.pause();
      job.signal.addEventListener("abort", cancel, { once: true });
      try {
        await video.play().catch((error) => {
          if (!job.signal.aborted) reportOnce("playback", error, { tool: "takes" });
          throw error;
        });
      } finally {
        job.signal.removeEventListener("abort", cancel);
      }
    }),
  );
  const txt = button("Save timing TXT", () =>
    ctx.run(async () => {
      const r = range();
      save(
        new Blob(["Start: " + r.start + " s\nEnd: " + r.end + " s\n"], { type: "text/plain" }),
        "take.txt",
      );
    }),
  );
  const exportVideo = button(
    "Save video",
    () =>
      ctx.run(async (job) => {
        video.pause();
        const blob = await recordCaptions(job, src, [], { ...range(), file });
        job.signal.throwIfAborted();
        save(blob, blob.type === "video/mp4" ? "take.mp4" : "take.webm");
      }),
    true,
  );
  tag(preview, "vision.takes_preview");
  tag(txt, "vision.takes_save_txt");
  tag(exportVideo, "vision.takes_save_video");
  const trim = el("div", "visual-trim");
  trim.append(...fields);
  ctx.show(
    video,
    ranges.length
      ? options
      : note("No take found. Set a range below. For automatic cuts, hold a thumbs-up after each take."),
    trim,
    line(preview, exportVideo),
    line(txt),
  );
}
export async function runVisual(ctx, file) {
  const id = ctx.tool.id;
  ctx.signal.throwIfAborted();
  if (id === "charts") return charts(ctx, file);
  if (id === "takes") return takes(ctx, file);
  const photo = await raster(file, id !== "grab");
  ctx.cleanup(() => {
    photo.width = 0;
  });
  ctx.signal.throwIfAborted();
  if (id === "grab") return grab(ctx, photo);
  const values = await session(ctx, (infer) => infer(photo));
  ctx.signal.throwIfAborted();
  return (id === "attention" ? attention : board)(ctx, photo, values);
}
