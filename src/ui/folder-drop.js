function isFolder(item) {
  if (item.kind !== "file") return false;
  try {
    return (item.getAsEntry?.() ?? item.webkitGetAsEntry?.())?.isDirectory;
  } catch {
    return false; // Keep ordinary file drops working if entry access is blocked.
  }
}

export function watchFolderDrops(state, hostNotice) {
  const hint = "Folders aren’t supported. Open the folder and drop one file.";
  const status = document.getElementById("hostStatus");
  const clear = () => {
    if (status.textContent === hint) hostNotice("");
  };

  // Capture before a tool can take a folder placeholder or part of a mixed drop.
  window.addEventListener("drop", e => {
    const data = e.dataTransfer;
    if (!Array.from(data?.items || []).some(isFolder)) {
      if (data?.files?.length) return clear();
      // A folder can also arrive as a Files drop with no accessible files.
      if (!Array.from(data?.types || []).includes("Files")) return;
    }

    e.preventDefault();
    e.stopPropagation();
    // Let the target clear its drag highlight without opening anything.
    e.target.dispatchEvent(new Event("dragleave", { bubbles: true }));
    if (state.modalOpen || state.drawerOpen || document.querySelector("dialog[open]")) return;
    hostNotice(hint, true);
    status.scrollIntoView?.({ block: "nearest" });
    window.addEventListener("click", clear, { capture: true, once: true });
  }, true);
}
