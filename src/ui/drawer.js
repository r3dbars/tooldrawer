// Shared tool picker for the homepage, standalone apps and chat panels.
import { closest } from "./closest.js";
import { control } from "./metrics.js";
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

function createDrawerView(state, chatRow) {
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
    const here = site ? {} : chatRow(t.id);
    const spec = !site && (here.blocked ? "On the website" : [t.model, here.size || t.size].filter(Boolean).join(" \u00b7 "));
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


// The host decides whether choosing a row navigates or switches panels in place.
export function createDrawer(state, { chooseTool, canWriteUrl, tick, onToggle, onSearch, chatRow }) {
  const switchBtn = document.getElementById("toolSwitch");
  const drawerEl = document.getElementById("toolDrawer");
  const drawerSheet = document.getElementById("drawerSheet");
  const drawerSearch = document.getElementById("drawerSearch");
  const drawerSearchBox = document.getElementById("drawerSearchBox");
  const drawerCats = document.getElementById("drawerCats");
  const drawerList = document.getElementById("drawerList");
  const drawerBrowse = document.getElementById("drawerBrowse");
  function isTextEntry(el) {
    if (!el || !el.tagName) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName;
    if (tag === "TEXTAREA" || tag === "SELECT") return true;
    if (tag !== "INPUT") return false;
    return !["button", "checkbox", "radio", "range", "submit", "reset", "file", "color", "image"].includes(
      (el.type || "").toLowerCase()
    );
  }

  function finePointer() {
    return Boolean(window.matchMedia?.("(hover: hover) and (pointer: fine)").matches);
  }

  const {
    loadSearch, pendingSearch, renderDrawerCats, syncDrawerCats, renderDrawerList, setDrawerKb,
    syncDrawerBrowse, drawerFocusables, fitDrawer, scheduleFit, cancelFit,
  } = createDrawerView(state, chatRow);

  function openDrawer(opener = document.activeElement) {
    if (state.drawerOpen || state.modalOpen || !drawerEl) return;
    state.drawerOpen = true;
    onToggle?.(true);
    loadSearch();
    state.drawerLastFocus = opener;
    state.drawerQuery = "";
    state.drawerCat = "all";
    drawerSearch.value = "";
    state.drawerKb = Math.max(0, startingTools.findIndex((t) => t.id === state.activeTab));
    syncDrawerCats();
    renderDrawerList();
    // Home has no current tool. Keep a Tab stop without preselecting a result.
    if (state.activeTab === null) {
      drawerList.querySelector(".kb")?.classList.remove("kb");
      state.drawerKb = -1;
    }
    syncDrawerBrowse();
    tick(true);
    drawerEl.hidden = false;
    drawerEl.inert = false;
    fitDrawer();
    window.visualViewport?.addEventListener("resize", scheduleFit);
    window.visualViewport?.addEventListener("scroll", scheduleFit);
    document.body.classList.add("modal-open");
    switchBtn?.setAttribute("aria-expanded", "true");
    requestAnimationFrame(() => {
      if (!state.drawerOpen) return;
      drawerEl.classList.add("open");
      // An immediate tap or keyboard shortcut may already have moved focus.
      if (drawerEl.contains(document.activeElement)) return;
      if (state.drawerKb >= 0) setDrawerKb(state.drawerKb);
      if (finePointer()) {
        drawerSearch.focus({ preventScroll: true });
      } else {
        // Touch: focus the active row so the on-screen keyboard stays down.
        (drawerList.querySelector('[aria-current="true"]') || drawerSheet).focus({ preventScroll: true });
      }
    });
  }

  function closeDrawer({ restoreFocus = true, focusSwitcher = false } = {}) {
    if (!state.drawerOpen) return;
    state.drawerOpen = false;
    onToggle?.(false);
    drawerEl.inert = true;
    window.visualViewport?.removeEventListener("resize", scheduleFit);
    window.visualViewport?.removeEventListener("scroll", scheduleFit);
    cancelFit();
    drawerEl.classList.remove("open");
    if (!state.modalOpen) document.body.classList.remove("modal-open");
    switchBtn?.setAttribute("aria-expanded", "false");
    const done = () => {
      if (!state.drawerOpen) drawerEl.hidden = true;
    };
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce) done();
    else setTimeout(done, 200);
    if (window.location.hash === "#drawer" && canWriteUrl()) {
      try {
        history.replaceState(history.state, "", window.location.pathname + window.location.search);
      } catch {
        // ignore
      }
    }
    const prev = state.drawerLastFocus;
    state.drawerLastFocus = null;
    if (!restoreFocus) return;
    if (!focusSwitcher && prev?.isConnected && prev !== document.body) {
      prev.focus({ preventScroll: true });
      if (document.activeElement === prev) return;
    }
    switchBtn.focus({ preventScroll: true });
  }

  function setupDrawer() {
    if (!drawerEl || !switchBtn) return;
    if (typeof __SITE_BUILD__ !== "undefined") {
      drawerEl.querySelector(".dr-esc")?.remove();
      drawerEl.querySelector(".dr-ft")?.remove();
      drawerSearch.placeholder = "Search " + startingTools.length + " tools";
    }
    drawerSheet.tabIndex = -1;
    renderDrawerCats();

    if (!site) drawerBrowse.addEventListener("click", () => control("app.drawer_browse"));

    // The header tags this button as extras.tool_switch; don't count the press twice.
    switchBtn.addEventListener("click", (event) => {
      if (switchBtn.href) {
        if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
      }
      if (state.drawerOpen) closeDrawer();
      else openDrawer(switchBtn);
    });

    if (onSearch) drawerSearch.addEventListener("change", onSearch);
    drawerSearch.addEventListener("input", () => {
      state.drawerQuery = drawerSearch.value;
      loadSearch();
      state.drawerKb = 0;
      syncDrawerCats();
      renderDrawerList();
    });

    drawerEl.addEventListener("click", (e) => {
      if (e.target === drawerEl || closest(e.target, "[data-close-drawer]")) {
        control("app.drawer_close");
        closeDrawer();
        return;
      }
      const item = closest(e.target, "button.dr-item[data-tool]");
      if (item) {
        // Row position and list size only. Enter in search reaches here too.
        if (state.activeTab !== null) control("app.drawer_tool", { tool: item.dataset.tool, index: Number(item.dataset.i),
          count: drawerList.querySelectorAll("button.dr-item[data-tool]").length });
        chooseTool(item.dataset.tool);
        return;
      }
      const cat = closest(e.target, "button[data-cat]");
      if (cat) {
        if (cat.dataset.cat !== state.drawerCat) {
          control("app.drawer_category", { index: [...drawerCats.querySelectorAll("button[data-cat]")].indexOf(cat) });
          tick(true);
          state.drawerCat = cat.dataset.cat;
          state.drawerKb = 0;
          syncDrawerCats();
          renderDrawerList();
        }
        return;
      }
      if (drawerSearchBox.contains(e.target) && e.target !== drawerSearch) {
        drawerSearch.focus({ preventScroll: true });
      }
    });

    drawerList.addEventListener("focusin", (e) => {
      if (e.target.matches("button[data-tool]")) setDrawerKb(Number(e.target.dataset.i));
    });

    drawerList.addEventListener("pointermove", (e) => {
      if (e.pointerType !== "mouse" || drawerList.contains(document.activeElement)) return;
      const item = closest(e.target, "button.dr-item[data-tool]");
      if (!item) return;
      const i = Number(item.dataset.i);
      if (i !== state.drawerKb) setDrawerKb(i, { scroll: false });
    });

    document.addEventListener(
      "keydown",
      (e) => {
        if (e.isComposing || e.keyCode === 229 || document.querySelector("dialog[open]")) return;
        const isK =
          (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === "k" || e.key === "K");

        if (state.drawerOpen) {
          if (e.key === "Escape" || isK) {
            e.preventDefault();
            e.stopPropagation();
            control("app.drawer_close");
            closeDrawer();
            return;
          }
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            e.stopPropagation();
            setDrawerKb(state.drawerKb + (e.key === "ArrowDown" ? 1 : -1), {
              focusItem: e.target !== drawerSearch, announce: e.target === drawerSearch,
            });
            return;
          }
          if (e.key === "Enter" && e.target === drawerSearch) {
            e.preventDefault();
            e.stopPropagation();
            const open = () => drawerList.querySelector("button.dr-item.kb")?.click();
            const pending = pendingSearch();
            if (pending && state.drawerQuery.trim()) {
              const query = state.drawerQuery;
              pending.then(() => {
                if (state.drawerOpen && document.activeElement === drawerSearch && state.drawerQuery === query) open();
              });
            } else open();
            return;
          }
          if (e.key === "Tab") {
            const els = drawerFocusables();
            if (!els.length) return;
            const first = els[0];
            const last = els[els.length - 1];
            const inside = drawerEl.contains(document.activeElement) && document.activeElement !== drawerSheet;
            if (e.shiftKey && (document.activeElement === first || !inside)) {
              e.preventDefault();
              last.focus();
            } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
              e.preventDefault();
              first.focus();
            }
          }
          return;
        }

        if (!isK || state.modalOpen || e.repeat) return;
        if (isTextEntry(e.target)) return;
        e.preventDefault();
        e.stopPropagation();
        control("app.switcher_key", { on: true });
        openDrawer();
      },
      true
    );
  }

  return { setupDrawer, openDrawer, closeDrawer, renderDrawerList };
}
