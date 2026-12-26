import { button, el, line, save } from "../../src/tools/controls.js";
import { imageComposition } from "../../src/tools/image-composition.js";
import { parseSeed, variations } from "./variations.mjs";

export function mountVariations(root, { generate = variations, download = save } = {}) {
  const prompt = el("textarea");
  const description = el("label", "", "What should change?");
  description.append(prompt);
  prompt.maxLength = 1200;
  prompt.value = "Keep the main subject and framing. Try different lighting and colors.";
  const note = el("p");
  note.setAttribute("role", "status");
  const picker = imageComposition(prompt, note, {
    editing: true,
    onChecking(checking) { start.disabled = checking || !picker.hasReference; },
    onReferenceChange() { start.disabled = !picker.hasReference; },
  });
  const seed = el("input");
  seed.inputMode = "numeric";
  seed.size = 10;
  seed.value = String(crypto.getRandomValues(new Uint32Array(1))[0]);
  const label = el("label", "", "First seed ");
  label.append(seed);
  const repeat = el("details");
  repeat.append(el("summary", "", "Repeat a set"), label,
    el("p", "", "Use the same picture, description, size and first seed. A seed repeats the starting noise. The final pixels can differ."));
  const gallery = el("div", "gallery");
  const urls = [];
  let active, plan;
  const start = button("Make 3 variations", run, true);
  const cancel = button("Cancel", () => active?.abort());
  const clear = button("Clear set", reset);

  function controls() {
    prompt.disabled = seed.disabled = Boolean(plan);
    start.textContent = plan ? "Resume" : "Make 3 variations";
    start.hidden = urls.length === 4;
    start.disabled = Boolean(active) || !picker.hasReference || urls.length === 4;
    cancel.hidden = !active;
    clear.hidden = !plan || Boolean(active);
  }

  function reset() {
    active?.abort();
    if (plan && urls.length === 4) seed.value = String((plan.seed + 3) >>> 0);
    active = plan = null;
    gallery.replaceChildren();
    for (const url of urls) URL.revokeObjectURL(url);
    urls.length = 0;
    picker.setBusy(false);
    note.textContent = "";
    controls();
  }

  function show(blob, result) {
    const card = el("div");
    const image = el("img");
    image.alt = result ? "Variation " + urls.length : "Original";
    image.src = URL.createObjectURL(blob);
    urls.push(image.src);
    const inspect = el("a", "", "View full size");
    inspect.href = image.src;
    inspect.target = "_blank";
    inspect.rel = "noopener";
    card.append(el("strong", "", result ? "Seed " + result.seed : "Original"), image, inspect);
    if (result) {
      const feedback = el("span");
      feedback.setAttribute("role", "status");
      const keep = button("Save PNG", async () => {
        keep.disabled = true;
        try {
          if (!await download(blob, result.name)) throw Error();
          feedback.textContent = "Download started";
        } catch {
          feedback.textContent = "Couldn’t save. Try again.";
        } finally {
          keep.disabled = false;
        }
      });
      keep.setAttribute("aria-label", "Save PNG for seed " + result.seed);
      card.append(line(keep, feedback));
    }
    gallery.append(card);
  }

  async function run() {
    if (start.disabled || active) return;
    if (!plan) {
      if (!prompt.value.trim()) {
        note.textContent = "Describe what to change.";
        return prompt.focus();
      }
      try {
        plan = { ...picker.options(), prompt: prompt.value.trim(), seed: parseSeed(seed.value) };
      } catch (error) {
        repeat.open = true;
        note.textContent = error.message;
        seed.focus();
        return;
      }
      picker.setBusy(true);
      show(plan.reference);
    }
    const controller = active = new AbortController();
    controls();
    function status(text) {
      if (active === controller) note.textContent = "Picture " + urls.length + " of 3 · " + text;
    }
    status("Checking saved model…");
    const done = urls.length - 1;
    try {
      const request = { ...plan, seed: (plan.seed + done) >>> 0, count: 3 - done };
      for await (const result of generate(request, { signal: controller.signal, status })) {
        if (active !== controller) return;
        show(result.blob, result);
      }
      if (active === controller) note.textContent = "Compare the details. Save your picks before clearing the set.";
    } catch (error) {
      if (active === controller) note.textContent = controller.signal.aborted ? "Stopped. Resume to finish this set."
        : error.message || "Couldn’t make a variation.";
    } finally {
      if (active === controller) {
        active = null;
        controls();
      }
    }
  }
  controls();
  root.replaceChildren(picker.controls, picker.reference, description, repeat, line(start, cancel, clear), note, gallery);
  return () => {
    reset();
    picker.dispose();
    root.replaceChildren();
  };
}
