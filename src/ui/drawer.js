// Tool Drawer rendering: the category row, the result list, the keyboard row
// and the visual viewport fit. app.js owns opening, closing and choosing a
// tool; this module only draws what the shared state says.
import { assetBase } from "../tools/asset-base.js";
import { getIntentHelpers, loadIntentHelpers } from "./app-extras.js";
import { websiteApps, websiteArt, websiteIcon } from "../website.js";
import { directoryBuild } from "../edition.js";
import {
  TOOL_CATEGORIES,
  startingTools,
  toolById,
  toolInCategory,
} from "../tools/registry.js";

// Used only when the page is opened from a non-web origin (file://, about:srcdoc).
export const FALLBACK_ORIGIN = "https://tooldrawer.app";

export const site = typeof __SITE_BUILD__ !== "undefined";

export const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Only the active tool and visible drawer rows should request artwork.
export const toolIcon = id => {
  if (site && Object.hasOwn(websiteApps, id)) {
    return websiteArt(id);
  }
  const src = (site ? "" : assetBase) + websiteIcon(id);
  return `<img alt="" width="64" height="64" loading="lazy" decoding="async" src="${src}">`;
};

// Bind the drawer view to the shell state. Called once by app.js.
export function createDrawerView(state) {
  const drawerEl = document.getElementById("toolDrawer");
  const drawerSheet = document.getElementById("drawerSheet");
  const drawerCats = document.getElementById("drawerCats");
  const drawerList = document.getElementById("drawerList");
  const drawerCount = document.getElementById("drawerCount");
  const drawerBrowse = document.getElementById("drawerBrowse");
  const switchBtn = document.getElementById("toolSwitch");

  // Search loads on first use. Until then, or offline, the list keeps its order.
  let searchPending = null;
  function loadSearch() {
    if (getIntentHelpers() || searchPending) return;
    searchPending = loadIntentHelpers().then(() => {
      searchPending = null;
      if (state.drawerOpen && state.drawerQuery.trim()) {
        state.drawerKb = 0;
        syncDrawerCats();
        renderDrawerList();
      }
    }, () => { /* app-extras reported it. */ searchPending = null; });
  }
  // Warm search when the user reaches for the switcher.
  if (site && switchBtn) {
    for (const type of ["pointerenter", "focus"]) switchBtn.addEventListener(type, () => loadSearch(), { passive: true });
  }

  // Every tool stays listed. A search only moves the likely ones up.
  let found;

  function renderDrawerCats() {
    drawerCats.innerHTML = TOOL_CATEGORIES.filter(c => startingTools.some(t => toolInCategory(t, c.id))).map(
      (c) =>
        `<button type="button" class="dr-cat" data-cat="${escapeHtml(c.id)}" aria-pressed="false">${escapeHtml(
          c.label
        )}<span class="n"></span></button>`
    ).join("");
  }

  function syncDrawerCats() {
    // Before search loads, a typed request matches nothing, so Enter cannot open an unrelated tool.
    found = getIntentHelpers()?.rankTools(state.drawerQuery, startingTools) ??
      { tools: startingTools, matched: state.drawerQuery.trim() ? 0 : startingTools.length, message: "" };
    drawerCats.querySelectorAll("button[data-cat]").forEach((b) => {
      const cat = b.dataset.cat;
      b.setAttribute("aria-pressed", String(cat === state.drawerCat));
      b.querySelector(".n").textContent = startingTools.filter((t) => toolInCategory(t, cat)).length;
    });
  }

  function liveRow(t, i) {
    const active = t.id === state.activeTab;
    const spec = !site && [t.model, t.size].filter(Boolean).join(" \u00b7 ");
    return `<li><button type="button" class="dr-item" id="drawer-${escapeHtml(t.id)}" data-tool="${escapeHtml(
      t.id
    )}" data-i="${i}"${active ? ' aria-current="true"' : ""}>
    <span class="dr-ico">${toolIcon(t.id)}</span>
    <span class="dr-tx">
      <span class="dr-name"><b>${escapeHtml(t.label)}</b>${spec ? `<em>${escapeHtml(spec)}</em>` : ""}</span>
      ${site ? "" : `<span class="dr-blurb">${escapeHtml(t.blurb || t.shortDesc || "")}</span>`}
    </span>
  </button></li>`;
  }

  function renderDrawerList() {
    const live = found.tools.filter(t => toolInCategory(t, state.drawerCat));
    // Only likely tools in the chosen category count as matches.
    const matched = found.tools.slice(0, found.matched).filter(t => live.includes(t)).length;
    // A search that got a note is reported as a miss, so unmet demand still shows.
    state.drawerMatched = found.message ? 0 : matched;
    const count = live.length === 1 ? "1 tool" : live.length + " tools";
    drawerCount.textContent = [found.message, count].filter(Boolean).join(" ");
    drawerList.innerHTML = (found.message ? `<h3 class="dr-sec-hd">${escapeHtml(found.message)}</h3>` : "") +
      `<ul class="dr-list">${live.map(liveRow).join("")}</ul>`;
    drawerList.scrollTop = 0;
    setDrawerKb(state.drawerKb, { scroll: false });
    if (!matched) {
      // Nothing to suggest, so Enter opens nothing until a row is chosen.
      drawerList.querySelector(".kb")?.classList.remove("kb");
      state.drawerKb = -1;
    }
  }

  function setDrawerKb(i, { focusItem = false, scroll = true, announce = false } = {}) {
    const items = drawerList.querySelectorAll("button.dr-item[data-tool]");
    const next = Math.min(items.length - 1, Math.max(0, i));
    state.drawerKb = next;
    if (next < 0) return;
    // Keep the list to one Tab stop. The rows remain native buttons, and
    // arrow keys can move the selection without taking focus from search.
    items.forEach((el, idx) => {
      el.classList.toggle("kb", idx === next);
      el.tabIndex = idx === next ? 0 : -1;
    });
    const el = items[next];
    if (announce) drawerCount.textContent = toolById(el.dataset.tool).label + ", " + (next + 1) + " of " + items.length;
    if (scroll) {
      // Keep keyboard navigation inside the sheet, even when a landscape
      // keyboard leaves so little height that the whole sheet must scroll.
      const pane = getComputedStyle(drawerList).overflowY === "visible" ? drawerSheet : drawerList;
      const bounds = pane.getBoundingClientRect(), row = el.getBoundingClientRect();
      if (row.top < bounds.top) pane.scrollTop += row.top - bounds.top;
      else if (row.bottom > bounds.bottom) pane.scrollTop += row.bottom - bounds.bottom;
    }
    if (focusItem) el.focus({ preventScroll: true });
  }

  function syncDrawerBrowse() {
    if (site) return;
    const web = state.standalone && /^https?:$/.test(window.location.protocol);
    drawerBrowse.href = directoryBuild ? FALLBACK_ORIGIN + "/claude/home" : web ? "/tools" : `${FALLBACK_ORIGIN}/`;
    if (web) {
      drawerBrowse.removeAttribute("target");
      drawerBrowse.removeAttribute("rel");
    } else {
      drawerBrowse.target = "_blank";
      drawerBrowse.rel = "noopener";
    }
  }

  function drawerFocusables() {
    return Array.from(
      drawerEl.querySelectorAll('a[href],button:not([disabled]),input,[tabindex]:not([tabindex="-1"])')
    ).filter((el) => el.tabIndex >= 0 && el.getClientRects().length);
  }

  // iOS keeps the layout viewport tall while the keyboard covers the search results.
  let fitFrame = 0;
  function scheduleFit() {
    if (!fitFrame) fitFrame = requestAnimationFrame(fitDrawer);
  }
  function cancelFit() {
    cancelAnimationFrame(fitFrame);
    fitFrame = 0;
  }
  function fitDrawer() {
    fitFrame = 0;
    const view = window.visualViewport;
    if (!view || view.scale !== 1 || view.height >= window.innerHeight - 1) {
      drawerEl.style.removeProperty("top");
      drawerEl.style.removeProperty("bottom");
      return;
    }
    const bottom = Math.max(0, window.innerHeight - view.height - view.offsetTop);
    drawerEl.style.top = `max(var(--safe-top, 0px), ${view.offsetTop}px)`;
    drawerEl.style.bottom = `max(var(--safe-bottom, 0px), ${bottom}px)`;
  }

  return {
    loadSearch,
    pendingSearch: () => searchPending,
    renderDrawerCats,
    syncDrawerCats,
    renderDrawerList,
    setDrawerKb,
    syncDrawerBrowse,
    drawerFocusables,
    fitDrawer,
    scheduleFit,
    cancelFit,
  };
}
