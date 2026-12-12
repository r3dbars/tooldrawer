// Render in real time so the original audio clock and burned captions agree.
export async function recordCaptions(ctx, src, rows, range) {
  const { signal } = ctx;
  signal.throwIfAborted();
  const video = document.createElement("video");
  let audio, destination, recorder, frame, stream, timer, fail;
  const interrupted = new Promise((_, reject) => {
    fail = () => reject(new Error("Video export interrupted."));
  });
  try {
    const mimeType = [
      "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
      "video/webm;codecs=vp8,opus",
      "video/mp4",
    ].find((m) => MediaRecorder.isTypeSupported(m));
    const canvas = document.createElement("canvas");
    if (!mimeType || !canvas.captureStream) throw new Error("Video recording unavailable.");
    audio = new AudioContext();
    // For short takes, schedule just the selected audio against the recording
    // clock. MediaElementSource may add a long silent lead-in on WebKit.
    const selectedAudio =
      range && range.file.size <= 96 * 1024 * 1024
        ? range.file
            .arrayBuffer()
            .then((bytes) => audio.decodeAudioData(bytes))
            .catch(() => null)
        : null;
    destination = audio.createMediaStreamDestination();
    signal.addEventListener("abort", fail);
    // Bound startup, stalled playback and finalization without limiting clip length.
    let renderedTime = 0,
      lastTime = 0;
    timer = setInterval(() => {
      if (renderedTime === lastTime) fail();
      lastTime = renderedTime;
    }, 15000);
    video.playsInline = true;
    video.preload = "auto";
    video.onerror = fail;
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
    if (!video.videoWidth) throw new Error("No video track found.");
    let clipped = false;
    if (range) document.addEventListener("visibilitychange", fail);
    if (range?.start) {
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
      } catch {
        fail();
      }
    }
    // WebKit may spend a second or more starting the decoder. Recording that
    // delay adds silence and a frozen frame to the front of a short take.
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
    stream = canvas.captureStream(30);
    stream.addTrack(destination.stream.getAudioTracks()[0]);
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 5000000 });
    const parts = [];
    const stopped = new Promise((resolve) => {
      recorder.ondataavailable = (e) => {
        if (e.data.size) parts.push(e.data);
      };
      recorder.onerror = fail;
      recorder.onstop = () => ((clipped || video.ended) && parts.length ? resolve() : fail());
      video.onended = () => {
        try {
          recorder.stop();
        } catch {
          fail();
        }
      };
    });
    recorder.start(1000);
    if (buffer) source.start(0, range.start, range.end - range.start);
    draw();
    if (!range) video.play().catch(fail);
    await Promise.race([interrupted, stopped]);
    signal.throwIfAborted();
    return new Blob(parts, { type: mimeType.split(";")[0] });
  } catch (cause) {
    signal.throwIfAborted();
    throw new Error(
      range
        ? "Video export unavailable here. Save your timings or try a different browser."
        : "Could not create video here. Save SRT or VTT subtitles instead.",
      { cause },
    );
  } finally {
    signal.removeEventListener("abort", fail);
    if (range) document.removeEventListener("visibilitychange", fail);
    clearInterval(timer);
    if (frame != null) cancelAnimationFrame(frame);
    if (recorder) {
      recorder.ondataavailable = recorder.onerror = recorder.onstop = null;
      try {
        if (recorder.state !== "inactive") recorder.stop();
      } catch {}
    }
    stream?.getVideoTracks().forEach((t) => t.stop());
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
