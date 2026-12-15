import { el, line, button, save, select } from "./controls.js";
import { raster, png, readPDF } from "./local-vision.js";
import { recordCaptions } from "./video.js";
import { visualWorker, sources } from "./visual-model.js";
import { corners, rectify } from "./board.js";

const note = (text) => el("span", "note", text);
const clamp = (v) => Math.max(0, Math.min(1, v));
const LE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const CHART_KINDS = { 1: "Figure", 8: "Table", 18: "Chart" };
function surface(w, h) {
  const c = el("canvas", "visual-photo");
  c.width = w;
  c.height = h;
  return c;
}
async function session(ctx, work) {
  const {
    signal,
    tool: { id },
  } = ctx;
  signal.throwIfAborted();
  const url = URL.createObjectURL(
    new Blob(["(" + visualWorker.toString() + ")()"], { type: "text/javascript" }),
  );
  let w;
  try {
    ctx.status("Preparing " + ctx.tool.model + " on this device…");
    try {
      w = new Worker(url, { type: id === "attention" || id === "whiteboard" ? "classic" : "module" });
    } catch {
      throw Error("Local processing is blocked here. Open this tool in your browser.");
    }
    return await work(async (canvas, strokes) => {
      signal.throwIfAborted();
      const image = await createImageBitmap(canvas);
      if (signal.aborted) {
        image.close();
        signal.throwIfAborted();
      }
      let timeout, abort;
      try {
        return await new Promise((resolve, reject) => {
          const fail = () =>
            reject(Error("Local model unavailable. Check your connection or try a different browser."));
          abort = () => reject(signal.reason);
          timeout = setTimeout(fail, 90000);
          signal.addEventListener("abort", abort, { once: true });
          w.onerror = fail;
          w.onmessage = ({ data }) => (data.error ? reject(Error(data.error)) : resolve(data.result));
          w.postMessage({ image, id, source: sources[id], strokes }, [image]);
        });
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener("abort", abort);
      }
    });
  } finally {
    w?.terminate();
    URL.revokeObjectURL(url);
  }
}
function saveImage(ctx, c, name = "Save PNG") {
  return button(
    name,
    () =>
      ctx.run(async (job) => {
        const blob = await png(c);
        job.signal.throwIfAborted();
        save(blob, ctx.tool.id + ".png");
      }),
    true,
  );
}
function attention(ctx, photo, values) {
  const n = values.length;
  let max = -Infinity,
    min = Infinity,
    peak = -1;
  if (n) {
    max = min = values[0];
    if (max === max) {
      peak = 0;
      for (let i = 1; i < n; i++) {
        const v = values[i];
        if (v !== v) {
          max = NaN;
          peak = -1;
          break;
        }
        if (v > max) {
          max = v;
          peak = i;
        } else if (v < min) {
          min = v;
        }
      }
    }
  }
  ctx.measure?.("attention_flat_map", 1, Number.isFinite(max) && min < max ? 0 : 1);
  const heat = surface(256, 256),
    h = heat.getContext("2d", { willReadFrequently: true }),
    map = h.createImageData(256, 256);
  const d = map.data;
  const u32 = LE && (d.byteOffset & 3) === 0 ? new Uint32Array(d.buffer, d.byteOffset, n) : null;
  if (Number.isFinite(max)) {
    if (u32) {
      u32.fill(0xff782000);
      for (let i = 0; i < n; i++) {
        const diff = values[i] - max;
        if (diff < -13.5) continue;
        const x = Math.exp(diff * 0.55);
        const p = i << 2;
        if (x >= 0.5) {
          d[p] = 255;
          d[p + 1] = 32 + 210 * (2 * x - 1);
          d[p + 2] = 0;
        } else {
          const x3 = x * 3;
          d[p] = x3 >= 1 ? 255 : 255 * x3;
          d[p + 2] = 120 * (1 - x * 2);
        }
      }
    } else {
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const diff = values[i] - max;
        if (diff < -13.5) {
          d[p] = 0;
          d[p + 1] = 32;
          d[p + 2] = 120;
          d[p + 3] = 255;
          continue;
        }
        const x = Math.exp(diff * 0.55);
        if (x >= 0.5) {
          d[p] = 255;
          d[p + 1] = 32 + 210 * (2 * x - 1);
          d[p + 2] = 0;
        } else {
          const x3 = x * 3;
          d[p] = x3 >= 1 ? 255 : 255 * x3;
          d[p + 1] = 32;
          d[p + 2] = 120 * (1 - x * 2);
        }
        d[p + 3] = 255;
      }
    }
  } else if (u32 && max !== max) {
    u32.fill(0xff000000);
  } else {
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const x = Math.exp((values[i] - max) * 0.55);
      d[p] = 255 * clamp(x * 3);
      d[p + 1] = 32 + 210 * clamp(2 * x - 1);
      d[p + 2] = 120 * (1 - clamp(x * 2));
      d[p + 3] = 255;
    }
  }
  h.putImageData(map, 0, 0);
  const result = surface(photo.width, photo.height),
    g = result.getContext("2d");
  const opacity = el("input");
  opacity.type = "range";
  opacity.value = 65;
  opacity.setAttribute("aria-label", "Heatmap strength");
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
    line(saveImage(ctx, result)),
  );
}
function point(canvas, event) {
  const r = canvas.getBoundingClientRect();
  return [clamp((event.clientX - r.left) / r.width), clamp((event.clientY - r.top) / r.height)];
}
function grab(ctx, photo) {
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
  const download = saveImage(ctx, output, "Save transparent PNG"),
    again = button("Choose another", () => show(false));
  function show(done) {
    output.classList.add("visual-grid");
    ctx.show(
      done ? output : pick,
      done ? note("Check the outline before saving.") : hint,
      done ? line(again, download) : line(button("Select here", choose, true)),
    );
    if (!done) draw();
  }
  function choose() {
    draw();
    ctx.run(async (job) => {
      const mask = await session(job, (infer) =>
        infer(photo, [{ point: [{ x, y }], brushMode: 1, isCompleted: true }]),
      );
      job.signal.throwIfAborted();
      const c = output.getContext("2d"),
        matte = surface(mask.width, mask.height),
        m = matte.getContext("2d"),
        data = m.createImageData(mask.width, mask.height);
      const alpha = mask.alpha,
        d = data.data,
        n = alpha.length;
      let count = 0;
      for (let i = 0, p = 3; i < n; i++, p += 4) {
        const v = alpha[i];
        if (v > 0.25) {
          if (v > 0.5) count++;
          d[p] = v >= 0.75 ? 255 : 255 * ((v - 0.25) * 2);
        }
      }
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
    choose();
  };
  pick.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      choose();
      return;
    }
    if (!e.key.startsWith("Arrow")) return;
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
        button(
          "Straighten",
          () =>
            ctx.run(async (job) => {
              const result = surface(1, 1);
              const tone = select("Whiteboard finish", { clean: "Soften shadows", raw: "Original color" });
              const render = () => rectify(photo, pts, result, tone.value === "clean");
              render();
              tone.onchange = render;
              job.show(result, line(tone, button("Edit corners", adjust)), line(saveImage(ctx, result)));
            }),
          true,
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
      if (num > 30) throw Error("Choose a PDF with up to 30 pages.");
      pages = num;
      const c = await raster(page, true);
      try {
        const rows = await infer(c);
        const found = [];
        const pad = Math.ceil(c.width * 0.016);
        for (let i = 0; i < rows.length; i += 6) {
          const label = rows[i],
            score = rows[i + 1],
            kind = CHART_KINDS[label];
          if (!kind || score < 0.4) continue;
          const x = rows[i + 2],
            y = rows[i + 3],
            r = rows[i + 4],
            b = rows[i + 5];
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
          if (cards.length >= 50) throw Error("More than 50 figures. Try a shorter PDF.");
          found.push([left, top, w, h]);
          const crop = surface(w, h);
          crop.getContext("2d").drawImage(c, left, top, w, h, 0, 0, w, h);
          const blob = await png(crop, true),
            name = "page-" + num + "-" + kind.toLowerCase() + "-" + (cards.length + 1) + ".png";
          bytes += blob.size;
          if (bytes > 48 * 1024 * 1024) throw Error("Large figures exceed 48 MB. Try a shorter PDF.");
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
              button("Save PNG", () => save(blob, name), true),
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
  if (!cards.length) throw Error("No figures found. Try a PDF with larger charts or tables.");
  const all = button("Save all as ZIP", () =>
    ctx.run(async (job) => {
      const { zipSync } = await import("https://cdn.jsdelivr.net/npm/fflate@0.8.2/esm/browser.js");
      const entries = Object.entries(files);
      const buffers = await Promise.all(entries.map(([, blob]) => blob.arrayBuffer()));
      job.signal.throwIfAborted();
      const contents = {};
      for (let i = 0; i < entries.length; i++) contents[entries[i][0]] = new Uint8Array(buffers[i]);
      save(new Blob([zipSync(contents, { level: 0 })], { type: "application/zip" }), "figures.zip");
    }),
  );
  ctx.show(line(note(cards.length + " found · Check each crop"), all), ...cards);
}
function waitVideo(video, event, signal, action) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(fail, 12000);
    function done() {
      clearTimeout(timer);
      video["on" + event] = video.onerror = null;
      signal.removeEventListener("abort", fail);
    }
    function fail() {
      done();
      reject(Error("Video unavailable. Try a shorter MP4."));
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
  const preview = button("Preview", () =>
    ctx.run(async (job) => {
      const r = range();
      stopAt = r.end;
      video.currentTime = r.start;
      const cancel = () => video.pause();
      job.signal.addEventListener("abort", cancel, { once: true });
      try {
        await video.play();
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
  const photo = await raster(file, id !== "grab", undefined, id === "whiteboard");
  ctx.cleanup(() => {
    photo.width = 0;
  });
  ctx.signal.throwIfAborted();
  if (id === "grab") return grab(ctx, photo);
  const values = await session(ctx, (infer) => infer(photo));
  ctx.signal.throwIfAborted();
  return (id === "attention" ? attention : board)(ctx, photo, values);
}
