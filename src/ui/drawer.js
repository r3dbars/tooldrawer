// Tool Drawer rendering: the category row, the result list, the keyboard row
// and the visual viewport fit. app.js owns opening, closing and choosing a
// tool; this module only draws what the shared state says.
import { reportError } from "./metrics.js";
import { assetBase } from "../tools/asset-base.js";
import { getIntentHelpers } from "./app-extras.js";
import { websiteApps, websiteIcon } from "../website.js";
import { directoryBuild } from "../edition.js";
import {
  TOOL_REGISTRY,
  TOOL_CATEGORIES,
  toolById,
  toolInCategory,
  toolMatchesQuery,
} from "../tools/registry.js";

// Used only when the page is opened from a non-web origin (file://, about:srcdoc).
export const FALLBACK_ORIGIN = "https://tooldrawer.app";

// Show the six featured apps until a search or an explicit request for all tools.
export const site = typeof __SITE_BUILD__ !== "undefined";
export const drawerTools = site ? Object.keys(websiteApps).map(toolById) : TOOL_REGISTRY;
export const drawerTool = id => drawerTools.find(t => t.id === id);

export const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Only the active tool and visible drawer rows should request artwork.
export const toolIcon = id => {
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

  let searchSite, searchPending, drawerMatches = drawerTools;
  function loadSearch() {
    if (typeof __SITE_BUILD__ === "undefined" || !state.loadSiteSearch || searchSite || searchPending) return;
    searchPending = state.loadSiteSearch().then(({ findTools }) => {
      searchSite = findTools;
    }).catch(err => { /* Offline: use registry search. */ reportError("network", err); }).then(() => {
      searchPending = null;
      if (state.drawerOpen && state.drawerQuery.trim()) {
        state.drawerKb = 0;
        syncDrawerCats();
        renderDrawerList();
      }
    });
  }
  // Warm search when the user reaches for the switcher; loadSearch no-ops until boot and once loaded or pending.
  if (typeof __SITE_BUILD__ !== "undefined" && switchBtn) {
    for (const type of ["pointerenter", "focus"]) switchBtn.addEventListener(type, () => loadSearch(), { passive: true });
  }

  function renderDrawerCats() {
    drawerCats.innerHTML = TOOL_CATEGORIES.filter(c => !site || c.id === "all" || drawerTools.some(t => t.category === c.id)).map(
      (c) =>
        `<button type="button" class="dr-cat" data-cat="${escapeHtml(c.id)}" aria-pressed="false">${escapeHtml(
          c.label
        )}<span class="n"></span></button>`
    ).join("");
  }

  function syncDrawerCats() {
    const q = state.drawerQuery.trim();
    let suggested = null;
    if (site && !q) drawerMatches = state.showAll ? TOOL_REGISTRY : drawerTools;
    else if (typeof __SITE_BUILD__ !== "undefined" && searchPending) drawerMatches = [];
    else if (typeof __SITE_BUILD__ !== "undefined" && searchSite) {
      const found = searchSite(q);
      drawerMatches = found.map(toolById).filter(Boolean);
      // The site ranking falls back to loose matches itself; show them as suggestions.
      if (found.suggested) suggested = drawerMatches;
    } else drawerMatches = TOOL_REGISTRY.filter(t => toolMatchesQuery(t, q, state.drawerIntent));
    const helpers = getIntentHelpers();
    state.suggestions = suggested ||
      (!site && !drawerMatches.length && helpers ? helpers.fallbackTools(q).map(drawerTool).filter(Boolean) : []);
    const all = state.suggestions.length ? state.suggestions : drawerMatches;
    drawerCats.querySelectorAll("button[data-cat]").forEach((b) => {
      const cat = b.dataset.cat;
      const n = all.filter((t) => toolInCategory(t, cat)).length;
      b.setAttribute("aria-pressed", cat === state.drawerCat ? "true" : "false");
      b.classList.toggle("zero", n === 0);
      const nEl = b.querySelector(".n");
      if (nEl) nEl.textContent = String(n);
    });
  }

  function liveRow(t, i) {
    const active = t.id === state.activeTab;
    const spec = [t.model, t.size].filter(Boolean).join(" \u00b7 ");
    return `<li><button type="button" class="dr-item" id="drawer-${escapeHtml(t.id)}" data-tool="${escapeHtml(
      t.id
    )}" data-i="${i}"${active ? ' aria-current="true"' : ""}>
    <span class="dr-ico">${toolIcon(t.id)}</span>
    <span class="dr-tx">
      <span class="dr-name"><b>${escapeHtml(t.label)}</b>${spec ? `<em>${escapeHtml(spec)}</em>` : ""}</span>
      <span class="dr-blurb">${escapeHtml(t.blurb || t.shortDesc || "")}</span>
    </span>
  </button></li>`;
  }

  function renderDrawerList() {
    const live = state.suggestions.length
      ? state.suggestions.filter(t => toolInCategory(t, state.drawerCat))
      : drawerMatches.filter(t => toolInCategory(t, state.drawerCat));

    drawerCount.textContent = live.length === 1 ? "1 tool" : live.length + " tools";
    let html = "";
    if (live.length) {
      html = (state.suggestions.length ? '<h3 class="dr-sec-hd">Suggested tools</h3>' : "") +
        `<ul class="dr-list">${live.map(liveRow).join("")}</ul>`;
    }
    if (typeof __SITE_BUILD__ !== "undefined" && searchPending && state.drawerQuery.trim()) html = '<p role="status">Searching…</p>';
    if (!html) {
      const q = state.drawerQuery.trim();
      html = `<div class="dr-empty">
      <b>${q ? `Nothing in the drawer for "${escapeHtml(q)}" yet` : "Nothing in this drawer yet"}</b>
      <span>Try voice, transcribe or photo.</span>
      <button type="button" class="hw-btn" data-drawer-reset>Show all tools</button>
    </div>`;
    }
    drawerList.innerHTML = html;
    drawerList.scrollTop = 0;
    setDrawerKb(state.drawerKb, { scroll: false });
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
