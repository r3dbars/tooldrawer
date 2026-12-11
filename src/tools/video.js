// Render in real time so the original audio clock and burned captions agree.
export async function recordCaptions(ctx, src, rows) {
  const video = document.createElement("video");
  video.playsInline = true;
  video.src = src;
  video.preload = "auto";
  const audio = new AudioContext();
  const destination = audio.createMediaStreamDestination();
  audio.createMediaElementSource(video).connect(destination);
  let recorder, frame, stream;
  try {
    await audio.resume();
    await new Promise((resolve, reject) => {
      video.onloadeddata = resolve;
      video.onerror = () => reject(new Error("Could not decode video. Save subtitles instead."));
      if (video.readyState >= 2) resolve();
    });
    ctx.signal.throwIfAborted();
    if (!video.videoWidth) throw new Error("No video track found.");
    const canvas = document.createElement("canvas");
    const ratio = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight));
    const w = (canvas.width = 2 * Math.round((video.videoWidth * ratio) / 2)),
      h = (canvas.height = 2 * Math.round((video.videoHeight * ratio) / 2));
    const g = canvas.getContext("2d"),
      font = Math.max(14, Math.round(Math.min(w, h) * 0.061));
    function draw() {
      g.drawImage(video, 0, 0, w, h);
      const current = rows.find((row) => row.start <= video.currentTime && row.end > video.currentTime);
      if (current?.text) {
        g.font = "bold " + font + "px sans-serif";
        g.textAlign = "center";
        const lines = [""];
        for (const word of current.text.split(" ")) {
          const joined = (lines.at(-1) + " " + word).trim();
          if (lines.at(-1) && g.measureText(joined).width > w * 0.86) lines.push(word);
          else lines[lines.length - 1] = joined;
        }
        lines.forEach((line, i) => {
          const y = h * 0.87 - (lines.length - 1 - i) * font * 1.35,
            width = Math.min(w * 0.86, g.measureText(line).width) + font * 0.65;
          g.fillStyle = "#000c";
          g.fillRect((w - width) / 2, y - font, width, font * 1.3);
          g.fillStyle = "white";
          g.fillText(line, w / 2, y, w * 0.86);
        });
      }
      if (!ctx.signal.aborted)
        ctx.status("Rendering video · Keep this tab open", video.currentTime / video.duration);
      frame = requestAnimationFrame(draw);
    }
    stream = canvas.captureStream(30);
    stream.addTrack(destination.stream.getAudioTracks()[0]);
    const mimeType = [
      "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
      "video/webm;codecs=vp8,opus",
      "video/mp4",
    ].find((m) => MediaRecorder.isTypeSupported(m));
    if (!mimeType) throw new Error("Video export unavailable. Save the subtitles instead.");
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 5000000 });
    const parts = [];
    return await new Promise((resolve, reject) => {
      ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason), { once: true });
      recorder.ondataavailable = (e) => {
        if (e.data.size) parts.push(e.data);
      };
      recorder.onerror = () => reject(new Error("Could not encode video. Try a shorter clip."));
      recorder.onstop = () =>
        parts.length
          ? resolve(new Blob(parts, { type: mimeType.split(";")[0] }))
          : reject(new Error("No video recorded."));
      video.onended = () => recorder.stop();
      video.onerror = () => reject(new Error("The video could not finish playing."));
      recorder.start(1000);
      draw();
      video.play().catch(reject);
    });
  } finally {
    cancelAnimationFrame(frame);
    video.pause();
    if (recorder?.state === "recording") recorder.stop();
    stream?.getTracks().forEach((t) => t.stop());
    await audio.close();
  }
}
