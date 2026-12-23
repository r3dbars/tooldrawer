// Shows the vertical video before it exists. One <video> plays the original with
// its sound, and each frame is painted through the same paintFrame() the saved
// file uses. "Show framing" paints the wide picture with the crop drawn on it.
import { button } from "../controls.js";
import { createScratch, guideTransform, paintFrame, paintGuide } from "./compositor.js";

// Firefox reports currentTime as a frame's time, and WebKit has been seen far
// off after an edit list, so a frame's own time is only believed within TRUST.
const TRUST = 0.25, TAP = 44, SLOP = 6, WIDEST = 720, TALLEST = 1280;
const mid = box => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 });

/** The time to frame for: the frame's own while playing, the asked-for time on a still. */
export const frameTime = (mediaTime, currentTime, playing) =>
  playing && Number.isFinite(mediaTime) && Math.abs(mediaTime - currentTime) <= TRUST ? mediaTime : currentTime;

/** Where a person is, by position only. `faces` runs left to right. Never a name. */
export function placeName(i, n) {
  if (n < 2) return "";
  if (i === 0) return "on the left";
  if (i === n - 1) return "on the right";
  return n === 3 ? "in the middle" : `number ${i + 1} from the left`;
}
export const pickLabel = (i, n) => n < 2 ? "Follow this person" : "Follow the person " + placeName(i, n);

/** The face at a point, all in the same pixels. Small faces grow to TAP. The nearest center wins. */
export function faceAt(faces, x, y, least = TAP) {
  let best = null, near = Infinity;
  for (const face of faces) {
    const { box } = face, c = mid(box);
    if (Math.abs(x - c.x) > Math.max(box.w, least) / 2 || Math.abs(y - c.y) > Math.max(box.h, least) / 2) continue;
    const far = Math.hypot(x - c.x, y - c.y);
    if (far < near) { near = far; best = face; }
  }
  return best;
}

/**
 * planAt(t) is cameraAt for the current plan and facesAt(t) lists faces left to right.
 * `faceButtonsHost` lies exactly over `guide`. onDragStart(t, panel) may return false to
 * refuse. onDrag(shift) is how far the gold box moved, in box widths, right positive.
 */
export function createReframePlayer({ video, output, guide, faceButtonsHost, planAt, facesAt, activePanel = () => 0, onTime = () => {}, onState = () => {},
  onError = () => {}, onPickFace = () => {}, onSelectPanel = () => {}, onDragStart = () => {}, onDrag = () => {}, onDragEnd = () => {} }) {
  const life = new AbortController(), scratch = createScratch(), buttons = [];
  const main = output.getContext("2d", { alpha: false }), wide = guide.getContext("2d", { alpha: false });
  const byFrame = typeof video.requestVideoFrameCallback === "function";
  // `want` is the newest seek while an older one is still on its way.
  let wanted = false, failed = false, want = null, frame = 0, painted = -1, turn = 0, shown = [], drag = null, moved = false;
  let hoveredIdx = -1, focusedIdx = -1, hoverSource = null;
  // Set when the browser would play this file the wrong way round. Then every
  // picture comes from the decoder, one at a time, and playing is off.
  let stills = null, still = null, at = 0, asking = false;
  const on = (node, type, act, options) => node.addEventListener(type, act, { signal: life.signal, ...options });
  const time = () => stills ? at : want ?? video.currentTime;
  const length = () => Number.isFinite(video.duration) ? video.duration : 0;
  const hoveredTrack = () => {
    const idx = hoverSource === "focus" ? (focusedIdx >= 0 ? focusedIdx : hoveredIdx) : (hoveredIdx >= 0 ? hoveredIdx : focusedIdx);
    return idx >= 0 && idx < shown.length ? shown[idx].trackId : null;
  };
  const setDraggingClass = active => { guide.parentElement?.classList?.toggle("dragging", active); };

  // CSS size times the screen's density, within reason. Zero while hidden.
  function fit(canvas) {
    const box = canvas.getBoundingClientRect(), k = Math.min(globalThis.devicePixelRatio || 1, 2);
    if (!box.width || !box.height) return false;
    const less = Math.min(1, canvas === output ? Math.min(WIDEST / (box.width * k), TALLEST / (box.height * k)) : TALLEST / (box.width * k));
    const w = Math.max(2, Math.round(box.width * k * less)), h = Math.max(2, Math.round(box.height * k * less));
    // Setting a size clears the canvas, even to the same size.
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    return true;
  }
  function paint(t) {
    if (life.signal.aborted) return;
    const source = stills ? still : video;
    if (!source || !stills && (video.readyState < 2 || !video.videoWidth)) return;
    const cam = planAt(t);
    if (!cam) return;
    if (fit(output)) paintFrame(main, source, cam, output.width, output.height, scratch);
    if (fit(guide)) {
      shown = facesAt(t);
      if (hoveredIdx >= shown.length) hoveredIdx = -1;
      if (focusedIdx >= shown.length) focusedIdx = -1;
      const { targets = [] } = cam.segment ?? {};
      paintGuide(wide, source, cam, shown, guide.width, guide.height, {
        selectedTrackIds: targets,
        activePanel: activePanel(),
        hoveredTrackId: hoveredTrack(),
        dragging: !!drag?.live,
        draggingPanel: drag?.live ? drag.panel : -1,
        showFaceLabels: true,
      });
      place(cam, targets);
    } else {
      hoveredIdx = focusedIdx = -1;
    }
  }
  // Real buttons, so the faces can be reached and read without seeing the canvas.
  // One button per position, kept between frames, so focus stays put.
  function place(cam, targets) {
    shown.forEach(({ box }, i) => {
      const node = buttons[i] ??= faceButton(i), c = mid(box), label = pickLabel(i, shown.length);
      if (node.getAttribute("aria-label") !== label) node.setAttribute("aria-label", label);
      node.setAttribute("aria-pressed", targets.includes(shown[i].trackId));
      Object.assign(node.style, { left: 100 * c.x / cam.width + "%", top: 100 * c.y / cam.height + "%", width: 100 * box.w / cam.width + "%", height: 100 * box.h / cam.height + "%" });
    });
    buttons.forEach((node, i) => { node.hidden = i >= shown.length; });
  }
  function faceButton(i) {
    const node = button("", null);
    node.className = "rf-face";
    on(node, "click", event => {
      event.stopPropagation();
      if (moved && event.detail) return;
      // A key press has no point. A tap on two overlapping faces takes the nearer one.
      const face = event.detail ? hit(event) ?? shown[i] : shown[i];
      if (face) onPickFace(face.trackId, time());
    });
    on(node, "pointerenter", () => {
      if (hoveredIdx === i && hoverSource === "pointer") return;
      hoveredIdx = i;
      hoverSource = "pointer";
      redraw();
    });
    on(node, "pointerleave", () => {
      if (hoveredIdx !== i) return;
      hoveredIdx = -1;
      redraw();
    });
    on(node, "focus", () => {
      if (focusedIdx === i && hoverSource === "focus") return;
      focusedIdx = i;
      hoverSource = "focus";
      redraw();
    });
    on(node, "blur", () => {
      if (focusedIdx !== i) return;
      focusedIdx = -1;
      redraw();
    });
    faceButtonsHost.append(node);
    return node;
  }
  function tell() { onTime({ time: time(), duration: length(), playing: wanted }); }
  function redraw() {
    if (stills) return void ask();
    painted = video.currentTime;
    paint(video.currentTime);
  }

  // ---- The clock ----
  function next() {
    if (life.signal.aborted) return;
    if (byFrame) return void (frame = video.requestVideoFrameCallback(arrived));
    if (wanted) frame = requestAnimationFrame(tick);
  }
  function arrived(_, { mediaTime } = {}) {
    next();
    if (stills) return;
    painted = video.currentTime;
    paint(frameTime(mediaTime, video.currentTime, wanted));
    tell();
  }
  function tick() {
    next();
    if (video.currentTime === painted) return;
    redraw();
    tell();
  }
  function stopped() {
    turn++;
    wanted = false;
    if (!byFrame) globalThis.cancelAnimationFrame?.(frame);
    video.pause();
    onState(false);
  }
  function seek(seconds) {
    if (!Number.isFinite(seconds)) return;
    // Just short of the end, where there is always a picture.
    const to = Math.max(0, length() ? Math.min(seconds, length() - 0.001) : seconds);
    if (stills) at = to;
    // Only the newest target matters while a slider is moving.
    else if (video.seeking) want = to;
    else video.currentTime = to;
    if (stills) ask();
    tell();
  }
  // One decoded picture at a time. A newer request waits for the one under way.
  async function ask() {
    if (asking) return;
    asking = true;
    try {
      let t;
      do {
        t = at;
        if (still?.at === t) continue;
        const sample = await stills(t);
        if (life.signal.aborted) { sample?.close(); break; }
        if (sample) {
          still?.close();
          still = Object.assign(sample, { at: t });
        }
      } while (t !== at);
    } catch (error) {
      if (!life.signal.aborted && !failed) { failed = true; onError(error); }
    } finally { asking = false; }
    paint(at);
  }

  on(video, "seeked", () => {
    if (want !== null) {
      const to = want;
      want = null;
      if (Math.abs(to - video.currentTime) > 1e-3) {
        video.currentTime = to;
        return;
      }
    }
    redraw();
    tell();
  });
  on(video, "loadeddata", () => { redraw(); tell(); });
  on(video, "durationchange", tell);
  on(video, "ended", () => { if (wanted) stopped(); });
  // Headphones, a call or the lock screen can pause the video from outside.
  on(video, "pause", () => { if (wanted && !video.ended && video.paused) stopped(); });
  on(video, "error", () => {
    if (!video.getAttribute("src") || failed || stills) return;
    failed = true;
    if (wanted) stopped();
    onError(video.error);
  });
  on(document, "visibilitychange", () => { if (!document.hidden) redraw(); });
  const watch = typeof ResizeObserver === "function" ? new ResizeObserver(() => redraw()) : null;
  watch?.observe(output);
  watch?.observe(guide);

  // ---- The gold box ----
  const point = event => {
    const box = guide.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top, w: box.width, h: box.height };
  };
  function hit(event) {
    const cam = planAt(time()), { x, y, w, h } = point(event);
    if (!cam || !w) return null;
    const { toCanvas } = guideTransform(cam.width, cam.height, w, h);
    return faceAt(shown.map(face => ({ trackId: face.trackId, box: toCanvas(face.box) })), x, y);
  }
  on(faceButtonsHost, "pointerdown", event => {
    if (event.button || drag) return;
    moved = false;
    const cam = planAt(time()), { x, y, w, h } = point(event);
    if (!cam || !w) return;
    const map = guideTransform(cam.width, cam.height, w, h), from = map.toSource(x, y);
    // Split crops can overlap. Take the one whose middle is nearer.
    let panel = -1, near = Infinity;
    cam.views.forEach(({ kind, src }, i) => {
      const far = Math.abs(from.x - src.x - src.w / 2);
      if (kind === "crop" && from.x >= src.x && from.x <= src.x + src.w && from.y >= src.y && from.y <= src.y + src.h && far < near) { near = far; panel = i; }
    });
    if (panel >= 0) drag = { id: event.pointerId, x, panel, box: cam.views[panel].src.w * map.scale, live: false, fromFace: !!event.target?.closest?.(".rf-face") };
  });
  on(faceButtonsHost, "pointermove", event => {
    if (event.pointerId !== drag?.id) return;
    const by = point(event).x - drag.x;
    if (!drag.live) {
      if (Math.abs(by) < SLOP) return;
      if (wanted) stopped();
      if (onDragStart(time(), drag.panel) === false) return void (drag = null);
      drag.live = moved = true;
      setDraggingClass(true);
      // Keeps the drag when the pointer leaves the picture.
      try { faceButtonsHost.setPointerCapture(event.pointerId); } catch {}
      redraw();
    }
    onDrag(by / drag.box);
  });
  const drop = cancelled => event => {
    if (event.pointerId !== drag?.id) return;
    const { live, panel, fromFace } = drag;
    drag = null;
    setDraggingClass(false);
    if (live) {
      onDragEnd(cancelled);
      redraw();
    } else if (!cancelled && !fromFace && !event.target?.closest?.(".rf-face") && panel >= 0) {
      const cam = planAt(time());
      if (cam?.layout === "split") {
        onSelectPanel(panel);
        redraw();
      }
    }
  };
  on(faceButtonsHost, "pointerup", drop(false));
  // The page took the touch for a scroll, so nothing was meant.
  on(faceButtonsHost, "pointercancel", drop(true));
  on(document, "keydown", event => {
    if (event.key !== "Escape" || !drag?.live) return;
    event.preventDefault();
    drag = null;
    setDraggingClass(false);
    onDragEnd(true);
    redraw();
  });

  if (byFrame) next();
  return {
    get playing() { return wanted; },
    get time() { return time(); },
    get duration() { return length(); },
    load(url) {
      wanted = failed = false;
      want = null;
      if (url) video.src = url;
      else video.removeAttribute("src");
      video.load();
    },
    // Rejects when the browser refuses, for example until someone has tapped.
    async play() {
      if (failed || stills) return;
      if (length() && time() >= length() - 0.05) seek(0);
      const mine = ++turn;
      wanted = true;
      onState(true);
      try {
        await video.play();
        if (mine === turn && !byFrame) next();
      } catch (error) {
        // A pause or a second press already took over.
        if (mine !== turn) return;
        stopped();
        if (error?.name !== "AbortError") throw error;
      }
    },
    pause: stopped,
    seek, redraw,
    speed(rate) { video.playbackRate = video.defaultPlaybackRate = rate; },
    framing(open) {
      if (!open) hoveredIdx = focusedIdx = -1;
      redraw();
    },
    /** Paint decoded pictures from getSample(seconds) instead of the <video>. */
    stills(getSample) {
      stopped();
      at = video.currentTime;
      stills = getSample;
      ask();
    },
    // Lets go of the file, the pictures and every listener. The page revokes the address.
    dispose() {
      life.abort();
      watch?.disconnect();
      if (byFrame) video.cancelVideoFrameCallback?.(frame);
      else globalThis.cancelAnimationFrame?.(frame);
      wanted = false;
      drag = null;
      hoveredIdx = focusedIdx = -1;
      setDraggingClass(false);
      video.pause();
      video.removeAttribute("src");
      video.load();
      still?.close();
      still = null;
      buttons.splice(0).forEach(node => node.remove());
      for (const canvas of [output, guide]) canvas.width = canvas.height = 0;
    },
  };
}
