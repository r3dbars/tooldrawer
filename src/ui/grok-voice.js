// Grok Bot permits local JavaScript workers and data: audio, but the
// desktop card cannot navigate a nested player or compile WebAssembly. Its
// voice (Kokoro) and Transcribe (Moonshine) run in pinned plain-JavaScript
// engines instead.
import { testVoiceEarly, testVoiceParts, reportError } from "./metrics.js";

// One pinned engine script: Kokoro voice or Moonshine speech. `factory` is
// the name the script sets on its own <script> element in a workerless card.
function engineScript({ src, integrity, fields, factory: key, name, failed, missing }) {
  let factory, hinted = false;
  // For a visible chat draft or an edit, get the small pinned script into the browser's
  // preload cache. No weights or text are requested until the user presses Play.
  function hint() {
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
        let abort;
        await new Promise((resolve, reject) => {
          abort = () => reject(signal.reason);
          script.onload = resolve;
          // A script error event has no reason. Report the fixed failure here.
          script.onerror = () => {
            const err = new Error(missing);
            reportError("model_fetch", Object.assign(err, { code: "fetch_failed" }), fields);
            reject(err);
          };
          signal.addEventListener("abort", abort, {once:true});
          document.head.append(script);
        }).finally(() => signal.removeEventListener("abort", abort));
        signal.throwIfAborted();
        if (!script[key]) {
          const err = Error(missing);
          // Same stage as engine.js gives bad_format, so its own report of this
          // rejection is the same event and is dropped as a duplicate.
          reportError("model_decode", Object.assign(err, { code: "bad_format" }), fields);
          throw err;
        }
        factory = script[key];
      } finally { script.remove(); }
    }
    // The engine's attempt signal ends after each job. Use a separate
    // lifetime for the shared model so cancellation can also interrupt a graph.
    const lifetime = new AbortController();
    const post = data => { if (!lifetime.signal.aborted) port.onmessage?.({data}); };
    // The engine's bounded {type:"td"} records (fetch, verify, decode, session,
    // first inference, failures with the original error) go to engine.js the
    // same way a worker's do. Its forward() passes them to forwardTd
    // (src/tools/kokoro-js/forward.js) and then skips its own report of the
    // worded failure that follows, so each failure is reported once.
    let recorded = 0;
    const report = record => {
      if (record?.kind === "error" || record?.err) recorded++;
      post(record);
    };
    const run = factory(progress => post({progress}), lifetime.signal, assets, report, globalThis.origin === "null" && testVoiceParts(),
      key === "createVoice" && globalThis.origin === "null" && /iPhone/.test(navigator.userAgent) && testVoiceEarly());
    const port = {
      async postMessage({input}) {
        const before = recorded;
        try { post({result:await run(input)}); }
        catch (e) {
          const download = /download|fetch|load failed/i.test(e?.message);
          // Keep the original error before it becomes a fixed message, unless
          // the engine already recorded it.
          if (!lifetime.signal.aborted && recorded === before) post({
            type: "td", kind: "error", model_id: fields.model_id, stage: download ? "model_fetch" : "model_infer", fields: {},
            err: {
              name: String(e?.name || "Error").slice(0, 40),
              ...(typeof e?.code === "string" ? {code: e.code} : {}),
              ...(Number.isInteger(e?.status) ? {status: e.status} : {}),
              msg: String(e?.message ?? "").slice(0, 300),
            },
          });
          post({error:download ? "Download failed" : failed});
        }
      },
      terminate() { lifetime.abort(); },
    };
    setTimeout(() => post({started:true}), 0);
    return port;
  }

  async function localWorker(signal, phone, assets) {
    if (phone) return inCard(signal, assets);
    const response = await fetch(src, {
      integrity, credentials: "omit", signal,
    }).catch(err => {
      if (!signal.aborted) reportError("model_fetch", err, fields);
      throw err;
    });
    if (!response.ok) {
      const err = Object.assign(Error("Worker download failed"), { status: response.status });
      reportError("model_fetch", err, fields);
      throw err;
    }
    const script = await response.blob();
    signal.throwIfAborted();
    const url = URL.createObjectURL(script);
    try { return new Worker(url, { name }); }
    finally { setTimeout(() => URL.revokeObjectURL(url), 15000); }
  }
  return { hint, localWorker };
}

const voice = engineScript({
  src: "https://tooldrawer.app__KOKORO_JS_PATH__",
  integrity: "sha256-__KOKORO_JS_HASH__",
  fields: { tool: "voice", model_id: "kokoro" },
  factory: "createVoice",
  name: "Kokoro",
  failed: "Speech failed",
  missing: "Voice download failed",
});
export const hintVoice = voice.hint;
export const localWorker = voice.localWorker;

// This engine reads a word its dictionary lacks letter by letter. The website's
// voices sound such words out, so only this one names them. Shown in the card only.
export function spelledNote(words) {
  if (!words.length) return "";
  const seen = new Set(), shown = [];
  for (const word of words) {
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (shown.length < 3) shown.push(word.length > 20 ? word.slice(0, 20) + "…" : word);
  }
  if (seen.size > shown.length) shown.push(`${seen.size - shown.length} more`);
  const names = new Intl.ListFormat("en").format(shown);
  return `This voice spelled out ${names}. Try writing ${seen.size > 1 ? "them the way they sound" : "it the way it sounds"}.`;
}

// Transcribe's Moonshine model, the same way: a blob Worker on desktop, the
// card itself on iPhone. Nothing is requested until a person starts a job.
const speech = engineScript({
  src: "https://tooldrawer.app__MOONSHINE_JS_PATH__",
  integrity: "sha256-__MOONSHINE_JS_HASH__",
  fields: { tool: "transcribe", model_id: "moonshine" },
  factory: "createSpeech",
  name: "Moonshine",
  failed: "Transcription failed",
  missing: "Speech model download failed",
});
export const localSpeech = speech.localWorker;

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
    return {start, end, url:dataAudio(encode(bytes,24000)).catch(err => {
      reportError("output", err, { tool: "voice" });
      return null;
    })};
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
    catch (err) {
      if (revision !== token) return;
      // An interrupted play() is ordinary. Report a refusal, such as autoplay.
      if (err?.name !== "AbortError") {
        const reported = err?.name === "NotAllowedError" && !err.code
          ? Object.assign(new Error(err.message || "Playback blocked"), { name: "NotAllowedError", code: "autoplay_blocked" })
          : err;
        reportError("playback", reported, { tool: "voice" });
      }
      suspend();
    }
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
