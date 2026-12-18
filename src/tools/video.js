import { reportError } from "../ui/metrics.js";

// Telemetry stand-in for a failure without an Error object of its own. The
// name, fixed code and developer message are constants; never the source URL.
const failure = (name, code, message) => ({ name, code, message });
// HTMLMediaElement error codes: aborted, network, decode, source not supported.
const MEDIA_CODES = { 1: "aborted", 2: "fetch_failed", 3: "decode_failed", 4: "unsupported_format" };
export function mediaFailure(error) {
  return failure("MediaError", MEDIA_CODES[error?.code] || "decode_failed", typeof error?.message === "string" && error.message ? error.message : "Video element error");
}

// Render in real time so the original audio clock and burned captions agree.
export async function recordCaptions(ctx, src, rows, range) {
  const { signal } = ctx;
  signal.throwIfAborted();
  const video = document.createElement("video");
  let audio, destination, recorder, frame, stream, timer, fail, canvas;
  // Telemetry only: where the export is, and the first real failure seen.
  let phase = "load", reason;
  const stageOf = () => (phase === "record" ? "export" : "input_decode");
  const interrupted = new Promise((_, reject) => {
    fail = (err, stage) => {
      if (err && !reason) reason = { stage: stage || stageOf(), err };
      reject(new Error("Video export interrupted."));
    };
  });
  const cancel = () => fail();
  const hidden = () => fail(failure("AbortError", "aborted", "Tab hidden during video export"), "export");
  try {
    const mimeType = [
      "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
      "video/webm;codecs=vp8,opus",
      "video/mp4",
    ].find((m) => MediaRecorder.isTypeSupported(m));
    canvas = document.createElement("canvas");
    if (!mimeType || !canvas.captureStream) {
      phase = "record";
      throw Object.assign(new Error("Video recording unavailable."), { code: "not_supported" });
    }
    audio = new AudioContext();
    // For short takes, schedule just the selected audio against the recording
    // clock. MediaElementSource may add a long silent lead-in on WebKit.
    const selectedAudio =
      range && range.file.size <= 96 * 1024 * 1024
        ? range.file
            .arrayBuffer()
            .then((bytes) => audio.decodeAudioData(bytes))
            .catch((err) => {
              // The take still records through the video element.
              reportError("input_decode", err, { ...tool(ctx), fallback: true });
              return null;
            })
        : null;
    destination = audio.createMediaStreamDestination();
    signal.addEventListener("abort", cancel);
    // Bound startup, stalled playback and finalization without limiting clip length.
    let renderedTime = 0,
      lastTime = 0;
    timer = setInterval(() => {
      if (renderedTime === lastTime) fail(failure("Error", "stalled", "Video " + phase + " stalled"));
      lastTime = renderedTime;
    }, 15000);
    video.playsInline = true;
    video.preload = "auto";
    video.onerror = () => fail(mediaFailure(video.error));
    const loaded = new Promise((resolve) => {
      video.onloadeddata = resolve;
      video.src = src;
      if (video.readyState >= 2) resolve();
    });
    const [, , buffer] = await Promise.race([
      interrupted,
      Promise.all([audio.resume(), loaded, selectedAudio]),
    ]);
    const source = buffer ? audio.createBufferSource() : audio.createMediaElementSource(video);
    if (buffer) {
      video.muted = true;
      source.buffer = buffer;
    }
    source.connect(destination);
    signal.throwIfAborted();
    if (!video.videoWidth) throw Object.assign(new Error("No video track found."), { code: "unsupported_format" });
    // A zero height would size the canvas from Infinity or NaN.
    if (!video.videoHeight) throw Object.assign(new Error("Video has no picture height."), { code: "bad_format" });
    let clipped = false;
    if (range) document.addEventListener("visibilitychange", hidden);
    if (range?.start) {
      phase = "seek";
      await Promise.race([
        interrupted,
        new Promise((resolve) => {
          video.onseeked = resolve;
          video.currentTime = range.start;
        }),
      ]);
    }
    const ratio = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight));
    const w = (canvas.width = 2 * Math.round((video.videoWidth * ratio) / 2)),
      h = (canvas.height = 2 * Math.round((video.videoHeight * ratio) / 2));
    const g = canvas.getContext("2d"),
      font = Math.max(14, Math.round(Math.min(w, h) * 0.061));
    g.font = "bold " + font + "px sans-serif";
    g.textAlign = "center";
    const ordered = rows.every((row, i) => !i || rows[i - 1].start <= row.start);
    let index = 0,
      lastText,
      layout;
    function captionAt(time) {
      if (!ordered) return rows.find((row) => row.start <= time && row.end > time)?.text;
      if (time < renderedTime) index = 0;
      while (index < rows.length && rows[index].end <= time) index++;
      const row = rows[index];
      return row?.start <= time ? row.text : undefined;
    }
    function paint() {
      g.drawImage(video, 0, 0, w, h);
      const time = video.currentTime;
      const text = captionAt(time);
      if (text && text !== lastText) {
        lastText = text;
        const lines = [""];
        for (const word of text.split(" ")) {
          const joined = (lines.at(-1) + " " + word).trim();
          if (lines.at(-1) && g.measureText(joined).width > w * 0.86) lines.push(word);
          else lines[lines.length - 1] = joined;
        }
        layout = lines.map((line, i) => {
          const y = h * 0.87 - (lines.length - 1 - i) * font * 1.35,
            width = Math.min(w * 0.86, g.measureText(line).width) + font * 0.65;
          return { line, y, width };
        });
      }
      if (text) {
        for (const { line, y, width } of layout) {
          g.fillStyle = "#000c";
          g.fillRect((w - width) / 2, y - font, width, font * 1.3);
          g.fillStyle = "white";
          g.fillText(line, w / 2, y, w * 0.86);
        }
      }
      renderedTime = time;
      ctx.status(
        "Rendering video · Keep this tab open",
        range ? (time - range.start) / (range.end - range.start) : renderedTime / video.duration,
      );
    }
    function draw() {
      try {
        if (range && (video.currentTime >= range.end || video.ended) && recorder.state !== "inactive") {
          clipped = true;
          video.pause();
          recorder.stop();
          return;
        }
        paint();
        frame = requestAnimationFrame(draw);
      } catch (err) {
        fail(err, "export");
      }
    }
    // WebKit may spend a second or more starting the decoder. Recording that
    // delay adds silence and a frozen frame to the front of a short take.
    phase = "start";
    if (range) {
      paint();
      // A resolved play() can still precede the first decoded frame.
      await Promise.race([video.play(), interrupted]);
      await Promise.race([
        interrupted,
        new Promise((resolve) => {
          const started = () => {
            if (video.currentTime > range.start || video.ended) resolve();
            else frame = requestAnimationFrame(started);
          };
          started();
        }),
      ]);
      signal.throwIfAborted();
    }
    phase = "record";
    stream = canvas.captureStream(30);
    stream.addTrack(destination.stream.getAudioTracks()[0]);
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 5000000 });
    const parts = [];
    const stopped = new Promise((resolve) => {
      recorder.ondataavailable = (e) => {
        if (e.data.size) parts.push(e.data);
      };
      recorder.onerror = (event) => fail(event?.error || failure("ErrorEvent", "encode_failed", "MediaRecorder error"));
      recorder.onstop = () =>
        (clipped || video.ended) && parts.length
          ? resolve()
          : fail(failure("Error", parts.length ? "truncated" : "encode_failed", parts.length ? "Recording stopped early" : "Recording produced no data"));
      video.onended = () => {
        try {
          recorder.stop();
        } catch (err) {
          fail(err);
        }
      };
    });
    recorder.start(1000);
    if (buffer) source.start(0, range.start, range.end - range.start);
    draw();
    if (!range) video.play().catch((err) => fail(err));
    await Promise.race([interrupted, stopped]);
    signal.throwIfAborted();
    return new Blob(parts, { type: mimeType.split(";")[0] });
  } catch (cause) {
    signal.throwIfAborted();
    // Report the original failure before it becomes a general message.
    reportError(reason?.stage ?? stageOf(), reason?.err ?? cause, tool(ctx));
    throw new Error(
      range
        ? "Video export unavailable here. Save your timings or try a different browser."
        : "Could not create video here. Save SRT or VTT subtitles instead.",
      { cause },
    );
  } finally {
    signal.removeEventListener("abort", cancel);
    if (range) document.removeEventListener("visibilitychange", hidden);
    clearInterval(timer);
    if (frame != null) cancelAnimationFrame(frame);
    if (recorder) {
      recorder.ondataavailable = recorder.onerror = recorder.onstop = null;
      try {
        if (recorder.state !== "inactive") recorder.stop();
      } catch {}
    }
    stream?.getVideoTracks().forEach((t) => t.stop());
    // Free the frame buffer, up to 1920 pixels a side, now rather than at collection.
    if (canvas) canvas.width = canvas.height = 0;
    destination?.stream.getTracks().forEach((t) => t.stop());
    try {
      audio?.close().catch(() => {});
    } catch {}
    video.onloadeddata = video.onended = video.onerror = null;
    video.pause();
    video.removeAttribute("src");
    video.load();
  }
}

function tool(ctx) {
  const id = ctx?.tool?.id;
  return typeof id === "string" ? { tool: id } : {};
}
