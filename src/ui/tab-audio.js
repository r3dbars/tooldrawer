import { control, metric, reportError } from "./metrics.js";

function timeoutError(message) {
  try { return new DOMException(message, "TimeoutError"); }
  catch { return Object.assign(new Error(message), { name: "TimeoutError" }); }
}

// Standalone only. The chat iframe never asks for screen capture.
// getDisplayMedia always requires video. Only a browser tab with audio is
// accepted, and the screen track is stopped before the recorder is created.
export function mountTabAudio({ form, importer, canStart, lock, ready, announce, videoUrl }) {
  const box = document.createElement("div");
  box.className = "tab-audio";
  box.innerHTML = `
    <details class="tab-guide">
      <summary>Record tab audio instead</summary>
      <small><a data-td-control="extras.tab_open_video" target="_blank" rel="noopener noreferrer">Open video on YouTube ↗</a>
      Choose the video tab and turn on <b>Share tab audio</b>. Play the part you want, then stop sharing.</small>
      <button type="button" class="hw-btn" id="yt-share" data-td-control="extras.tab_choose">Choose tab</button>
      <small>Only tab audio is recorded. It stays on this device. English, up to 30 minutes. First use downloads a 50 MB model.</small>
    </details>
    <div class="tab-live" hidden>
      <strong role="status"></strong>
      <span role="timer"></span>
      <small>Play the video in the shared tab. Only what plays while recording will be transcribed.</small>
      <button type="button" class="hw-btn" id="yt-finish" data-td-control="extras.tab_finish">Stop &amp; transcribe</button>
      <button type="button" class="ghost" id="yt-discard" data-td-control="extras.tab_discard">Discard</button>
    </div>
    <small role="alert" hidden></small>`;
  importer.after(box);
  const $ = selector => box.querySelector(selector);
  const start = $("#yt-share"), error = $('[role="alert"]'), time = $('[role="timer"]');
  const finish = $("#yt-finish"), discard = $("#yt-discard");
  const guide = $(".tab-guide"), live = $(".tab-live"), open = $("a");
  const heading = $('[role="status"]');
  let active;
  // A summary is not a button, so record the person's own toggle here. The
  // click fires before the details element changes state.
  $("summary").onclick = () => control("extras.tab_guide", { on: !guide.open });

  function release(take) {
    clearInterval(take.timer);
    clearTimeout(take.timeout);
    take.stream?.getTracks().forEach(track => track.stop());
  }

  function reset(take, reason = "", outcome) {
    if (active !== take) return;
    active = null;
    if (outcome) metric("action_taken", outcome);
    if (take.recorder?.state === "recording") take.recorder.stop();
    release(take);
    error.textContent = reason;
    error.hidden = !reason;
    guide.hidden = false;
    live.hidden = true;
    form.classList.remove("sharing-tab");
    lock(false);
  }

  function cancel() {
    if (active) reset(active);
  }

  function stop(take) {
    if (active !== take || take.finishing || !take.recorder) return;
    take.finishing = true;
    heading.textContent = "Finishing audio…";
    finish.disabled = true;
    if (take.recorder.state === "recording") take.recorder.stop();
    release(take);
    take.timeout = setTimeout(() => {
      if (active === take) reportError("record", timeoutError("Tab recording did not finish"));
      reset(take, "Couldn’t finish the recording. Please try again.", "tab_failed");
    }, 10000);
  }

  discard.onclick = () => {
    cancel();
    announce("Cancelled");
    start.focus();
  };
  finish.onclick = () => { if (active) stop(active); };
  start.onclick = async () => {
    if (active || !canStart()) return;
    const take = active = {};
    metric("action_taken", "tab_request");
    error.hidden = true;
    guide.hidden = true;
    live.hidden = false;
    form.classList.add("sharing-tab");
    heading.textContent = "Choose a tab with audio";
    time.textContent = "";
    finish.hidden = true;
    discard.textContent = "Cancel";
    lock(true);
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: "browser" }, audio: { suppressLocalAudioPlayback: false },
        selfBrowserSurface: "exclude", surfaceSwitching: "exclude",
        systemAudio: "exclude", monitorTypeSurfaces: "exclude",
      });
      take.stream = stream;
      if (active !== take) return release(take);
      const screen = stream.getVideoTracks()[0];
      if (screen?.getSettings().displaySurface !== "browser")
        return reset(take, "Choose a browser tab instead of a window or screen.", "tab_failed");
      screen.stop();
      const [audio] = stream.getAudioTracks();
      if (!audio || audio.readyState === "ended")
        return reset(take, "No tab audio shared. Choose the tab again and enable Share tab audio.", "tab_missing_audio");

      const chunks = [];
      const recorder = take.recorder = new MediaRecorder(new MediaStream([audio]));
      audio.onended = () => stop(take);
      recorder.ondataavailable = event => {
        if (active === take && event.data.size) chunks.push(event.data);
      };
      recorder.onerror = event => {
        if (active === take) reportError("record", event?.error ?? event);
        reset(take, "Couldn’t record this tab. Try another tab or paste a transcript.", "tab_failed");
      };
      recorder.onstop = () => {
        if (active !== take) return;
        if (!chunks.length) return reset(take, "No audio recorded. Play the video and try again.", "tab_failed");
        const blob = new Blob(chunks, { type: chunks[0].type });
        reset(take);
        ready(blob, "tab-audio.webm", "tab");
      };
      recorder.start(5000);
      metric("action_taken", "tab_started");
      take.timeout = setTimeout(() => stop(take), 1800000);
      heading.textContent = "Recording tab audio";
      finish.hidden = finish.disabled = false;
      discard.textContent = "Discard";
      const began = performance.now();
      const tick = () => {
        const elapsed = Math.floor((performance.now() - began) / 1000);
        time.textContent = Math.floor(elapsed / 60) + ":" + String(elapsed % 60).padStart(2, "0");
      };
      take.timer = setInterval(tick, 1000);
      tick();
    } catch (err) {
      // Keep the real name (NotAllowedError, NotFoundError, NotReadableError,
      // NotSupportedError, TypeError) before it becomes one of two messages.
      if (active === take) reportError("record", err);
      const denied = err?.name === "NotAllowedError";
      reset(
        take,
        denied ? "Nothing was shared. Choose a tab when you’re ready."
          : "Tab audio is unavailable here. Try desktop Chrome or Edge, or paste the transcript.",
        denied ? "tab_denied" : "tab_failed",
      );
    }
  };

  return {
    cancel,
    // Remove dead air while the user switches tabs. Leave a short margin
    // around the sound so quiet consonants at either end survive.
    trim(samples, rate) {
      const len = samples.length;
      let first = -1;
      for (let i = 0; i < len; i++) {
        const v = samples[i];
        if (v > 0.0005 || v < -0.0005) { first = i; break; }
      }
      if (first === -1) return null;
      let last = len - 1;
      while (last > first) {
        const v = samples[last];
        if (v > 0.0005 || v < -0.0005) break;
        last--;
      }
      const pad = Math.round(0.12 * rate);
      return samples.subarray(Math.max(0, first - pad), last + pad + 1);
    },
    update(id, disabled) {
      if (start.disabled !== disabled) start.disabled = disabled;
      if (disabled && !active && guide.open) guide.open = false;
      const hideOpen = !id;
      if (open.hidden !== hideOpen) open.hidden = hideOpen;
      if (id) open.href = videoUrl(id);
      else open.removeAttribute("href");
    },
  };
}
