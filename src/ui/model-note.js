import { markModelUse } from "./model-use.js";
import { webUpscaler } from "../tools/upscale-pin.js";
import { control, metric } from "./metrics.js";
import { glyph } from "./components/controls.js";
import { ask } from "./components/ask.js";
import { showTransfer } from "./components/model-progress.js";
import { automatic, deferModel, downloadMB, compactBucket, modelBucket, noiseKey, noisePath, reframeBucket, videoBucket, voiceBucket, momentsBucket, speakersBucket, musicBucket } from "../tools/model-storage.js";
import { slowConnection } from "../tools/device.js";
import { forgetOffline, keepOffline, modelRemoved, modelVersion, savedCache } from "./offline.js";

// What the line under a tool names, and what its Delete button removes: everything
// saved from `repo` and `voices`. `files` are what the model needs to start.
// tests/model-note.test.mjs compares both with the pinned files.
export const models = {
  kokoro: {
    name: "Kokoro 82M", repo: "onnx-community/Kokoro-82M-v1.0-ONNX", size: "32–35 MB",
    files: ["onnx/model.onnx", "onnx/model_quantized.onnx"], either: true,
  },
  kitten08: {
    name: "KittenTTS Nano 0.8", repo: "KittenML/kitten-tts-nano-0.8-int8",
    files: ["kitten_tts_nano_v0_8.onnx", "voices.npz"], compact: true,
  },
  kitten: {
    name: "KittenTTS Nano 0.2", repo: "KittenML/kitten-tts-nano-0.2",
    files: ["kitten_tts_nano_v0_2.onnx", "voices.npz"], compact: true,
  },
  phonon: {
    name: "Phonon 31M", repo: "gradium/phonon-31m-en", voices: "gradium/phonon-voices",
    files: ["model.q8.gguf", "tokenizer.json", "config.json"], compact: true,
  },
  transcribe: {
    name: "Moonshine Tiny", repo: "onnx-community/moonshine-tiny-ONNX",
    files: ["onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx", "tokenizer.json"],
  },
  cutout: {
    name: "OR-MBG", repo: "onnx-community/ormbg-ONNX",
    files: ["onnx/model_quantized.onnx"],
    // The second model it may load for holes inside the subject. Removing the tool's model removes both.
    also: "BritishWerewolf/IS-Net",
  },
  "clean-audio": {
    name: "RNNoise", compact: true, repo: "models?search=rnnoise",
    source: "https://github.com/shiguredo/rnnoise-wasm/tree/318dfdecdc2ddf3b33fe01a89ed8273ba0374ddc",
  },
  upscale: {
    name: "Real-ESRGAN General x4v3", repo: webUpscaler.repo,
    compact: true,
  },
  "add-captions": {
    name: "Cohere Transcribe 2 Nano", repo: "onnx-community/cohere-transcribe-2.0-nano-ONNX",
  },
  "edit-video": {
    name: "Cohere Transcribe 2 Nano", repo: "onnx-community/cohere-transcribe-2.0-nano-ONNX",
  },
  "reframe-video": {
    name: "Reframe Video models",
    list: [
      { name: "LeanScene", repo: "lucasjacks0n/LeanScene" },
      { name: "YuNet", repo: "pollen-robotics/face_detection_yunet_2026may" },
      { name: "D-FINE Nano", repo: "onnx-community/dfine-nano-coco-ONNX" },
      { name: "LR-ASD", repo: "saracen9/lr-asd-talkset" },
      { name: "Silero VAD", repo: "istupakov/silero-vad-onnx" },
    ],
  },
  "find-moments": {
    name: "TinyCLIP ViT-40M-32", repo: "onnx-community/TinyCLIP-ViT-40M-32-Text-19M-LAION400M-ONNX",
  },
  "identify-speakers": {
    name: "Nemotron-3-Diarization", repo: "onnx-community/Nemotron-3-Diarization-ONNX",
  },
  "remove-music": {
    name: "SCNet", repo: "rostrumstudios/scnet",
  },
};

// Each video tool needs every file in its own bucket: its models come from
// several repositories. The list loads only once something has been saved, so
// other tools never fetch it.
async function storedVideo(bucket, remove, speechOnly = false) {
  if (remove && !speechOnly) await remove(caches, bucket);
  const cache = await savedCache(bucket);
  if (!cache) return { ready: false, any: false };
  const saved = new Set((await cache.keys()).map(r => r.url));
  if (!saved.size) return { ready: false, any: false };
  // Only the website shows this line. The check keeps the list out of chat documents.
  // Without the list, saved files can still be removed.
  const files = typeof __SITE_BUILD__ !== "undefined" &&
    await (bucket === reframeBucket ? import("../tools/reframe-video/assets.js").then(m => m.REFRAME_ASSETS)
      : bucket === momentsBucket ? import("../tools/find-moments/assets.js").then(m => m.FIND_MOMENTS_ASSETS)
      : bucket === speakersBucket ? import("../tools/identify-speakers/assets.js").then(m => m.IDENTIFY_SPEAKERS_ASSETS)
      : bucket === musicBucket ? import("../tools/remove-music/assets.js").then(m => m.REMOVE_MUSIC_ASSETS)
      : import("../tools/edit-video/assets.js").then(m => m.VIDEO_ASSETS)).catch(() => null);
  const required = speechOnly ? files?.filter(f => f.path.startsWith("nano/")) : files;
  const keys = f => f.cacheParts?.urls ?? [f.url];
  if (remove && required) {
    // With the kept blocks of a file that never finished (kept-parts.js).
    await Promise.all(required.flatMap(keys).map(url => remove(cache, url, { ignoreSearch: true })));
    return { ready: false, any: false };
  }
  const urls = [];
  for (const file of required ?? []) {
    if (file.optional) continue;
    if (file.cacheParts?.split(await cache.match(file.url))) urls.push(...file.cacheParts.urls);
    else urls.push(file.url);
  }
  return { offline: !!urls?.length && urls.every(url => saved.has(url)) && { bucket, urls },
    any: !speechOnly || !!required?.some(f => keys(f).some(key => saved.has(key))) };
}

function videoStorage(model) {
  if (model === models["add-captions"] || model === models["edit-video"]) return videoBucket;
  if (model === models["reframe-video"]) return reframeBucket;
  if (model === models["find-moments"]) return momentsBucket;
  if (model === models["identify-speakers"]) return speakersBucket;
  if (model === models["remove-music"]) return musicBucket;
}

// Match complete repository prefixes, including their trailing slash. Several
// tools share each bucket, and a model can have multiple cached revisions.
async function stored(model, remove = false) {
  const video = videoStorage(model);
  if (video) return storedVideo(video, remove, model === models["add-captions"]);
  const buckets = [model.compact ? compactBucket : modelBucket];
  if (model === models.kokoro) buckets.push(voiceBucket);
  let prefixes = [model.repo, model.voices, model.also].filter(Boolean).map(repo => "https://huggingface.co/" + repo + "/resolve/");
  let exact;
  if (model === models.upscale) {
    exact = webUpscaler.url;
  } else if (model === models["clean-audio"]) {
    const { models: manifest } = await import("../tools/model-manifest.js");
    prefixes = [location.origin + noisePath];
    exact = noiseKey(Object.values(manifest.rnnoise.files)[0].sha256);
  }
  const urls = [];
  for (const name of buckets) {
    const cache = await savedCache(name);
    if (!cache) continue;
    const keys = (await cache.keys()).filter(r => prefixes.some(prefix => r.url.startsWith(prefix)));
    if (remove) await Promise.all(keys.map(r => remove(cache, r)));
    urls.push(...keys.map(r => r.url));
  }
  const keys = exact ? [exact] : model.files.map(file => urls.find(url => url.endsWith("/" + file)));
  const needed = model.either ? [keys.find(Boolean)] : keys;
  return { offline: needed.every(url => urls.includes(url)) && { bucket: buckets[0], urls: needed }, any: urls.length > 0 };
}

function modelLink(item, label) {
  const a = document.createElement("a");
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  if (item) {
    a.textContent = label || item.name;
    a.href = item.source || "https://huggingface.co/" + item.repo;
    a.title = item.name + (item.source ? " on GitHub" : " on Hugging Face");
  }
  return a;
}

let stop, refresh, cancelOpen, load, invalidate, finished, noiseReady = false;
// The open tool's model did not start, so a saved copy is not a ready one.
let failed = false;
// Opening a tool loads its model: quietly from a saved copy, or as a download
// with progress and Cancel. Choose starts it here too, if opening did not. So
// there is one load, whichever comes first, and the job joins it.
export function loadModel() {
  load?.(true);
}
export { forgetOffline };

export function stopModelDownloads() {
  cancelOpen?.();
  for (const key of Object.keys(downloadMB)) deferModel(key);
}

export function invalidateModelNote(key) {
  if (key === "clean-audio") noiseReady = false;
  invalidate?.(key);
}

export function refreshModelNote(loadedTool) {
  if (loadedTool) failed = false;
  finished?.(loadedTool);
  if (loadedTool === "clean-audio") noiseReady = true;
  if (loadedTool === "cleared") noiseReady = false;
  refresh?.();
}

export function showModelNote(id, bar, instance) {
  stop?.();
  const voice = id === "voice";
  if (!voice && !Object.hasOwn(models, id)) return;
  const note = document.createElement("div");
  note.className = "model-note";
  const title = modelLink();
  const status = document.createElement("span");
  status.setAttribute("aria-live", "polite");
  // The space that apps.css widens for the dot, which hides when the line wraps.
  const gap = document.createElement("i");
  gap.textContent = " ";
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "remove-model";
  remove.innerHTML = glyph("M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7", "trash");
  remove.hidden = true;
  const panel = document.createElement("div");
  panel.className = "open-download";
  const meter = document.createElement("div");
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Cancel";
  cancel.setAttribute("aria-label", "Cancel model download");
  panel.append(meter, cancel);
  panel.hidden = true;
  // Over the note, in the same row, so a download moves nothing on the page.
  bar.prepend(note, remove, panel);
  let current, selected, deleting = false, revision = 0, firstLink = title;
  failed = false;
  let timer, running, attempted = false, prepared = false, saved = false;
  // A finished job has downloaded the model, even if the browser had no room to
  // keep every file. The size would read as a download still to come.
  let used = false;
  finished = tool => {
    if (tool === id) used = true;
    else if (tool === "cleared") used = false;
  };
  function end() {
    clearTimeout(timer);
    const controller = running;
    running = null;
    panel.hidden = true;
    meter.replaceChildren();
    controller?.abort();
  }
  cancelOpen = () => {
    deferModel(selected);
    end();
    prepared = false;
    refresh?.();
  };
  cancel.onclick = () => {
    cancelOpen();
    firstLink.focus({ preventScroll: true });
  };
  // Choose may try again after a failed load. A remembered Cancel or Delete
  // stops downloads, not reading a copy that is on this device.
  async function start(chosen) {
    const tool = instance(), download = automatic(selected, navigator.connection, navigator.onLine);
    if (running || (attempted && !chosen) || document.hidden || deleting || !note.isConnected || !tool?.preloadModel ||
        tool.modelBusy || tool.modelReady || !(download || (saved && !slowConnection()))) return;
    attempted = true;
    const controller = running = new AbortController();
    if (!saved) remove.hidden = true;
    // Shown only when the model is not saved yet.
    showTransfer(meter, { received: 0, total: 1 });
    panel.hidden = true;
    // A saved copy loads quietly. A fast download can finish within a few
    // frames. Avoid moving the controls down and back up just to flash a
    // Cancel button.
    let latest;
    const reveal = saved ? 0 : setTimeout(() => {
      if (running !== controller) return;
      if (latest) showTransfer(meter, latest);
      panel.hidden = false;
    }, 150);
    markModelUse(controller, true);
    try {
      const ready = await tool.preloadModel(transfer => {
        if (running !== controller) return;
        if (panel.hidden) latest = transfer;
        else showTransfer(meter, transfer);
      }, controller.signal, saved && !(chosen && download));
      if (running === controller) {
        prepared = !!ready;
        failed = ready === false;
      }
    } catch {
      // A speculative failure must leave the normal file, recording or Play path usable.
      if (running === controller) failed = true;
    } finally {
      markModelUse(controller, false);
      clearTimeout(reveal);
      if (running === controller) {
        running = null;
        panel.hidden = true;
        meter.replaceChildren();
        refresh?.();
      }
    }
  }
  remove.onclick = async () => {
    const tool = instance(), model = current, key = selected, version = modelVersion(key);
    const currentCopy = () => note.isConnected && model === current && version === modelVersion(key);
    const app = bar.closest(".app");
    const blocked = () => !tool || deleting || tool.modelBusy || tool.isRecording || app.classList.contains("busy");
    if (blocked()) return;
    if (!await ask("Delete " + model.name + "?", "It will download again when you need it.", "Delete", "Keep it")) {
      control("app.clear_cache_cancel");
      return;
    }
    // Work may have started, or the tool changed, while the box was open.
    if (blocked() || !currentCopy()) return;
    control("app.clear_cache");
    deleting = true;
    revision++;
    app.inert = true;
    status.classList.remove("ready");
    status.textContent = "Deleting…";
    end();
    try {
      if (tool.releaseModel) await tool.releaseModel();
      else tool.clearCache?.();
      if (id === "clean-audio") noiseReady = false;
      const clear = async () => {
        if (!currentCopy()) throw Error("Storage changed");
        try {
          await stored(model, (cache, ...args) => {
            if (!currentCopy()) throw Error("Storage changed");
            return cache.delete(...args);
          });
        } finally { modelRemoved(key); }
      };
      // Share the storage view's lock so Delete cannot race a repair.
      if (navigator.locks?.request) {
        const bucket = videoStorage(model) ?? (model.compact ? compactBucket : modelBucket);
        await navigator.locks.request("td-model-removal:" + bucket, { ifAvailable: true }, lock => {
          if (!lock) throw Error("Storage busy");
          return clear();
        });
      } else await clear();
      if ((await stored(model)).any) throw Error("Model still stored");
      prepared = used = false;
      deferModel(selected);
      remove.hidden = true;
      await refresh?.();
      metric("action_taken", "cache_clear");
    } catch {
      metric("action_taken", "cache_failed");
      status.textContent = "Couldn’t delete. Try again.";
    } finally {
      deleting = false;
      app.inert = false;
      (remove.hidden ? firstLink : remove).focus({ preventScroll: true });
    }
  };
  refresh = async () => {
    const key = voice ? document.getElementById("v-voiceMeta")?.dataset.engine || "kokoro" : id;
    const model = models[key] || models.kokoro;
    const request = ++revision;
    const deferred = !automatic(key, navigator.connection, navigator.onLine) || (attempted && selected === key && !running);
    const initial = (model.size || downloadMB[key] + " MB") + " download";
    if (model !== current) {
      end();
      attempted = prepared = saved = failed = used = false;
      current = model;
      selected = key;
      remove.hidden = true;
      remove.title = "Delete " + model.name;
      remove.setAttribute("aria-label", remove.title);
      status.classList.remove("ready", "missing");
      status.textContent = initial;
      if (model.list) {
        const items = [];
        model.list.forEach((item, i) => {
          if (i) items.push(", ");
          items.push(modelLink(item));
        });
        firstLink = items[0];
        note.replaceChildren(...items, gap, status);
      } else {
        title.textContent = id === "upscale" ? "Real-ESRGAN" : model.name;
        title.href = model.source || "https://huggingface.co/" + model.repo;
        title.title = model.name + (model.source ? " on GitHub" : " on Hugging Face");
        firstLink = title;
        note.replaceChildren(title, gap, status);
      }
    }
    const files = await stored(model).catch(() => ({}));
    if (revision !== request) return;
    saved = !!files.offline;
    const ready = prepared || instance()?.modelReady || (id === "clean-audio" && noiseReady) || (saved && !failed);
    if (!deleting) keepOffline(files.offline);
    remove.hidden = (!!running && !saved) || (!ready && !files.any);
    status.classList.toggle("ready", ready || used);
    // Read by the progress meter (model-progress.js).
    status.classList.toggle("missing", !(ready || saved || used));
    const text = ready ? "Ready on this device" : saved ? "Saved on this device" : used ? "" : initial;
    if (status.textContent !== text) status.textContent = text;
    clearTimeout(timer);
    if ((saved || (!ready && !deferred)) && !attempted && !document.hidden) timer = setTimeout(start, 200);
  };
  invalidate = key => {
    if (selected !== key) return;
    clearTimeout(timer);
    prepared = saved = used = false;
    attempted = true;
    revision++;
  };
  load = start;
  refresh();
  const observer = new MutationObserver(refresh);
  if (voice) observer.observe(bar.parentElement, { subtree: true, attributes: true, attributeFilter: ["data-engine"] });
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("online", refresh);
  stop = () => {
    revision++;
    observer.disconnect();
    end();
    panel.remove();
    document.removeEventListener("visibilitychange", refresh);
    window.removeEventListener("online", refresh);
    cancelOpen = undefined;
    window.removeEventListener("focus", refresh);
    note.remove();
    remove.remove();
    refresh = stop = load = invalidate = finished = undefined;
  };
}
