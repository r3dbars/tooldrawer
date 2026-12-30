import { glyph as icon } from "./controls.js";
import { scrollSafe } from "../../tools/controls.js";
import { control, reportError } from "../metrics.js";

import { formatTime } from "./clock.js";

export { formatTime };

export function reviewPlayer(prefix) {
  return `<div class="td-review" id="${prefix}-listen" hidden>
    <audio preload="metadata" id="${prefix}-original"></audio>
    <button type="button" class="td-listen" id="${prefix}-play" aria-label="Play recording">${icon("M7 4v16l13-8z")}${icon("M8 5v14M16 5v14","pause")}</button>
    <div class="tx-seek"><canvas width="700" height="88" aria-hidden="true"></canvas>
      <input type="range" value="0" min="0" aria-label="Recording position">
    </div>
    <span></span>
  </div>`;
}

// The owner supplies the original Blob and decoded samples separately. The
// canvas keeps just the peaks, so the decoder can release its sample buffer.
// Hosts whose CSP blocks blob: media (ChatGPT, Grok) fall back to Web Audio
// decoding on play so replay keeps working without a spurious MediaError.
// onTime hears the position each time it is shown, whichever way the sound plays.
export function bindReviewPlayer(listen, showError, elapsedTime = true, onTime) {
  const audio = listen.querySelector("audio");
  const play = listen.querySelector("button"), seek = scrollSafe(listen.querySelector("input"));
  const clock = listen.querySelector("span");
  const canvas = listen.querySelector("canvas");
  const unplayed = "#8b8d9a";
  let ctx, frame, painted;
  let blobSource = null, mediaReady = false, clearing = false, pendingSeek = null;
  let fbActive = false, fbCtx = null, fbBuffer = null, fbDecode = null, fbNode = null;
  let fbPlaying = false, fbStarting = false, fbEnded = false;
  let fbOffset = 0, fbDuration = 0, fbStartCtxTime = 0, fbRate = 1, fbGen = 0;
  let playRevision = 0;

  const AudioCtx = () => globalThis.AudioContext || globalThis.webkitAudioContext;
  const hasWebAudio = () => typeof AudioCtx() === "function";
  const isPaused = () => fbActive ? !fbPlaying : audio.paused;
  const isEnded = () => fbActive ? fbEnded : audio.ended;
  // A fixed step can leave the decoded end between two selectable positions.
  seek.step = "any";
  function clampTime(t) {
    const max = fbDuration || Number(seek.max) || 0;
    const n = Number.isFinite(t) ? t : 0;
    return max > 0 ? Math.max(0, Math.min(max, n)) : Math.max(0, n);
  }
  function currentTime() {
    if (!fbActive) return pendingSeek != null ? pendingSeek : (audio.currentTime || 0);
    if (!fbPlaying || !fbCtx) return fbOffset;
    return Math.min(fbDuration, fbOffset + Math.max(0, (fbCtx.currentTime - fbStartCtxTime) * fbRate));
  }
  function emit(type) {
    if (typeof audio.dispatchEvent === "function" && typeof Event === "function") {
      audio.dispatchEvent(new Event(type));
    } else {
      audio.dispatch?.(type);
    }
  }
  function stopFbNode() {
    if (!fbNode) return;
    const node = fbNode;
    fbNode = null;
    node.onended = null;
    try { node.stop(); } catch {}
    try { node.disconnect(); } catch {}
  }
  function startFbNode(gen) {
    const node = fbCtx.createBufferSource();
    node.buffer = fbBuffer;
    if (node.playbackRate) node.playbackRate.value = fbRate;
    node.connect(fbCtx.destination);
    fbNode = node;
    fbStartCtxTime = fbCtx.currentTime;
    const startAt = Math.min(Math.max(0, fbOffset), fbBuffer.duration);
    node.onended = () => {
      try { node.disconnect(); } catch {}
      if (fbNode !== node || !fbPlaying || gen !== fbGen) return;
      fbNode = null;
      fbPlaying = false;
      fbOffset = fbDuration;
      fbEnded = true;
      updateTime();
      emit("pause");
      emit("ended");
    };
    node.start(0, startAt);
  }
  async function decodeBlob(source, audioCtx) {
    const raw = await source.arrayBuffer();
    try {
      return await audioCtx.decodeAudioData(raw);
    } catch (err) {
      // decodeAudioData detaches raw; re-read from the Blob only for the AAC fallback.
      const fallbackBytes = await source.arrayBuffer().catch(() => null);
      const adts = fallbackBytes && await import("../../tools/wav-input.js").then(m => m.rescueAudio(fallbackBytes)).catch(() => null);
      if (!adts) throw err;
      return await audioCtx.decodeAudioData(adts);
    }
  }
  function fbPlay() {
    if (fbPlaying || fbStarting) return Promise.resolve();
    const Ctx = AudioCtx();
    if (typeof Ctx !== "function") {
      return Promise.reject(Object.assign(new Error("AudioContext unavailable"), { name: "NotSupportedError" }));
    }
    if (fbOffset >= fbDuration - 0.01) fbOffset = 0;
    fbEnded = false;
    if (fbCtx?.state === "closed") fbCtx = null;
    try {
      fbCtx ??= new Ctx();
    } catch (err) {
      return Promise.reject(err);
    }
    const ctxRef = fbCtx;
    const src = blobSource;
    const gen = ++fbGen;
    fbStarting = true;
    // Resume inside the tap gesture so Safari/iOS cards unlock playback.
    const resuming = ctxRef.state !== "running" && typeof ctxRef.resume === "function"
      ? Promise.resolve(ctxRef.resume())
      : Promise.resolve();
    const decoding = fbBuffer
      ? Promise.resolve(fbBuffer)
      : (fbDecode ??= decodeBlob(src, ctxRef).then(buf => {
          if (fbDecode === decoding) {
            fbBuffer = buf;
            if (Number.isFinite(buf.duration) && buf.duration > 0) {
              fbDuration = buf.duration;
              // The decoded recording can be shorter or longer than the initial estimate.
              if (Number(seek.max) !== fbDuration) {
                seek.max = fbDuration;
                fbOffset = clampTime(fbOffset);
                updateTime();
              }
            }
          }
          return buf;
        }, err => {
          if (fbDecode === decoding) fbDecode = null;
          throw err;
        }));
    return Promise.all([resuming, decoding]).then(() => {
      if (gen !== fbGen || !fbActive || blobSource !== src || !fbBuffer) return;
      fbStarting = false;
      fbPlaying = true;
      startFbNode(gen);
      emit("play");
    }, err => {
      if (gen !== fbGen) return;
      fbStarting = false;
      fbPlaying = false;
      syncPlayback();
      throw err;
    });
  }
  function fbPause() {
    if (!fbPlaying) {
      if (fbStarting) {
        fbGen++;
        fbStarting = false;
        syncPlayback();
      }
      return;
    }
    fbOffset = currentTime();
    fbGen++;
    stopFbNode();
    fbPlaying = false;
    updateTime();
    emit("pause");
  }
  function fbSeek(time) {
    const max = fbDuration || Number(seek.max) || 0;
    fbOffset = Math.max(0, Math.min(max, Number.isFinite(time) ? time : 0));
    fbEnded = false;
    if (fbPlaying && fbBuffer && fbCtx) {
      const gen = ++fbGen;
      stopFbNode();
      if (fbOffset >= fbBuffer.duration) {
        fbPlaying = false;
        fbOffset = fbDuration;
        fbEnded = true;
        updateTime();
        emit("pause");
        emit("ended");
        return;
      }
      startFbNode(gen);
    }
  }
  function clearElement() {
    clearing = true;
    try {
      audio.pause();
      if (audio.hasAttribute("src")) {
        if (audio.src.startsWith("blob:")) URL.revokeObjectURL(audio.src);
        audio.removeAttribute("src");
        audio.load?.();
      }
    } finally {
      clearing = false;
    }
  }
  function setNativeTime(t) {
    const target = clampTime(t);
    seek.value = target;
    if (audio.readyState === 0) {
      pendingSeek = target;
      updateTime();
      return;
    }
    try {
      audio.currentTime = target;
      pendingSeek = !mediaReady && target > 0 && Math.abs((audio.currentTime || 0) - target) > 0.25 ? target : null;
    } catch {
      pendingSeek = target;
    }
    updateTime();
  }
  function applyPendingSeek() {
    if (fbActive || pendingSeek == null || (!mediaReady && audio.readyState === 0)) return;
    const target = pendingSeek;
    pendingSeek = null;
    try {
      audio.currentTime = target;
    } catch {
      pendingSeek = target;
    }
    updateTime();
  }
  function activateFallback() {
    const target = pendingSeek != null ? pendingSeek : (Number(seek.valueAsNumber) || 0);
    pendingSeek = null;
    fbActive = true;
    fbPlaying = false;
    fbStarting = false;
    fbEnded = false;
    fbOffset = clampTime(target);
    fbBuffer = null;
    fbDecode = null;
    fbGen++;
    clearElement();
    updateTime();
  }
  function startPlayback() {
    const revision = ++playRevision;
    if (fbActive) return fbPlay();
    return audio.play().then(() => {
      if (revision === playRevision) applyPendingSeek();
    }, e => {
      // The old play() can reject after Pause or after another file loaded.
      if (revision !== playRevision) return;
      if (fbActive) return fbPlay();
      if (!mediaReady && blobSource && e?.name === "NotSupportedError" && hasWebAudio()) {
        activateFallback();
        return fbPlay();
      }
      throw e;
    });
  }
  function pausePlayback() {
    playRevision++;
    if (fbActive) fbPause();
    else audio.pause();
  }

  function waveform(pcm) {
    ctx = canvas.getContext("2d");
    if (!ctx) return;
    painted = 0;
    ctx.clearRect(0, 0, 700, 88);
    ctx.fillStyle = unplayed;
    const step = pcm.length / 70;
    const stride = Math.max(1, Math.floor(step / 400));
    for (let i = 0; i < 70; i++) {
      let peak = 0;
      for (let j = Math.floor(i * step); j < (i + 1) * step && j < pcm.length; j += stride)
        peak = Math.max(peak, Math.abs(pcm[j]));
      const h = 3 + 40 * Math.sqrt(Math.min(1, peak));
      ctx.fillRect(i * 10, 44 - h, 5, 2 * h);
    }
  }
  // Tint the cached waveform without retaining the decoded audio.
  function position() {
    seek.value = currentTime();
    if (!ctx) return;
    const max = +seek.max;
    if (!(max > 0)) return;
    const x = Math.round(canvas.width * seek.valueAsNumber / max);
    if (x === painted) return;
    ctx.globalCompositeOperation = "source-atop";
    if (x < painted) {
      ctx.fillStyle = unplayed;
      ctx.fillRect(x, 0, painted - x, canvas.height);
    }
    ctx.fillStyle = getComputedStyle(canvas).color;
    ctx.fillRect(0, 0, x, canvas.height);
    ctx.globalCompositeOperation = "source-over";
    painted = x;
  }
  function animate() {
    if (fbActive) updateTime();
    else position();
    if (!isPaused()) frame = requestAnimationFrame(animate);
  }
  play.onclick = () => {
    const paused = isPaused() && !fbStarting;
    control("documents.review_player_play", { on: paused, position_s: currentTime() });
    if (paused) startPlayback().catch(e => {
      if (e?.name !== "AbortError") {
        reportError("playback", e);
        showError("Could not play this recording.");
      }
    });
    else pausePlayback();
  };
  function syncPlayback() {
    const paused = isPaused();
    play.classList.toggle("playing", !paused);
    play.setAttribute("aria-label", paused ? "Play recording" : "Pause recording");
    cancelAnimationFrame(frame);
    if ((elapsedTime || fbActive) && !paused) animate();
  }
  audio.onplay = audio.onpause = syncPlayback;
  function updateTime() {
    position();
    const now = currentTime(), max = +seek.max;
    const elapsed = formatTime(now), total = formatTime(max);
    clock.textContent = elapsedTime ? elapsed + " / " + total : formatTime(max - now);
    seek.setAttribute("aria-valuetext", elapsed + " of " + total);
    onTime?.(now);
  }
  audio.ontimeupdate = updateTime;
  audio.onloadedmetadata = () => {
    mediaReady = true;
    applyPendingSeek();
  };
  function seekRecording() {
    if (fbActive) {
      fbSeek(seek.valueAsNumber);
      updateTime();
    } else setNativeTime(seek.valueAsNumber);
  }
  // One seek event per release or key press, with positions only.
  let gesture = null, pending = null;
  seek.oninput = () => {
    if (!gesture && pending == null) pending = currentTime();
    seekRecording();
  };
  const seeked = (from, drag) => {
    const to = seek.valueAsNumber || 0;
    control("documents.review_player_seek", {
      position_s: to, jump_s: Math.abs(to - from), direction: to >= from ? "forward" : "backward",
      drag, ...(drag && gesture ? { drag_ms: performance.now() - gesture.t } : {}),
    });
    pending = null;
  };
  seek.addEventListener("pointerdown", () => { gesture = { from: currentTime(), t: performance.now() }; });
  seek.addEventListener("pointercancel", () => { gesture = pending = null; });
  seek.addEventListener("keydown", () => { gesture = null; });
  seek.addEventListener("change", event => {
    if (!event.isTrusted) return;
    seeked(gesture ? gesture.from : pending ?? seek.valueAsNumber ?? 0, !!gesture);
    gesture = null;
  });
  // Keep horizontal arrows at five seconds regardless of the range precision.
  seek.onkeydown = event => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const from = seek.valueAsNumber || 0;
    seek.valueAsNumber += event.key === "ArrowRight" ? 5 : -5;
    seekRecording();
    if (!event.repeat) seeked(from, false);
  };
  function clearAudio() {
    playRevision++;
    fbGen++;
    stopFbNode();
    fbPlaying = false;
    fbStarting = false;
    fbEnded = false;
    fbActive = false;
    fbOffset = 0;
    fbDuration = 0;
    fbBuffer = null;
    fbDecode = null;
    blobSource = null;
    mediaReady = false;
    pendingSeek = null;
    clearElement();
    syncPlayback();
    listen.hidden = true;
  }
  audio.onerror = () => {
    if (clearing || fbActive || !audio.error || !audio.hasAttribute("src")) return;
    // Fall back to Web Audio (and its mp4AudioToAdts AAC path) when the native
    // element cannot load or decode the blob (CSP block or .mov AAC container).
    if ((!mediaReady || audio.error.code === 3) && blobSource && hasWebAudio()) {
      activateFallback();
      return;
    }
    reportError("playback", audio.error, { err_site: "review_player" });
    clearAudio();
  };

  function load(source, duration) {
    if (audio.hasAttribute("src") || fbActive || blobSource) clearAudio();
    blobSource = source instanceof Blob ? source : null;
    fbDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
    fbOffset = 0;
    fbEnded = false;
    mediaReady = false;
    pendingSeek = null;
    audio.src = URL.createObjectURL(source);
    // MediaRecorder files can lack a finite duration in their metadata.
    seek.max = fbDuration;
    updateTime();
    listen.hidden = false;
  }
  const player = {
    get paused() { return isPaused(); },
    get starting() { return fbStarting; },
    get ended() { return isEnded(); },
    get currentTime() { return currentTime(); },
    set currentTime(t) {
      if (fbActive) { fbSeek(t); updateTime(); }
      else setNativeTime(t);
    },
    get playbackRate() { return fbActive ? fbRate : audio.playbackRate; },
    set playbackRate(v) {
      const next = Number.isFinite(v) && v > 0 ? v : 1;
      if (fbActive && fbPlaying && fbCtx) {
        fbOffset = currentTime();
        fbStartCtxTime = fbCtx.currentTime;
      }
      fbRate = next;
      audio.playbackRate = next;
      if (fbNode?.playbackRate) fbNode.playbackRate.value = next;
    },
    hasAttribute(name) { return name === "src" ? (fbActive || audio.hasAttribute("src")) : audio.hasAttribute(name); },
    pause() { pausePlayback(); },
    play() { return startPlayback(); },
    addEventListener(type, fn, opts) { audio.addEventListener(type, fn, opts); },
    removeEventListener(type, fn, opts) { audio.removeEventListener(type, fn, opts); },
  };
  return { audio: player, load, waveform, clearAudio };
}
