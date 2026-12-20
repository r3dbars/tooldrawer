// A focus-only "Skip to …" link, first in Tab order, that jumps past the nav
// straight to the page's working controls: the tool, the /tools search, or
// the home samples. Does nothing when the page already has a skip link.
const TARGETS = [
  ["#tool-panels", "Skip to tool"],
  ["main #tools.grid", "Skip to tools"],
  ['input[type="search"][aria-controls="tools"]', "Skip to search"],
  ["body#top #stage", "Skip to samples"],
];
const FOCUSABLE =
  'input:not([type=hidden]),textarea,select,button,a[href],[tabindex]:not([tabindex="-1"]),[contenteditable=""],[contenteditable=true]';

export function installSkip(doc = document) {
  const { body } = doc;
  if (!body || doc.getElementById("td-skip")) return () => {};
  if (doc.querySelector('a[href^="#"]:is(.skip-link,.skip-to,[data-skip-link])')) return () => {};
  const hit = TARGETS.map(([sel, text]) => [doc.querySelector(sel), text]).find(([el]) => el);
  if (!hit) return () => {};
  const [region, text] = hit;

  const link = doc.createElement("a");
  link.id = "td-skip";
  link.className = "td-skip";
  link.href = "#";
  link.textContent = text;
  const shown = (el) => !el.disabled && !el.closest("[hidden],[inert]") && el.getClientRects().length;
  const onClick = (e) => {
    e.preventDefault();
    const goal = region.matches(FOCUSABLE) ? region : [...region.querySelectorAll(FOCUSABLE)].find(shown);
    const el = goal || region;
    if (!goal && !el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "nearest" });
  };
  link.addEventListener("click", onClick);
  body.prepend(link);
  return () => {
    link.removeEventListener("click", onClick);
    link.remove();
  };
}
