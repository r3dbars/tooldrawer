import { button, el, line } from "../tools/controls.js";

const states = {
  ready: "Ready",
  partial: "Partly downloaded",
  unchecked: "Not yet verified",
  unknown: "Storage unavailable",
};

function size(bytes) {
  return bytes < 1000 ? bytes + " B" : bytes < 1e6 ? +(bytes / 1e3).toFixed(1) + " KB" :
    bytes < 1e9 ? +(bytes / 1e6).toFixed(1) + " MB" : +(bytes / 1e9).toFixed(2) + " GB";
}

// The host owns cache keys, active jobs and any shared files. Only hand it
// the confirmed inventory ID. No model identifiers belong in control labels.
export function mountModelStorage(container, { listLocalModels, removeModel }, active = () => true) {
  const view = el("section", "studio");
  const status = el("p", "note");
  status.setAttribute("role", "status");
  status.tabIndex = -1;
  const list = el("ul");
  const retry = button("Check again", () => refresh());
  retry.dataset.tdControl = "studio.retry";
  retry.hidden = true;
  const writable = typeof removeModel === "function";
  view.append(el("h2", "", "Models in this browser"),
    el("p", "note", writable
      ? "Removing a model keeps your saved files. Tools that use it will need to download it again."
      : "You can check saved models here. Individual removal is unavailable."),
    status, list, retry);
  container.replaceChildren(view);

  let busy = false;
  const current = () => active() && container.firstChild === view;

  function row({ id, label, stored, total, state, canRemove = true }) {
    const item = el("li");
    item.append(el("strong", "", label));
    const known = state !== "unknown";
    let amount = size(stored);
    if (total > stored) {
      // Rounding both numbers to the same GB value would suggest completion.
      amount = amount === size(total) ? stored + " of " + total + " bytes" : amount + " of " + size(total);
    }
    item.append(el("p", "note", states[state] + (known ? " · " + amount : "")));
    if (state === "partial" && total > stored) {
      const progress = el("progress");
      progress.max = total;
      progress.value = stored;
      progress.setAttribute("aria-label", label + " saved in this browser");
      item.append(progress);
    }
    if (known && stored > 0 && writable && canRemove) {
      const remove = button("Remove", () => {
        if (busy || !current() || !list.contains(remove)) return;
        const keep = button("Keep", () => {
          actions.replaceChildren(remove);
          remove.focus();
        });
        keep.dataset.tdControl = "app.clear_cache_cancel";
        const confirm = button("Remove model", () => {
          if (list.contains(confirm)) return refresh({ id, label });
        });
        confirm.dataset.tdControl = "app.clear_cache";
        confirm.setAttribute("aria-label", "Remove model " + label);
        actions.replaceChildren(el("span", "", "Remove " + label + " from this browser?"), keep, confirm);
        keep.focus();
      });
      remove.setAttribute("aria-label", "Remove " + label);
      const actions = line(remove);
      item.append(actions);
    } else if (known && stored > 0 && writable) {
      item.append(el("span", "note", "Individual removal unavailable"));
    }
    return item;
  }

  async function refresh(target) {
    if (busy || !current()) return;
    busy = true;
    if (target || !retry.hidden) status.focus();
    retry.hidden = true;
    list.replaceChildren();
    list.setAttribute("aria-busy", "true");
    let failed = false;
    try {
      if (target) {
        status.textContent = "Removing " + target.label + "…";
        try {
          await removeModel(target.id);
        } catch {
          failed = true;
        }
        if (!current()) return;
      }
      status.textContent = "Checking storage…";
      const models = await listLocalModels();
      if (!current()) return;
      const saved = models.filter(model => model.state !== "missing");
      list.replaceChildren(...saved.map(row));
      retry.hidden = !saved.some(model => model.state === "unknown");
      let message = "";
      if (target) {
        const remaining = saved.find(model => model.id === target.id);
        if (failed || remaining?.state === "unknown") {
          message = "Couldn’t confirm removal. Check storage again.";
          retry.hidden = false;
        } else if (remaining) {
          retry.hidden = false;
          message = "Some files for " + target.label + " remain. Check storage again.";
        } else {
          message = "Removed " + target.label + " from this browser.";
        }
      }
      status.textContent = message || (saved.length ? "Storage checked." : "No models saved in this browser.");
    } catch {
      if (!current()) return;
      status.textContent = target ? "Couldn’t confirm removal. Check storage again." : "Couldn’t check storage. Try again.";
      retry.hidden = false;
    } finally {
      list.setAttribute("aria-busy", "false");
      busy = false;
    }
  }

  refresh();
  return () => { if (container.firstChild === view) view.remove(); };
}
