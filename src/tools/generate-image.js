import { fluxActivity } from "../ui/flux-activity.js";
import { imageEvent } from "./image-events.js";
import { imageComposition } from "./image-composition.js";
import { dimensions } from "./local-vision.js";
import { cutoutHandoff } from "./flux-cutout-handoff.js";
import { el, editor, button, line, save } from "./controls.js";
import { MAX_UPSCALE_MB, MAX_UPSCALE_PIXELS, MAX_UPSCALE_SIDE } from "./limits.js";
import { handheld, limitedDevice } from "./device.js";
import { showTransfer } from "../ui/components/model-progress.js";
import { fluxCompact } from "./flux-compact.js";

// Keep removal available even on a fresh visit without the manifest.
const offlineRevision = "e7b7dc27f91deacad38e78976d1f2b499d76a294";
const original = {
  engine: "/flux/engine.js", directory: "klein-" + offlineRevision, size: "16 GB",
  download: "Download up to 16 GB & generate",
  storage: "Allow 16 GB of free space for the full model, plus 10% extra room for your browser.",
  created: "Created on this device",
};
// Offered by the private preview server only, which starts on the first one.
const compact = pack => ({
  engine: pack.engine, directory: pack.directory, size: pack.size, compact: true,
  download: "Download " + pack.size + " & generate",
  storage: "Allow " + pack.room + " of free space for this model and extra room for your browser.",
  created: "Created on this device with the " + pack.size + " model",
});
function amount(bytes) {
  return bytes >= 1e9 ? Math.ceil(bytes / 1e8) / 10 + " GB" : Math.ceil(bytes / 1e6) + " MB";
}

// Measure completed model bytes since the first sample. Packed transfers
// have no known network total, so use decoded units for both rate and work.
// Repairs can increase the total, and verification can pause the network.
function downloadEstimate() {
  let start, last;
  return ({ received, total, packed, wireBytes }) => {
    const now = performance.now();
    if (!last || total !== last.total || packed !== last.packed || wireBytes < last.wireBytes ||
        received < last.received || now - last.time > 15000)
      start = { received, time: now };
    last = { received, total, packed, wireBytes, time: now };
    const elapsed = now - start.time;
    const bytes = received - start.received;
    if (elapsed < 3000 || bytes <= 0 || received >= total) return "";
    const seconds = (total - received) * elapsed / bytes / 1000;
    const time = seconds < 60 ? "Less than a minute" : "About " + Math.ceil(seconds / 60) + " min";
    return time + (packed ? " left to download and unpack" : " left to download");
  };
}

const filename = "tooldrawer-image.png";

// Run the same storage and graphics checks as the engine before offering
// a transfer. This worker receives only dimensions and cache counts.
function checkDevice() {
  self.onmessage = async ({ data }) => {
    if (typeof self.OffscreenCanvas?.prototype?.convertToBlob !== "function")
      return self.postMessage({ ok: false, message: "Try a desktop browser that can save PNG images." });
    try {
      self.importScripts(self.location.origin + "/flux/device.js");
      self.postMessage(await self.probeFluxDevice(data));
    } catch {
      self.postMessage({ ok: false, message: "Couldn’t check this browser. Try again." });
    }
  };
}

export function createImageTool({ container, onBusyChange, openLocal, onImageEvent }) {
  const delivery = typeof __FLUX_BETA__ !== "undefined" && __FLUX_BETA__ ? "direct" : "local";
  if (delivery === "direct") onImageEvent ??= imageEvent;
  const choices = delivery === "local" && typeof __FLUX_COMPACT__ !== "undefined" && __FLUX_COMPACT__
    ? { q4: compact(fluxCompact.q4), q8: compact(fluxCompact.q8), original: { ...original } }
    : { original: { ...original } };
  let model = Object.values(choices)[0], edit, refreshOffer;
  function emit(label) {
    try { onImageEvent?.(label); } catch { /* Reporting must never interrupt a job. */ }
  }
  const pro = el("a", "note", "Explore future paid cloud generation with ToolDrawer Pro");
  pro.href = "/pro";
  pro.target = "_blank";
  pro.rel = "noopener noreferrer";
  pro.hidden = true;
  pro.onclick = () => { if (!disposed && !pro.hidden) emit("pro_interest"); };
  const panel = el("div", "studio");
  const field = editor("", "Describe your image");
  field.rows = 4;
  field.maxLength = 1200;
  field.style.cssText =
    "width:100%;min-height:7rem;max-height:14rem;padding:16px;resize:vertical";
  const note = el("div", "note", "Checking this browser…");
  note.role = "status";
  const activity = fluxActivity();
  activity.element.setAttribute("data-flux-activity", "");
  let quietTimer;
  function endActivity() {
    clearTimeout(quietTimer);
    activity.stop();
  }
  const transfer = el("div");
  const estimate = el("div", "note");
  estimate.setAttribute("aria-live", "off");
  let stale;
  function clearTransfer() {
    clearTimeout(stale);
    transfer.replaceChildren();
  }
  const picture = el("img");
  picture.style.cssText =
    "width:min(100%,512px);height:auto;border-radius:14px;align-self:center";
  picture.alt = "Generated preview";
  const fullSize = el("a", "studio-btn", "View full size");
  fullSize.target = "_blank";
  fullSize.rel = "noopener noreferrer";
  fullSize.hidden = true;
  const submit = button("Generate image", () => run("generate"), true);
  const composition = imageComposition(field, note, {
    editing: true,
    onChecking(active) {
      if (!disposed && !worker && !loading) submit.disabled = chooser.disabled = remove.disabled = active;
    },
    onReferenceChange() {
      refreshOffer?.();
    },
  });
  const example = button("Try an example", () => {
    field.value =
      "A tiny red fox with a fluffy white tail curled up asleep on a mossy tree stump in a pine forest. Soft warm sunset, whimsical storybook watercolor illustration on textured ivory paper.";
    field.focus();
  });
  const cancel = button("Cancel", () => {
    if (disposed || cancel.hidden) return;
    stop();
    run("inspect", { checking: "Cancelled. Checking saved files…" });
  });
  const download = button("Save PNG", async () => {
    if (disposed || !result || download.disabled) return false;
    const png = result;
    download.disabled = true;
    try {
      const saved = await save(png, filename);
      if (saved && !disposed) emit("saved");
      return saved;
    } catch {
      if (!disposed && png === result && !worker)
        note.textContent = "Couldn’t save the PNG. Allow downloads and try again.";
      return false;
    } finally {
      download.disabled = false;
    }
  });
  const currentPng = () => disposed || container.hidden || loading || worker ? null : result;
  const cutout = typeof __FLUX_DEV__ !== "undefined" && __FLUX_DEV__ && typeof openLocal === "function"
    ? button("Remove background", cutoutHandoff(openLocal, currentPng, () => {
      note.textContent = "Couldn’t open Background Remover. Try again or save the PNG.";
    })) : null;
  const upscale = button("Upscale PNG", () => {
    if (!currentPng() || upscale.hidden) return;
    try {
      openLocal("upscale", new File([result], filename, { type: "image/png" }));
    } catch {
      note.textContent = "Couldn’t open Image Upscaler. Try again or save the PNG.";
    }
  });
  // A failed replacement changes the job status but leaves the last PNG here.
  const upscaleNote = el("div", "note");
  upscaleNote.role = "status";
  upscaleNote.hidden = true;
  const remove = button("Remove model", () => {
    if (disposed || remove.hidden || remove.disabled || loading || worker) return;
    if (
      window.confirm(
        model.compact
          ? "Remove the " + model.size + " model and its editing files from this browser? Other models and your saved pictures will stay."
          : "Remove image model " + revision + " from this browser? Your saved pictures will stay.",
      )
    )
      return run("remove");
  });
  const chooser = el("select", "studio-btn");
  chooser.setAttribute("aria-label", "Image model");
  for (const [value, name] of [
    ["q4", "Standard, " + fluxCompact.q4.size],
    ["q8", "Larger, " + fluxCompact.q8.size],
    ["original", "Original, 16 GB"],
  ]) {
    const option = el("option", "", name);
    option.value = value;
    chooser.append(option);
  }
  chooser.onchange = () => {
    if (disposed || chooser.disabled || !Object.hasOwn(choices, chooser.value)) return;
    release();
    stop();
    model = choices[chooser.value];
    edit = undefined;
    composition.setEditing(!model.compact);
    revision = offlineRevision;
    offline = false;
    remove.hidden = true;
    run("inspect");
  };
  composition.setEditing(!model.compact);
  let worker,
    idle,
    pressure = false,
    revision = offlineRevision,
    result,
    url,
    offline = false,
    loading = false,
    disposed = false;
  picture.hidden = download.hidden = upscale.hidden = remove.hidden = cancel.hidden = true;
  if (cutout) cutout.hidden = true;
  panel.append(
    ...(choices.q4 ? [line(chooser)] : []),
    field,
    composition.controls,
    composition.reference,
    line(submit, example, cancel),
    note,
    activity.element,
    transfer,
    picture,
    line(download, ...(choices.q4 ? [fullSize] : []), upscale, ...(cutout ? [cutout] : []), remove),
    pro,
    upscaleNote,
  );
  container.append(panel);
  // Only park an engine after it returned a finished PNG. Detach the job
  // handlers so the idle worker cannot retain a previous input or result.
  function release() {
    idle?.terminate();
    idle = null;
  }
  function park(w) {
    worker = null;
    idle = w;
    w.onerror = w.onmessageerror = w.onmessage = () => {
      if (idle === w) release();
    };
  }
  function hide() {
    if (document.hidden) release();
  }
  function interrupt(event) {
    if (event.type === "memorypressure") pressure = true;
    release();
    if (worker && !cancel.hidden) {
      stop();
      note.textContent = "Stopped. Check the model to continue.";
      retry();
    }
  }
  const life = new AbortController();
  const options = { signal: life.signal };
  document.addEventListener?.("visibilitychange", hide, options);
  window.addEventListener?.("pagehide", interrupt, options);
  window.addEventListener?.("memorypressure", interrupt, options);
  composition.size.addEventListener?.("change", () => {
    if (!model.compact) release();
    if (delivery === "direct") run("inspect");
  }, options);

  function stop() {
    endActivity();
    worker?.terminate();
    worker = null;
    composition.setBusy(false);
    onBusyChange(false);
    clearTransfer();
    cancel.hidden = true;
    upscale.disabled = false;
    if (cutout) cutout.disabled = false;
    example.disabled =
      submit.disabled =
      field.disabled =
      remove.disabled =
      chooser.disabled =
        false;
  }
  function privacyNote() {
    return model.compact && !edit
      ? "Choose Original to edit a picture. Your prompt stays on this device."
      : "Your prompt and reference stay on this device.";
  }
  function offer(label, allowDownload = false, deviceMessage) {
    // Recalculate consent locally on every attachment, replacement or removal.
    // The model and the optional editing files have independent inventories.
    refreshOffer = () => offer(label, allowDownload, deviceMessage);
    clearTransfer();
    const editing = model.compact === true && composition.hasReference;
    submit.disabled = editing && !edit;
    if (submit.disabled) {
      submit.textContent = "Generate image";
      submit.onclick = null;
      transfer.replaceChildren(el("div", "note", "Choose Original to edit this picture, or remove the reference to generate from text."));
      return;
    }
    const allowEditDownload = editing && !edit.ready;
    submit.textContent = allowEditDownload
      ? "Download " + (allowDownload ? model.size + " + " : "") + amount(edit.total) + " & generate"
      : label;
    if (allowDownload || allowEditDownload) {
      const warning = deviceMessage?.includes("Free space is unknown")
        ? "Free space is unknown. Check your disk first. " : "";
      const modelCopy = model.compact && allowDownload
        ? "This copies the " + model.size + " model from this computer into this browser. " +
          "Fine details can differ from the original. Larger images need more memory. Start at 512 × 512. "
        : "";
      const editCopy = allowEditDownload
        ? "Editing needs up to " + amount(edit.total) + " of extra files per model, copied from this computer. "
        : "";
      transfer.replaceChildren(el("div", "note", warning +
        (delivery === "direct"
          ? "Even after checks pass, generation can run out of memory. On a 24 GB or 32 GB computer, start at 512 × 512. "
          : "") + modelCopy + editCopy + privacyNote()));
    }
    // A queued click must not authorize a different offer after reinspection.
    const start = () => {
      if (submit.onclick === start) return run("generate", { allowDownload, allowEditDownload });
    };
    submit.onclick = start;
  }
  function removed() {
    stop();
    retry();
    remove.hidden = true;
    note.textContent = "Model removed from this browser. Your saved pictures are unchanged.";
  }
  function retry() {
    submit.textContent = "Check model";
    submit.onclick = () => run("inspect");
  }
  function blocked(message) {
    stop();
    retry();
    note.textContent = message;
    pro.hidden = false;
    emit("unsupported");
  }
  async function run(action, { allowDownload = false, allowEditDownload = false, checking = "Checking this browser…" } = {}) {
    if (disposed || worker || loading) return;
    if (action === "generate" && composition.pending) return;
    if (action === "generate" && !field.value.trim()) {
      const hint = "Describe your picture first, or try an example.";
      if (!note.textContent.startsWith(hint))
        note.textContent = hint + " " + note.textContent;
      field.focus();
      return;
    }
    refreshOffer = undefined;
    clearTransfer();
    // The status names the current step. An accepted offer must not linger.
    if (action === "generate") submit.textContent = "Generate image";
    if (action !== "generate") release();
    pro.hidden = true;
    note.textContent = action === "inspect" ? checking :
      action === "remove" ? "Removing model…" : "Checking the model…";
    if (action === "inspect" && delivery === "direct" && handheld())
      return blocked("Use a desktop or laptop with WebGPU for this beta.");
    if (!model.url && action === "remove") {
      // The engine script itself may be offline. Respect its cross-tab lock
      // and target only the bundled pin, never a directory supplied by input.
      loading = true;
      submit.disabled = remove.disabled = chooser.disabled = true;
      try {
        await navigator.locks.request("td-klein", { ifAvailable: true }, async lock => {
          if (!lock) throw Error();
          const root = await navigator.storage.getDirectory();
          try {
            await root.removeEntry(model.directory, { recursive: true });
          } catch (error) {
            if (error.name !== "NotFoundError") throw error;
          }
        });
        removed();
      } catch {
        note.textContent = "Couldn’t remove the model. Close other image tabs and try again.";
      } finally {
        loading = false;
        submit.disabled = remove.disabled = chooser.disabled = false;
      }
      return;
    }
    if (!model.url) {
      loading = true;
      composition.setBusy(true);
      example.disabled = submit.disabled = chooser.disabled = true;
      try {
        const response = await fetch(model.engine, { signal: life.signal });
        if (!response.ok) throw Error();
        const code = await response.blob();
        if (disposed) return;
        model.url = URL.createObjectURL(code);
      } catch {
        if (disposed) return;
        stop();
        retry();
        remove.hidden = false;
        note.textContent = "Couldn’t load the image engine. Try again.";
        return;
      } finally {
        loading = false;
      }
    }
    upscale.disabled = true;
    if (cutout) cutout.disabled = true;
    const retain = !pressure && !document.hidden && !limitedDevice();
    let w;
    try {
      w = worker = idle ?? new Worker(model.url);
    } catch {
      return blocked("Allow workers in this browser or try another desktop browser.");
    }
    idle = null;
    example.disabled =
      submit.disabled =
      field.disabled =
      remove.disabled =
        true;
    // A check can be abandoned for the other model. A job has to be cancelled.
    chooser.disabled = action !== "inspect";
    composition.setBusy(true);
    cancel.hidden = action !== "generate";
    if (!cancel.hidden) onBusyChange(true);
    let eta = downloadEstimate();
    let downloading = false, generating = false;
    function beginGeneration() {
      if (generating) return;
      generating = true;
      if (downloading) emit("download_completed");
      emit("generate_started");
    }
    let phase;
    // Silence can mean slow work. Keep measured bytes and Cancel, and say so.
    function watch(text) {
      clearTimeout(quietTimer);
      if (action === "generate") quietTimer = setTimeout(() => {
        if (worker === w) note.textContent = text + " No update for 30 seconds. You can wait or cancel.";
      }, 30000);
    }
    function progress(data) {
      if (action !== "generate" || downloading && !generating) return;
      if (activity.element.hidden) {
        const { width, height } = composition.options();
        activity.start(width, height);
      }
      phase = data.status || phase || "Preparing image…";
      if (note.textContent !== phase) note.textContent = phase;
      activity.update(data);
      clearTimeout(quietTimer);
      quietTimer = setTimeout(() => {
        if (worker !== w || activity.element.hidden) return;
        if (activity.element.dataset) activity.element.dataset.quiet = "true";
        note.textContent = phase + " No update for 30 seconds. You can wait or cancel.";
      }, 30000);
    }
    const fail = (message, recovery, inventory) => {
      if (worker !== w) return;
      if (recovery === "unsupported") return blocked(message);
      stop();
      if (action === "generate" && recovery !== "needs_download" && recovery !== "needs_edit_download") emit("generate_failed");
      note.textContent = message;
      // Even a worker crash before its first progress report may leave parts.
      if (action === "inspect") offline = true;
      if (allowDownload || allowEditDownload || action === "inspect") remove.hidden = false;
      if (recovery === "quota" || /free (more |enough )?disk space/i.test(message))
        note.textContent = "Free up disk space, then choose Check model to resume. We’ll check how much space you still need.";
      if (recovery === "needs_edit_download" && edit && composition.hasReference) {
        edit = { ...edit, ...inventory, ready: false };
        offer(allowDownload ? model.download : "Generate image", allowDownload);
      } else if (recovery === "needs_download") {
        offer("Download or repair & generate", true);
        note.textContent += (delivery === "direct" ? " Files come from Hugging Face." : "") + " " + model.storage;
      } else {
        retry();
      }
    };
    w.onerror = w.onmessageerror = () =>
      fail("The image engine stopped. Close other GPU apps and try again.");
    w.onmessage = ({ data }) => {
      // Expiry may already have been queued when this job claimed the worker.
      if (worker !== w || data.released) return;
      if (data.error) return fail(data.error, data.code, data.edit);
      if (data.activity === true) return progress(data);
      if (data.transfer) {
        endActivity();
        if (!downloading) emit("download_started");
        downloading = true;
        const stage = data.transfer.received === data.transfer.total
          ? "Checking the download…" : data.transfer.edit
            ? "Downloading editing files. Cancel to resume later." : "Downloading model. Cancel to resume later.";
        if (note.textContent !== stage) note.textContent = stage;
        watch(stage);
        const { packed, wireBytes } = data.transfer;
        showTransfer(transfer, packed ? { ...data.transfer, unpacking: true } : data.transfer);
        clearTimeout(stale);
        const remaining = eta(data.transfer);
        const received = packed && Number.isSafeInteger(wireBytes) && wireBytes >= 0
          ? (wireBytes > 0 && wireBytes < 1e5 ? "<0.1" : Math.floor(wireBytes / 1e5) / 10) +
            " MB received this time" : "";
        if (received || remaining) {
          if (transfer.children[1] !== estimate) transfer.append(estimate);
          estimate.textContent = [received, remaining].filter(Boolean).join(". ");
          if (remaining) stale = setTimeout(() => { estimate.textContent = received; }, 15000);
        } else estimate.textContent = "";
        return;
      }
      if (data.status) {
        // The engine enters prompt processing only after checking every file.
        if (action === "generate" && (data.ready || data.status === "Reading your description…")) {
          if (data.revision) revision = data.revision;
          remove.hidden = false;
          beginGeneration();
        }
        clearTransfer();
        eta = downloadEstimate();
        note.textContent = data.status;
        watch(data.status);
        if (generating || /^(Reading your|Preparing image|Drawing|Finishing image)/.test(data.status)) progress(data);
        return;
      }
      if (data.blob) {
        beginGeneration();
        let next;
        try {
          next = URL.createObjectURL(data.blob);
        } catch {
          return fail("Couldn’t open the new PNG. Try again.");
        }
        if (url) URL.revokeObjectURL(url);
        result = data.blob;
        if (cutout) cutout.hidden = false;
        picture.src = url = next;
        if (choices.q4) {
          fullSize.href = next;
          fullSize.hidden = false;
        }
        emit("generate_completed");
        picture.hidden = download.hidden = false;
        // Hand off the original or keep it here. Never shrink it to fit.
        const { width = data.size, height = data.size } = data;
        const tooLarge = Math.max(width, height) > MAX_UPSCALE_SIDE ||
          handheld() && width * height > MAX_UPSCALE_PIXELS || result.size > MAX_UPSCALE_MB * 1e6;
        upscale.hidden = !openLocal || !(width > 0 && height > 0) || tooLarge;
        upscaleNote.hidden = !openLocal || !tooLarge;
        upscaleNote.textContent = upscaleNote.hidden ? "" :
          "Too large for Image Upscaler. For your next image, choose Quick square, Wide or Tall.";
        // Compact workers also stage large images by design. Only an actual
        // memory failure should prevent later, smaller jobs from staying warm.
        if (model.compact ? data.pressure === true :
          !composition.options().reference && retain && data.resident === false) pressure = true;
        if (data.resident && !document.hidden && !pressure) park(w);
      }
      if (action === "remove" && (delivery === "direct" || offline || model.compact)) return removed();
      if (data.revision) revision = data.revision;
      if (model.compact) {
        edit = Number.isSafeInteger(data.edit?.total) && data.edit.total > 0 ? data.edit : undefined;
        composition.setEditing(!!edit);
      }
      remove.hidden = !data.stored && !edit?.stored;
      offline = !!data.offline;
      if (offline) {
        stop();
        retry();
        note.textContent = "Couldn’t check the model. Reconnect and choose Check model." +
          (data.stored ? " You can still remove the saved files." : "");
        return;
      }
      if (action !== "inspect" || delivery !== "direct") return present(data);

      note.textContent = "Checking graphics and storage…";
      w.terminate();
      const source = new Blob([`(${checkDevice.toString()})();`], { type: "text/javascript" });
      let probeURL;
      try {
        probeURL = URL.createObjectURL(source);
        const probe = worker = new Worker(probeURL);
        probe.onerror = probe.onmessageerror = () => {
          if (worker === probe) blocked("Couldn’t check this browser. Try again.");
        };
        probe.onmessage = ({ data: check }) => {
          if (worker !== probe) return;
          if (check.code === "quota" || check.code === "quota_unknown") {
            stop();
            retry();
            const missing = data.total - data.stored;
            note.textContent = check.code === "quota_unknown" ? check.message :
              "Not enough space in this browser. " +
              (missing > 0 ? "Allow about " + amount(missing + missing / 10) + " free including extra room. " : "") +
              "Free up space, then choose Check model. Saved files stay here.";
            return;
          }
          if (check.ok !== true) return blocked(check.message);
          present(data, check.message);
        };
        const { width, height } = composition.options();
        probe.postMessage({ width, height, handheld: handheld(), stored: data.stored, total: data.total });
      } catch {
        blocked("Couldn’t check this browser. Try again.");
      } finally {
        if (probeURL) URL.revokeObjectURL(probeURL);
      }
    };
    function present(data, deviceMessage) {
      stop();
      const complete = data.total > 0 && data.stored === data.total;
      if (data.ready) offer("Generate image");
      else if (complete) offer("Check model & generate");
      else if (data.stored) offer("Resume download & generate", true, deviceMessage);
      else offer(model.download, true, deviceMessage);
      const missing = data.total - data.stored;
      note.textContent = data.blob
        ? dimensions(data.width ?? data.size, data.height ?? data.size) + " PNG. " + model.created
        : data.ready
          ? (model.compact ? "Model ready. " : "Ready to generate for free. ") + privacyNote()
          : complete
            ? "Model files found. We’ll check them locally and ask before downloading repairs."
            : (data.stored >= 1e6 && missing > 0
              ? "About " + amount(missing) + " left to store. Allow " + amount(missing + missing / 10) +
                " free including extra room. Downloads can use up to " + model.size + " with repairs."
              : model.storage) +
              (delivery === "direct" ? " Files come from Hugging Face." : "");
    }
    try {
      w.postMessage({
        action,
        delivery,
        allowDownload,
        ...(action !== "inspect" && { revision }),
        ...(action === "generate" && {
          ...composition.options(),
          ...(allowEditDownload && { allowEditDownload: true }),
          handheld: handheld(),
          prompt: field.value.trim(),
          retain,
        }),
      });
      watch(note.textContent);
    } catch {
      fail("Couldn’t start the image engine. Try again.");
    }
  }
  run("inspect");
  return {
    dispose() {
      disposed = true;
      composition.dispose();
      life.abort();
      release();
      stop();
      result = null;
      for (const { url } of Object.values(choices)) if (url) URL.revokeObjectURL(url);
      if (url) URL.revokeObjectURL(url);
    },
    modelRemoved() {
      release();
      if (edit) edit = { ...edit, stored: 0, ready: false };
      removed();
    },
    applyInput({ text }) {
      if (text) field.value = text;
    },
  };
}
