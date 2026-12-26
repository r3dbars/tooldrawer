import { button, el, line, resetPicker } from "./controls.js";

// Keep the small, fast option first. Only expose shapes the engine can render.
export const formats = [
  [512, 512, "Quick square"],
  [1024, 1024, "Large square"],
  [1024, 768, "Landscape"],
  [768, 1024, "Portrait"],
  [1024, 576, "Wide"],
  [576, 1024, "Tall"],
];

export function imageComposition(field, note, { editing = false, shapes = formats } = {}) {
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
  let file, version = 0, disposed = false;
  let input = el("input");
  input.type = "file";
  input.accept = "image/jpeg,image/png,image/webp";
  const pick = button("Add reference", () => input.click());
  const remove = button("Remove reference", () => set(null));
  function set(next) {
    version++;
    if (file) URL.revokeObjectURL(preview.src);
    file = next;
    reference.hidden = preview.hidden = remove.hidden = !file;
    if (file) preview.src = URL.createObjectURL(file);
    else preview.removeAttribute("src");
    pick.textContent = file ? "Replace image" : "Add reference";
    field.placeholder = file ? "Describe what to change" : "Describe your image";
    field.setAttribute("aria-label", field.placeholder);
  }
  input.onchange = async () => {
    const next = input.files[0];
    input = resetPicker(input);
    if (!next || disposed) return;
    const current = ++version;
    try {
      if (next.size > 32 * 1024 ** 2) throw Error("Choose an image under 32 MB.");
      if (!["image/png", "image/jpeg", "image/webp"].includes(next.type))
        throw Error("Choose a PNG, JPEG or WebP image.");
      const bitmap = await createImageBitmap(next);
      const pixels = bitmap.width * bitmap.height;
      bitmap.close();
      if (pixels > 24000000) throw Error("Choose a picture under 24 megapixels.");
      if (current !== version || disposed) return;
      set(next);
      field.focus();
    } catch (e) {
      if (current === version && !disposed)
        note.textContent = e.name === "Error" ? e.message : "Could not read that picture. Try another image.";
    }
  };
  const reference = line(preview, remove);
  set(null);
  input.hidden = true;
  const controls = editing ? line(size, input, pick) : line(size);
  return {
    controls, reference, size,
    options() {
      const [width, height] = size.value.split("x").map(Number);
      return { width, height, ...(file ? { reference: file } : {}) };
    },
    setBusy(busy) {
      if (busy) version++;
      input.disabled = size.disabled = pick.disabled = remove.disabled = busy;
    },
    dispose() {
      disposed = true;
      input.onchange = null;
      set(null);
    },
  };
}
