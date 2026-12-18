import { control } from "../metrics.js";

// Keyboard travel for the /tools directory: "/" or Cmd/Ctrl+K focuses search,
// Down moves into the visible tool links, arrows travel among them, Escape
// returns to search and then clears it through the page's own input filter.
export function installDirectory(doc = document) {
  const win = doc.defaultView;
  if (!win || win.location.pathname !== "/tools") return () => {};
  const input = doc.querySelector('input[type="search"][aria-controls="tools"]');
  const grid = doc.getElementById("tools");
  if (!input || !grid) return () => {};

  const links = () =>
    [...grid.querySelectorAll("a.tool")].filter((a) => !a.hidden && a.getClientRects().length);
  const typing = (el) => el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  const focusSearch = () => {
    input.focus();
    input.select();
  };
  const clear = () => {
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  // Columns in the current grid row, so Up/Down move by row.
  const columns = (list) => {
    const top = list[0]?.offsetTop;
    const n = list.findIndex((a) => a.offsetTop !== top);
    return n > 0 ? n : list.length || 1;
  };

  const onKey = (e) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    const t = e.target;
    const mod = e.metaKey || e.ctrlKey;

    if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      control("atelier.directory_search_shortcut");
      return focusSearch();
    }
    if (e.key === "/" && !mod && !e.altKey && !typing(t)) {
      e.preventDefault();
      control("atelier.directory_search_shortcut");
      return focusSearch();
    }
    if (mod || e.altKey || e.shiftKey) return;

    if (t === input) {
      if (e.key === "ArrowDown") {
        const first = links()[0];
        if (first) {
          e.preventDefault();
          first.focus();
        }
      } else if (e.key === "Escape" && input.value) {
        e.preventDefault();
        control("atelier.directory_search_clear");
        clear();
      }
      return;
    }

    if (!(t instanceof win.HTMLAnchorElement) || !grid.contains(t)) return;
    const list = links();
    const i = list.indexOf(t);
    if (i < 0) return;
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns(list), ArrowUp: -columns(list) }[e.key];
    if (e.key === "Escape") {
      e.preventDefault();
      return focusSearch();
    }
    if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      return list[e.key === "Home" ? 0 : list.length - 1].focus();
    }
    if (!step) return;
    e.preventDefault();
    const next = i + step;
    if (next < 0) return focusSearch();
    list[Math.min(next, list.length - 1)].focus();
  };

  doc.addEventListener("keydown", onKey);
  return () => doc.removeEventListener("keydown", onKey);
}
