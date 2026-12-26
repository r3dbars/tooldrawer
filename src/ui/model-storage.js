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
export function mountModelStorage(container, { listLocalModels, removeModel, repairModel }, active = () => true) {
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

  const activity = el("div");
  view.append(activity);
  let busy = false, controller;
  const current = () => active() && container.firstChild === view;

  function row(entry) {
    const { id, label, stored, total, state, canRemove = true } = entry;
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
    const choices = [];
    function action(repair) {
      const verb = repair ? "Repair" : "Remove";
      const open = button(verb, () => {
        if (busy || !current() || !list.contains(open)) return;
        const keep = button(repair ? "Cancel" : "Keep", () => {
          actions.replaceChildren(...choices);
          open.focus();
        });
        keep.dataset.tdControl = repair ? "app.model_repair_cancel" : "app.clear_cache_cancel";
        const confirm = button(verb + " model", () => {
          if (list.contains(confirm)) return refresh({ id, label, repair, otherCopy: entry.otherCopy });
        });
        confirm.dataset.tdControl = repair ? "app.model_repair" : "app.clear_cache";
        confirm.setAttribute("aria-label", verb + " model " + label);
        const scope = entry.hasShared ? "files used only by " + label : label;
        const question = repair
          ? "Check " + scope + " (" + size(entry.repairBytes) + ") and download missing or damaged files?"
          : "Remove " + scope + " from this browser?";
        const notice = (entry.shared ? " Shared files stay in place." : "") +
          (entry.otherCopy ? " The other version stays in place." : "");
        actions.replaceChildren(el("span", "", question + notice), keep, confirm);
        keep.focus();
      });
      open.dataset.tdControl = repair ? "app.model_repair_open" : "app.model_remove_open";
      open.setAttribute("aria-label", verb + " " + label);
      return open;
    }
    if (known && writable && canRemove && (stored > 0 || entry.canRemove === true)) choices.push(action(false));
    if (known && entry.canRepair && typeof repairModel === "function") choices.push(action(true));
    const actions = choices.length && line(...choices);
    if (actions) item.append(actions);
    else if (known && writable) {
      item.append(el("span", "note", entry.shared ? "Shared files are kept for other tools." : "Individual removal unavailable"));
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
    let failure, result;
    const unconfirmed = target?.repair ? "Couldn’t confirm repair. Check storage again." : "Couldn’t confirm removal. Check storage again.";
    try {
      if (target) {
        try {
          if (target.repair) {
            status.textContent = "Checking " + target.label + "…";
            controller = new AbortController();
            const request = controller;
            const cancel = button("Cancel repair", () => request.abort());
            cancel.dataset.tdControl = "app.model_repair_cancel";
            const transfer = el("progress");
            transfer.hidden = true;
            transfer.setAttribute("aria-label", "Current file download");
            activity.replaceChildren(transfer, cancel);
            result = await repairModel(target.id, { signal: request.signal, progress(received, total) {
              if (!current() || request.signal.aborted) return;
              if (transfer.hidden) status.textContent = "Repairing " + target.label + "…";
              transfer.max = total;
              transfer.value = received;
              transfer.hidden = false;
            } });
          } else {
            status.textContent = "Removing " + target.label + "…";
            result = await removeModel(target.id);
          }
        } catch (error) {
          failure = error?.code || "unavailable";
        } finally {
          controller = undefined;
          activity.replaceChildren();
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
        if (failure || remaining?.state === "unknown" || (target.repair && !remaining)) {
          message = failure === "busy" ? "A tool or download is busy. Try again when it finishes." :
            failure === "cancelled" ? "Repair stopped. Completed files are kept." :
            failure === "stale" ? "Storage changed. Check the list before trying again." : unconfirmed;
          retry.hidden = false;
        } else if (target.repair) {
          message = result.repaired ? "Repaired " + result.repaired + (result.repaired === 1 ? " file" : " files") + " for " + target.label + "." :
            "Checked " + target.label + ". No repairs needed.";
          if (remaining.state === "partial") message += remaining.hasShared
            ? " Open the tool to finish downloading shared files." : " Some files are still missing.";
        } else if (result?.shared && remaining?.shared && !remaining.canRemove) {
          message = "Removed files used only by " + target.label + ". Shared files were kept.";
        } else if (target.otherCopy && remaining) {
          message = "Removed one version of " + target.label + ". The other version was kept.";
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
      status.textContent = target ? unconfirmed : "Couldn’t check storage. Try again.";
      retry.hidden = false;
    } finally {
      list.setAttribute("aria-busy", "false");
      busy = false;
    }
  }

  refresh();
  return () => { controller?.abort(); if (container.firstChild === view) view.remove(); };
}
