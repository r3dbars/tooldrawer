import { button, el, line } from "../../src/tools/controls.js";
import { count, limit, historyStore, imageOnly, prepend } from "./storage.mjs";

// Mount once per panel. The parent owns the current result and its Save PNG
// action. Reopening passes a Blob, never a temporary preview URL.
export function mountHistory(host, reopen, store = historyStore) {
  const root = el("section", "studio");
  root.setAttribute("aria-label", "Image history");
  const toggle = el("input");
  toggle.type = "checkbox";
  toggle.autocomplete = "off";
  const label = el("label");
  label.append(toggle, " Keep new images in this browser");
  const notice = el("p", "note",
    `Keep up to ${count} PNGs or ${limit / 1048576} MiB. Oldest images drop off first. Prompts and source files stay out of history. Anyone using this browser profile can see saved images. Turning this off or reloading stops new saves and hides existing images. Use Clear history to delete them.`);
  const status = el("div", "note");
  status.setAttribute("role", "status");
  const list = el("div");
  const clear = button("Clear history", () => {
    clear.hidden = true;
    confirmation.hidden = false;
    cancel.focus();
  });
  const cancel = button("Cancel", () => {
    confirmation.hidden = true;
    clear.hidden = false;
    clear.focus();
  });
  const confirm = button("Delete all images", () => {
    confirmation.hidden = true;
    return run("Clearing history…", () => store(() => []), true);
  });
  const confirmation = el("div");
  confirmation.append(line(cancel, confirm));
  clear.hidden = confirmation.hidden = true;
  const manage = button("Show saved images", () => show(!visible));
  root.append(label, notice, status, list, clear, confirmation, manage);
  host.append(root);

  // A restored form value must never authorize a write. Viewing and deleting
  // old results are available without opting in again.
  let enabled = false, visible = false, disposed = false, pending = Promise.resolve();
  let session = new AbortController();
  toggle.checked = false;
  const previews = new Map();
  function render(rows) {
    const ids = new Set(rows.map(row => row.id));
    for (const [id, preview] of previews) {
      if (ids.has(id)) continue;
      URL.revokeObjectURL(preview.url);
      previews.delete(id);
    }
    const nodes = rows.map(({ id, png }, index) => {
      if (!previews.has(id)) {
        const url = URL.createObjectURL(png);
        const image = el("img");
        image.width = image.height = 96;
        image.style.objectFit = "contain";
        image.loading = "lazy";
        image.alt = "";
        image.src = url;
        const open = button("Reopen", async () => {
          if (!previews.has(id) || disposed) return;
          const current = session;
          try { await reopen(png); }
          catch {
            if (current === session && !disposed) status.textContent = "Couldn’t reopen this image.";
          }
        });
        open.prepend(image);
        const remove = button("Delete", () => run("Deleting image…",
          () => store(saved => saved.filter(row => row.id !== id)), true));
        previews.set(id, { url, open, remove, node: line(open, remove) });
      }
      const { open, remove, node } = previews.get(id);
      open.setAttribute("aria-label", `Reopen image ${index + 1}`);
      remove.setAttribute("aria-label", `Delete image ${index + 1}`);
      return node;
    });
    list.replaceChildren(...nodes);
    clear.hidden = !rows.length;
    confirmation.hidden = true;
  }

  function run(message, work, deleting = false) {
    if (disposed || !visible) return Promise.resolve(false);
    const { signal } = session;
    status.textContent = message;
    pending = pending.then(async () => {
      // An explicit deletion still takes effect if the panel closes.
      if (signal.aborted && !deleting) return false;
      try {
        const rows = await work(signal);
        if (signal.aborted) return false;
        render(rows);
        const kib = Math.ceil(rows.reduce((sum, row) => sum + row.png.size, 0) / 1024);
        status.textContent = rows.length
          ? `${rows.length} saved ${rows.length === 1 ? "image" : "images"} in this browser. ${kib} KiB used.`
          : "No saved images yet.";
        return true;
      } catch (error) {
        if (!signal.aborted) {
          clear.hidden = !previews.size;
          status.textContent = deleting ? "Couldn’t delete saved images. Try again."
            : error?.name === "QuotaExceededError"
            ? "Browser storage is full. Use Save PNG to keep this image."
            : "Couldn’t update history. You can still use Save PNG.";
        }
        return false;
      }
    });
    return pending;
  }

  function show(value) {
    if (disposed) return;
    session.abort();
    session = new AbortController();
    visible = value;
    manage.hidden = enabled;
    manage.textContent = visible ? "Hide saved images" : "Show saved images";
    render([]);
    status.textContent = "";
    if (visible) return run("Opening history…", () => store());
  }
  toggle.onchange = () => {
    enabled = toggle.checked;
    return show(enabled);
  };
  return {
    // Capture consent when a job starts. An opt-in during generation is
    // for the next job, even if someone turned history off and back on.
    beginImage() {
      const started = enabled && session;
      return blob => {
        if (started !== session || disposed) return Promise.resolve(false);
        if (blob?.size > limit) {
          status.textContent = "This image is too large for history. Use Save PNG to keep it.";
          return Promise.resolve(false);
        }
        return run("Saving image here…", async signal => {
          const png = await imageOnly(blob);
          if (signal.aborted) return [];
          return store(rows => prepend(rows, png), signal);
        });
      };
    },
    dispose() {
      disposed = true;
      session.abort();
      toggle.onchange = null;
      render([]);
      root.remove();
    },
  };
}
