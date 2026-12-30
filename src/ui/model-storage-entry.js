// Website only. The guide moves the entire cache row between the footer and
// How it works. Keep the disclosure with that row, including its listeners.
export function installModelStorage({ listLocalModels, removeModel, repairModel, load } = {}) {
  const clear = document.getElementById("clearCacheBtn");
  if (!clear || (!load && typeof listLocalModels !== "function")) return;

  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = "Saved models";
  const content = document.createElement("div");
  details.className = "saved-models";
  details.append(summary, content);
  clear.after(details);

  let dispose, revision = 0;
  function reset() {
    revision++;
    dispose?.();
    dispose = null;
    content.replaceChildren();
  }

  details.ontoggle = async () => {
    // Clear cache hides its button while asking and disables it while working.
    if (clear.hidden || clear.disabled) details.open = false;
    reset();
    if (!details.open) return;
    const request = revision;
    // The open property changes before the queued toggle event resets the view.
    const active = () => request === revision && details.open;
    const message = document.createElement("p");
    message.setAttribute("role", "status");
    content.append(message);
    message.textContent = "Opening saved models…";
    try {
      const { mountModelStorage } = await import("./model-storage.js");
      if (!active()) return;
      const adapter = load ? await load() : { listLocalModels, removeModel, repairModel };
      if (!active()) return;
      dispose = mountModelStorage(content, adapter, active);
    } catch {
      if (active()) message.textContent = "Couldn’t load saved models. Close and reopen to try again.";
    }
  };

  // Discard stale confirmations before a cache clear or when leaving Help.
  function collapse() {
    details.open = false;
    reset();
  }
  clear.addEventListener("click", collapse, true);
  document.addEventListener("td-cache-cleared", collapse);
  const closeHelp = event => {
    if (event.target.contains(details)) collapse();
  };
  document.addEventListener("close", closeHelp, true);
  return () => {
    collapse();
    clear.removeEventListener("click", collapse, true);
    document.removeEventListener("td-cache-cleared", collapse);
    document.removeEventListener("close", closeHelp, true);
    details.remove();
  };
}
