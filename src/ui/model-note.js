import { webUpscaler } from "../tools/real-upscale.js";
import { control, metric } from "./metrics.js";
import { glyph } from "./components/controls.js";
import { showTransfer } from "./components/model-progress.js";
import { automatic, deferModel, downloadMB, compactBucket, noiseKey, noisePath, reframeBucket, videoBucket } from "../tools/model-storage.js";

// Typical model transfers. The upscaler includes the local browser runtime.
const models = {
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
    name: "Phonon 31M", repo: "gradium/phonon-31m-en",
    files: ["model.q8.gguf", "tokenizer.json"], compact: true,
  },
  transcribe: {
    name: "Moonshine Tiny", repo: "onnx-community/moonshine-tiny-ONNX",
    files: ["onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx", "tokenizer.json"],
  },
  cutout: {
    name: "OR-MBG", repo: "onnx-community/ormbg-ONNX",
    files: ["onnx/model_quantized.onnx"],
  },
  "clean-audio": {
    name: "RNNoise", compact: true, repo: "models?search=rnnoise",
    source: "https://github.com/shiguredo/rnnoise-wasm/tree/318dfdecdc2ddf3b33fe01a89ed8273ba0374ddc",
  },
  upscale: {
    name: "Real-ESRGAN General x4v3", repo: webUpscaler.repo,
    compact: true,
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
};

// Each video tool needs every file in its own bucket: its models come from
// several repositories. The list loads only once something has been saved, so
// other tools never fetch it.
async function storedVideo(bucket, remove) {
  if (remove) await caches.delete(bucket);
  if (!await caches.has(bucket)) return { ready: false, any: false };
  const saved = new Set((await (await caches.open(bucket)).keys()).map(r => r.url));
  if (!saved.size) return { ready: false, any: false };
  // Only the website shows this line. The check keeps the list out of chat documents.
  // Without the list, saved files can still be removed.
  const files = typeof __SITE_BUILD__ !== "undefined" && __SITE_BUILD__ &&
    await (bucket === reframeBucket ? import("../tools/reframe-video/assets.js").then(m => m.REFRAME_ASSETS)
      : import("../tools/edit-video/assets.js").then(m => m.VIDEO_ASSETS)).catch(() => null);
  return { ready: !!files && files.every(file => saved.has(file.url)), any: true };
}

// Match complete repository prefixes, including their trailing slash. Several
// tools share each bucket, and a model can have multiple cached revisions.
async function stored(model, remove = false) {
  if (model === models["edit-video"]) return storedVideo(videoBucket, remove);
  if (model === models["reframe-video"]) return storedVideo(reframeBucket, remove);
  const buckets = [model.compact ? compactBucket : "transformers-cache"];
  if (model === models.kokoro) buckets.push("kokoro-voices");
  let prefix = "https://huggingface.co/" + model.repo + "/resolve/";
  let exact;
  if (model === models.upscale) {
    exact = webUpscaler.url;
  } else if (model === models["clean-audio"]) {
    const { models: manifest } = await import("../tools/model-manifest.js");
    prefix = location.origin + noisePath;
    exact = noiseKey(Object.values(manifest.rnnoise.files)[0].sha256);
  }
  const urls = [];
  for (const name of buckets) {
    if (!await caches.has(name)) continue;
    const cache = await caches.open(name);
    const keys = (await cache.keys()).filter(r => r.url.startsWith(prefix));
    if (remove) await Promise.all(keys.map(r => cache.delete(r)));
    urls.push(...keys.map(r => r.url));
  }
  const has = file => urls.some(url => url.endsWith("/" + file));
  const ready = exact ? urls.includes(exact) : model.either ? model.files.some(has) : model.files.every(has);
  return { ready, any: urls.length > 0 };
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

let stop, refresh, cancelOpen, noiseReady = false;
export function stopModelDownloads() {
  cancelOpen?.();
  for (const key of Object.keys(downloadMB)) deferModel(key);
}

export function refreshModelNote(loadedTool) {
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
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "remove-model";
  remove.innerHTML = glyph("M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7", "trash");
  remove.hidden = true;
  bar.prepend(note, remove);
  const panel = document.createElement("div");
  panel.className = "open-download";
  const meter = document.createElement("div");
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Cancel";
  cancel.setAttribute("aria-label", "Cancel model download");
  panel.append(meter, cancel);
  panel.hidden = true;
  bar.before(panel);
  let current, selected, deleting = false, revision = 0, firstLink = title;
  let timer, running, attempted = false, prepared = false;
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
  async function start() {
    const tool = instance();
    if (attempted || document.hidden || deleting || !note.isConnected || !tool?.preloadModel ||
        tool.modelBusy || tool.modelReady || !automatic(selected, navigator.connection, navigator.onLine)) return;
    attempted = true;
    const controller = running = new AbortController();
    remove.hidden = true;
    meter.textContent = "Preparing model…";
    panel.hidden = false;
    try {
      const ready = await tool.preloadModel(transfer => {
        if (running === controller) showTransfer(meter, transfer);
      }, controller.signal);
      if (running === controller) prepared = !!ready;
    } catch {
      // A speculative failure must leave the normal file, recording or Play path usable.
    } finally {
      if (running === controller) {
        running = null;
        panel.hidden = true;
        meter.replaceChildren();
        refresh?.();
      }
    }
  }
  remove.onclick = async () => {
    const tool = instance(), model = current;
    const app = bar.closest(".app");
    if (!tool || deleting || tool.modelBusy || tool.isRecording || app.classList.contains("busy")) return;
    if (!window.confirm("Delete " + model.name + " from this browser? It will download again when you need it.")) {
      control("app.clear_cache_cancel");
      return;
    }
    control("app.clear_cache");
    deleting = true;
    revision++;
    app.inert = true;
    status.classList.remove("ready");
    status.textContent = "Deleting…";
    try {
      if (tool.releaseModel) await tool.releaseModel();
      else tool.clearCache?.();
      if (id === "clean-audio") noiseReady = false;
      await stored(model, true);
      if ((await stored(model)).any) throw Error("Model still stored");
      prepared = false;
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
    const when = deferred ? (voice ? "on play" : "on first use") :
      voice && key !== "kokoro" ? "on selection" : "on open";
    const size = model.size || downloadMB[key] + " MB";
    const initial = "· " + size + " " + when;
    if (model !== current) {
      end();
      attempted = prepared = false;
      current = model;
      selected = key;
      remove.hidden = true;
      remove.title = "Delete " + model.name;
      remove.setAttribute("aria-label", remove.title);
      status.classList.remove("ready");
      status.textContent = initial;
      if (model.list) {
        const items = [];
        model.list.forEach((item, i) => {
          if (i) items.push(", ");
          items.push(modelLink(item));
        });
        firstLink = items[0];
        note.replaceChildren(...items, " ", status);
      } else {
        title.textContent = id === "upscale" ? "Real-ESRGAN" : model.name;
        title.href = model.source || "https://huggingface.co/" + model.repo;
        title.title = model.name + (model.source ? " on GitHub" : " on Hugging Face");
        firstLink = title;
        note.replaceChildren(title, " ", status);
      }
    }
    const files = await stored(model).catch(() => ({}));
    if (revision !== request) return;
    const ready = prepared || instance()?.modelReady || (id === "clean-audio" && noiseReady) || !!files.ready;
    remove.hidden = !!running || (!ready && !files.any);
    status.classList.toggle("ready", ready);
    const text = ready ? "Ready on this device" : initial;
    if (status.textContent !== text) status.textContent = text;
    clearTimeout(timer);
    if (!ready && !deferred && !attempted && !document.hidden) timer = setTimeout(start, 200);
  };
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
    refresh = stop = undefined;
  };
}
