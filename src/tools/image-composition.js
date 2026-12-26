import { button, el, line, resetPicker } from "./controls.js";
import { imageSize } from "./local-vision.js";

const types = ["image/jpeg", "image/png", "image/webp"];
const unreadable = "Could not read that picture. Try another image.";
const formatError = "Choose a PNG, JPEG or WebP image.";

function dimensionsError({ width, height }) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return unreadable;
  if (width * height > 24000000) return "Choose a picture up to 24 megapixels.";
  // The edit engine fits the reference into one megapixel before cropping to a 16px grid.
  const scale = Math.min(1, 1024 / Math.sqrt(width * height));
  if (Math.min(width, height) < 16 || Math.round(Math.min(width, height) * scale) < 16)
    return "Choose a less narrow picture with at least 16 pixels on each side.";
}

async function checkReference(file, current) {
  if (!types.includes(file.type)) return formatError;
  if (!file.size) return unreadable;
  if (file.size > 32 * 1024 ** 2) return "Choose an image up to 32 MB.";
  // Check the signature as well as the picker MIME type before decoding.
  const bytes = new Uint8Array(await file.slice(0, 512 * 1024).arrayBuffer());
  if (!current()) return;
  const header = imageSize(bytes);
  if (!header) return unreadable;
  // imageSize also recognizes GIF. Match only the three supported signatures.
  const type = { 0xff: "image/jpeg", 0x89: "image/png", 0x52: "image/webp" }[bytes[0]];
  if (type !== file.type) return formatError;
  const error = dimensionsError(header);
  if (error) return error;
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    return dimensionsError(bitmap);
  } finally {
    bitmap.close();
  }
}

// Keep the small, fast option first. Only expose shapes the engine can render.
export const formats = [
  [512, 512, "Quick square"],
  [1024, 1024, "Large square"],
  [1024, 768, "Landscape"],
  [768, 1024, "Portrait"],
  [1024, 576, "Wide"],
  [576, 1024, "Tall"],
];

export function imageComposition(field, note, { editing = false, shapes = formats, onChecking } = {}) {
  const size = el("select", "studio-btn");
  size.setAttribute("aria-label", "Image dimensions");
  for (const [w, h, name] of shapes) {
    const option = el("option", "", name + " · " + w + " × " + h);
    option.value = w + "x" + h;
    size.append(option);
  }
  const preview = el("img");
  preview.alt = "Reference image";
  preview.width = preview.height = 60;
  preview.style.cssText = "border-radius:8px;object-fit:contain";
  let file, url, version = 0, disposed = false, pending = false;
  let message, previous, textOnly = false;
  let input = el("input");
  input.type = "file";
  input.accept = types.join(",");
  const pick = button("Add reference", () => {
    if (pending) cancel();
    else input.click();
  });
  const remove = button("Remove reference", () => {
    cancel();
    set(null);
    pick.focus();
  });
  // The generator also owns this status line. Leave newer model messages alone.
  function status(text) {
    if (!message || note.textContent !== message) previous = note.textContent;
    message = text;
    note.textContent = text || previous;
  }
  function checking(active) {
    if (pending !== active) onChecking?.(active);
    pending = active;
    pick.textContent = active ? "Cancel reference check" : file ? "Replace image" : "Add reference";
  }
  function cancel() {
    version++;
    checking(false);
    status("");
  }
  function set(next) {
    const nextURL = next && URL.createObjectURL(next);
    if (url) URL.revokeObjectURL(url);
    url = nextURL;
    file = next;
    preview.hidden = remove.hidden = !file;
    if (file) preview.src = url;
    else preview.removeAttribute("src");
    checking(false);
    show();
  }
  function show() {
    reference.hidden = !file || textOnly;
    field.placeholder = file && !textOnly ? "Describe what to change" : "Describe your image";
    field.setAttribute("aria-label", field.placeholder);
  }
  input.oncancel = cancel;
  input.onchange = async () => {
    if (disposed || input.disabled) return;
    const next = input.files[0];
    input = resetPicker(input);
    if (!next) return cancel();
    const id = ++version;
    const current = () => id === version && !disposed;
    checking(true);
    status("Checking reference image…");
    try {
      const error = await checkReference(next, current);
      if (!current()) return;
      if (error) return status(error);
      set(next);
      status("");
      field.focus();
    } catch {
      if (current()) status(unreadable);
    } finally {
      if (current()) checking(false);
    }
  };
  const reference = line(preview, remove);
  set(null);
  input.hidden = true;
  const controls = editing ? line(size, input, pick) : line(size);
  function setBusy(busy) {
    if (busy) cancel();
    input.disabled = size.disabled = pick.disabled = remove.disabled = busy || disposed;
  }
  return {
    controls, reference, size, setBusy,
    get pending() { return pending; },
    // Some engines only draw a 512 square from text. Keep the person's
    // reference and size for when they switch back.
    setTextOnly(active) {
      cancel();
      textOnly = controls.hidden = active;
      show();
    },
    options() {
      if (textOnly) return { width: 512, height: 512 };
      const [width, height] = size.value.split("x").map(Number);
      return { width, height, ...(file ? { reference: file } : {}) };
    },
    dispose() {
      disposed = true;
      setBusy(true);
      input.onchange = input.oncancel = null;
      set(null);
    },
  };
}
