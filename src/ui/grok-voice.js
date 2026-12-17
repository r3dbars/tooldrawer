// Grok Bot permits local JavaScript workers and data: audio, but the
// desktop card cannot navigate a nested player or compile WebAssembly.
const src = "https://tooldrawer.app__KOKORO_JS_PATH__";
const integrity = "sha256-__KOKORO_JS_HASH__";

// For a visible chat draft or an edit, get the small pinned script into the browser's
// preload cache. No weights or text are requested until the user presses Play.
let factory, hinted = false;
export function hintVoice() {
  if (hinted || factory || navigator.connection?.saveData) return;
  hinted = true;
  for (const href of [src, "https://models.tooldrawer.app", "https://cdn.jsdelivr.net"]) {
    const link = document.createElement("link");
    link.href = href;
    link.crossOrigin = "anonymous";
    link.referrerPolicy = "no-referrer";
    if (href === src) {
      link.rel = "preload";
      link.as = "script";
      link.integrity = integrity;
    } else link.rel = "preconnect";
    document.head.append(link);
  }
}

async function inCard(signal, assets) {
  if (!factory) {
    const script = document.createElement("script");
    script.src = src;
    script.crossOrigin = "anonymous";
    script.integrity = integrity;
    script.referrerPolicy = "no-referrer";
    try {
      await new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        script.onload = resolve;
        script.onerror = () => reject(new Error("Voice download failed"));
        signal.addEventListener("abort", abort, {once:true});
        document.head.append(script);
      });
      signal.throwIfAborted();
      if (!script.createVoice) throw Error("Voice download failed");
      factory = script.createVoice;
    } finally { script.remove(); }
  }
  // The engine's attempt signal ends after each sentence. Use a separate
  // lifetime for the shared model so cancellation can also interrupt a graph.
  const lifetime = new AbortController();
  const post = data => { if (!lifetime.signal.aborted) port.onmessage?.({data}); };
  const run = factory(progress => post({progress}), lifetime.signal, assets);
  const port = {
    async postMessage({input}) {
      try { post({result:await run(input)}); }
      catch (e) { post({error:/download|fetch|load failed/i.test(e.message) ? "Download failed" : "Speech failed"}); }
    },
    terminate() { lifetime.abort(); },
  };
  setTimeout(() => post({started:true}), 0);
  return port;
}

export async function localWorker(signal, phone, assets) {
  if (phone) return inCard(signal, assets);
  const response = await fetch(src, {
    integrity, credentials: "omit", signal,
  });
  if (!response.ok) throw Error("Worker download failed");
  const script = await response.blob();
  signal.throwIfAborted();
  const url = URL.createObjectURL(script);
  try { return new Worker(url, { name: "Kokoro" }); }
  finally { setTimeout(() => URL.revokeObjectURL(url), 15000); }
}

export function dataAudio(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// Keep one unlocked media element across sentences. Join adjacent ready
// sentences into one WAV, and prepare the next group while this one plays.
export function nativeQueue(audio, encode, drain, interrupted) {
  let parts, start, end, next, rate, revision = 0;
  function group(at) {
    const bytes = [];
    let start, end;
    for (const part of parts) {
      if (part.end <= at) continue;
      start ??= part.start;
      bytes.push(part.bytes);
      end = part.end;
      if (end - at >= 20) break;
    }
    if (!bytes.length) return null;
    return {start, end, url:dataAudio(encode(bytes,24000)).catch(() => null)};
  }
  const queue = {
    playing:false, offset:0,
    get time() {
      return this.playing && start != null
        ? Math.min(end, Math.max(this.offset, start + audio.currentTime)) : this.offset;
    },
    start(available, speed) {
      parts = available;
      rate = speed;
      this.playing = true;
      play(group(this.offset));
    },
    append() {
      if (this.playing && end != null && (!next || next.end - end < 20))
        next = group(end);
    },
    pause() {
      revision++;
      this.offset = this.time;
      if (this.playing) audio.pause();
      this.playing = false;
      parts = next = start = end = null;
    },
  };
  function suspend() {
    queue.pause();
    interrupted();
  }
  async function play(batch) {
    const token = ++revision;
    if (!batch) {
      queue.playing = false;
      drain();
      return;
    }
    const url = await batch.url;
    if (token !== revision) return;
    if (!url) return suspend();
    start = batch.start;
    end = batch.end;
    next = group(end);
    audio.src = url;
    audio.defaultPlaybackRate = audio.playbackRate = rate;
    audio.currentTime = queue.offset - start;
    try { await audio.play(); }
    catch { if (revision === token) suspend(); }
  }
  audio.addEventListener("ended", () => {
    if (!queue.playing || start == null || !audio.ended) return;
    queue.offset = end;
    start = end = null;
    play(next);
  });
  audio.addEventListener("pause", () => {
    if (queue.playing && start != null && audio.paused && !audio.ended) suspend();
  });
  return queue;
}
