import { imageComposition } from "./image-composition.js";
import { el, editor, button, line, save } from "./controls.js";
import { MAX_UPSCALE_MB, MAX_UPSCALE_PIXELS, MAX_UPSCALE_SIDE } from "./limits.js";
import { handheld, limitedDevice } from "./device.js";
import { showTransfer } from "../ui/components/model-progress.js";

const filename = "tooldrawer-image.png";

export function createImageTool({ container, onBusyChange, openLocal }) {
  const panel = el("div", "studio");
  const field = editor("", "Describe your image");
  field.rows = 4;
  field.maxLength = 1200;
  field.style.cssText =
    "width:100%;min-height:7rem;max-height:14rem;padding:16px;resize:vertical";
  const note = el("div", "note", "Checking this browser…");
  note.role = "status";
  const composition = imageComposition(field, note, { editing: true });
  const transfer = el("div");
  const picture = el("img");
  picture.style.cssText =
    "width:min(100%,512px);height:auto;border-radius:14px;align-self:center";
  picture.alt = "Generated preview";
  const submit = button("Generate image", () => run("generate"), true);
  const example = button("Try an example", () => {
    field.value =
      "A tiny red fox with a fluffy white tail curled up asleep on a mossy tree stump in a pine forest. Soft warm sunset, whimsical storybook watercolor illustration on textured ivory paper.";
    field.focus();
  });
  const cancel = button("Cancel", () => {
    stop();
    run("inspect");
  });
  const download = button("Save PNG", async () => {
    try { return await save(result, filename); }
    catch { note.textContent = "Couldn’t save the PNG. Allow downloads and try again."; }
  });
  const upscale = button("Upscale PNG", () => {
    if (disposed || worker || upscale.hidden) return;
    try {
      openLocal("upscale", new File([result], filename, { type: "image/png" }));
    } catch {
      note.textContent = "Couldn’t open Image Upscaler. Try again or save the PNG.";
    }
  });
  const remove = button("Remove model", () => {
    if (
      window.confirm(
        "Remove the image model from this browser? Your saved pictures will stay.",
      )
    )
      run("remove");
  });
  let worker,
    idle,
    pressure = false,
    revision,
    result,
    url,
    engineURL,
    disposed = false;
  picture.hidden = download.hidden = upscale.hidden = remove.hidden = cancel.hidden = true;
  panel.append(
    field,
    composition.controls,
    composition.reference,
    line(submit, example, cancel),
    note,
    transfer,
    picture,
    line(download, upscale, remove),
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
      note.textContent = "Generation stopped. Try again.";
    }
  }
  const life = new AbortController();
  const options = { signal: life.signal };
  document.addEventListener?.("visibilitychange", hide, options);
  window.addEventListener?.("pagehide", interrupt, options);
  window.addEventListener?.("memorypressure", interrupt, options);
  composition.size.addEventListener?.("change", release, options);

  function stop() {
    worker?.terminate();
    worker = null;
    composition.setBusy(false);
    onBusyChange(false);
    transfer.replaceChildren();
    cancel.hidden = true;
    upscale.disabled = false;
    example.disabled =
      submit.disabled =
      field.disabled =
      remove.disabled =
        false;
  }
  function offer(label, allowDownload = false) {
    submit.textContent = label;
    submit.onclick = () => run("generate", allowDownload);
  }
  async function run(action, allowDownload = false) {
    if (disposed || worker) return;
    if (action === "generate" && !field.value.trim()) {
      note.textContent = "Describe your picture first, or try an example.";
      field.focus();
      return;
    }
    if (action !== "generate") release();
    if (!engineURL) {
      example.disabled = submit.disabled = true;
      try {
        const response = await fetch("/flux/engine.js");
        if (!response.ok) throw Error();
        const code = await response.blob();
        if (disposed) return;
        engineURL = URL.createObjectURL(code);
      } catch {
        note.textContent =
          "Reload the page to try loading the image engine again.";
        return;
      }
    }
    upscale.disabled = true;
    const retain = !pressure && !document.hidden && !limitedDevice();
    const w = (worker = idle ?? new Worker(engineURL));
    idle = null;
    example.disabled =
      submit.disabled =
      field.disabled =
      remove.disabled =
        true;
    composition.setBusy(true);
    cancel.hidden = action !== "generate";
    if (!cancel.hidden) onBusyChange(true);
    const fail = (message, recovery) => {
      if (worker !== w) return;
      stop();
      note.textContent = message;
      // Even a worker crash before its first progress report may leave parts.
      if (allowDownload) remove.hidden = false;
      if (recovery === "needs_download") {
        offer("Download or repair & generate", true);
      } else {
        submit.textContent = "Check model";
        submit.onclick = () => run("inspect");
      }
    };
    w.onerror = w.onmessageerror = () =>
      fail("The image engine stopped. Close other GPU apps and try again.");
    w.onmessage = ({ data }) => {
      // Expiry may already have been queued when this job claimed the worker.
      if (worker !== w || data.released) return;
      if (data.error) return fail(data.error, data.code);
      if (data.transfer) return showTransfer(transfer, data.transfer);
      if (data.status) {
        transfer.replaceChildren();
        note.textContent = data.status;
        return;
      }
      if (data.blob) {
        URL.revokeObjectURL(url);
        result = data.blob;
        picture.src = url = URL.createObjectURL(result);
        picture.hidden = download.hidden = false;
        // Hand off the original or keep it here. Never shrink it to fit.
        const { width = data.size, height = data.size } = data;
        upscale.hidden =
          !openLocal ||
          !(width > 0 && height > 0) ||
          Math.max(width, height) > MAX_UPSCALE_SIDE ||
          width * height > MAX_UPSCALE_PIXELS ||
          result.size > MAX_UPSCALE_MB * 1e6;
        // A staged retry succeeded. Avoid repeating the memory failure.
        if (!composition.options().reference && retain && data.resident === false) pressure = true;
        if (data.resident && !document.hidden && !pressure) park(w);
      }
      stop();
      if (data.revision) revision = data.revision;
      remove.hidden = !data.stored;
      const complete = data.total > 0 && data.stored === data.total;
      if (data.ready) offer("Generate image");
      else if (complete) offer("Check model & generate");
      else if (data.stored) offer("Resume download & generate", true);
      else offer("Download 16 GB & generate", true);
      note.textContent = data.blob
        ? data.width + " × " + data.height + " PNG · Created on this device"
        : data.ready
          ? "FLUX.2 [klein] 4B is saved in this browser. Your prompt stays here."
          : "FLUX.2 [klein] 4B · 16 GB in this browser. Use a high-memory desktop with WebGPU. Your prompt stays here.";
      if (data.blob && openLocal && upscale.hidden)
        note.textContent += " · Too large for Image Upscaler";
    };
    w.postMessage({
      action,
      allowDownload,
      ...(action === "remove" && { revision }),
      ...(action === "generate" && {
        ...composition.options(),
        handheld: handheld(),
        prompt: field.value.trim(),
        retain,
      }),
    });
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
      if (engineURL) URL.revokeObjectURL(engineURL);
      if (url) URL.revokeObjectURL(url);
    },
    applyInput({ text }) {
      if (text) field.value = text;
    },
  };
}
