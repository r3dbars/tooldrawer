import { el, editor, button, line, save } from "./controls.js";
import { MAX_UPSCALE_MB, MAX_UPSCALE_PIXELS, MAX_UPSCALE_SIDE } from "./limits.js";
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
  const size = el("select", "studio-btn");
  size.setAttribute("aria-label", "Image dimensions");
  for (const side of [512, 1024]) {
    const option = el("option", "", side + " × " + side + (side === 1024 ? " · Slower" : ""));
    option.value = String(side);
    size.append(option);
  }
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
  const download = button("Save PNG", () => save(result, filename));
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
    result,
    url,
    engineURL,
    disposed = false;
  picture.hidden = download.hidden = upscale.hidden = remove.hidden = cancel.hidden = true;
  panel.append(
    field,
    line(size, submit, example, cancel),
    note,
    transfer,
    picture,
    line(download, upscale, remove),
  );
  container.append(panel);
  function stop() {
    worker?.terminate();
    worker = null;
    onBusyChange(false);
    transfer.replaceChildren();
    cancel.hidden = true;
    upscale.disabled = false;
    example.disabled =
      submit.disabled =
      field.disabled = size.disabled =
      remove.disabled =
        false;
  }
  async function run(action) {
    const prompt = field.value.trim();
    if (action === "generate" && !prompt) {
      note.textContent = "Describe your picture first, or try an example.";
      field.focus();
      return;
    }
    if (worker) return;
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
    const w = (worker = new Worker(engineURL));
    upscale.disabled = true;
    example.disabled =
      submit.disabled =
      field.disabled = size.disabled =
      remove.disabled =
        true;
    cancel.hidden = action !== "generate";
    if (!cancel.hidden) onBusyChange(true);
    const fail = (message) => {
      if (worker !== w) return;
      stop();
      note.textContent = message;
      submit.textContent = "Check model";
      submit.onclick = () => {
        submit.onclick = () => run("generate");
        run("inspect");
      };
    };
    w.onerror = () =>
      fail("The image engine stopped. Close other GPU apps and try again.");
    w.onmessage = ({ data }) => {
      if (worker !== w) return;
      if (data.error) return fail(data.error);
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
      }
      stop();
      remove.hidden = !data.stored;
      submit.textContent = data.ready
        ? "Generate image"
        : data.stored
          ? "Resume download & generate"
          : "Download 16 GB & generate";
      note.textContent = data.blob
        ? data.size + " × " + data.size + " PNG · Created on this device"
        : data.ready
          ? "FLUX.2 [klein] 4B is saved in this browser. Your prompt stays here."
          : "FLUX.2 [klein] 4B · 16 GB in this browser. Use a high-memory desktop with WebGPU. Your prompt stays here.";
      if (data.blob && openLocal && upscale.hidden)
        note.textContent += " · Too large for Image Upscaler";
    };
    w.postMessage({ action, prompt, size: Number(size.value) });
  }
  run("inspect");
  return {
    dispose() {
      disposed = true;
      stop();
      if (engineURL) URL.revokeObjectURL(engineURL);
      if (url) URL.revokeObjectURL(url);
    },
    applyInput({ text }) {
      if (text) field.value = text;
    },
  };
}
