// Shared tool picker for the homepage, standalone apps and chat panels.
import { closest } from "./closest.js";
import { control, reportError } from "./metrics.js";
import { sheetOpened } from "./sheet-back.js";
import { assetBase } from "../tools/asset-base.js";
import { getIntentHelpers, loadIntentHelpers } from "./app-extras.js";
import { websiteArt, websiteIcon } from "../website-art.js";
import { directoryBuild } from "../edition.js";
import { categoryLabel, expandTitleMatches } from "../tools/categories.js";
import {
  categoriesFor,
  startingTools,
  toolById,
  toolInCategory,
  ensureCatalog,
  catalogReady,
  startingToolsCount,
  isWebsiteApp,
} from "../tools/registry.js";

// Used only when the page is opened from a non-web origin (file://, about:srcdoc).
export const FALLBACK_ORIGIN = "https://tooldrawer.app";

export const site = typeof __SITE_BUILD__ !== "undefined";

const BROWSE_WINDOW = 16;
const PAGE_STEP = 6;

export const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Only the active tool and visible drawer rows should request artwork.
export const toolIcon = id => {
  if (site && isWebsiteApp(id)) {
    return websiteArt(id, { lazy: true });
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
  const drawerClear = document.getElementById("drawerClear");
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
  // Warm search and the full catalog when the user reaches for the switcher.
  if (site && switchBtn) {
    for (const type of ["pointerenter", "focus"]) {
      switchBtn.addEventListener(type, () => {
        loadSearch();
        if (!catalogReady()) ensureCatalog().catch(err => reportError("network", err, { err_site: "lazy_chunk" }));
      }, { passive: true });
    }
  }

  let found;
  // "" when the list is ready, "loading" or "failed" while only this page's tool is known.
  let missing = "";
  let totalInView = 0;
  let renderedInView = 0;
  const rowCache = new Map();

  // Holds the sheet at its full size until the list arrives.
  function renderDrawerLoading() {
    missing = "loading";
    drawerList.ariaBusy = "true";
    drawerCats.innerHTML = '<i class="dr-cat dr-wait"></i>'.repeat(4);
    drawerList.innerHTML = '<div class="dr-list" aria-hidden="true">' + '<i class="dr-item dr-wait"></i>'.repeat(startingToolsCount()) + "</div>";
    drawerList.scrollTop = 0;
    drawerCount.textContent = "Loading tools";
  }

  function drawerLoaded(ok) {
    drawerList.ariaBusy = null;
    if (ok && !missing) return;
    missing = ok ? "" : "failed";
    if (site) document.getElementById("drawerSearch").placeholder = ok ? "Search " + startingToolsCount() + " tools" : "Search tools";
    renderDrawerCats();
  }

  function renderDrawerCats() {
    drawerCats.innerHTML = categoriesFor(startingTools, toolInCategory).map(
      (c, i) =>
        `<button type="button" class="dr-cat" data-cat="${escapeHtml(c.id)}" aria-pressed="${i === 0 ? "true" : "false"}" tabindex="${i === 0 ? "0" : "-1"}">${escapeHtml(
          c.label
        )}<span class="n"></span></button>`
    ).join("");
  }

  function syncDrawerCats() {
    const q = state.drawerQuery.trim();
    if (drawerClear) drawerClear.hidden = !state.drawerQuery;
    // Before both search and the catalog load, a typed request matches nothing, so Enter cannot open an unrelated tool.
    const helpers = catalogReady() ? getIntentHelpers() : null;
    found = helpers?.rankTools(state.drawerQuery, startingTools) ??
      { tools: startingTools, matched: q ? 0 : startingTools.length, message: "" };
    const clearHits = q && !found.message && found.matched > 0 ? found.tools.slice(0, found.matched) : null;
    drawerCats.querySelectorAll("button[data-cat]").forEach((b) => {
      const cat = b.dataset.cat;
      const active = cat === state.drawerCat;
      const count = clearHits
        ? clearHits.filter((t) => toolInCategory(t, cat)).length
        : startingTools.filter((t) => toolInCategory(t, cat)).length;
      const unit = clearHits ? (count === 1 ? "match" : "matches") : (count === 1 ? "tool" : "tools");
      b.setAttribute("aria-label", `${categoryLabel(cat)}, ${count} ${unit}`);
      b.setAttribute("aria-pressed", String(active));
      b.tabIndex = active ? 0 : -1;
      b.dataset.empty = String(Boolean(clearHits) && count === 0);
      b.querySelector(".n").textContent = count;
    });
  }

  function rowNode(t, i) {
    const active = t.id === state.activeTab;
    const here = site ? {} : chatRow(t.id);
    const spec = !site && (here.blocked ? "On the website" : `${here.size || t.size} download`);
    const key = t.id;
    let entry = rowCache.get(key);
    if (!entry || entry.spec !== spec) {
      const li = document.createElement("li");
      li.innerHTML = `<button type="button" class="dr-item" id="drawer-${escapeHtml(t.id)}" data-tool="${escapeHtml(t.id)}">
    <span class="dr-ico">${toolIcon(t.id)}</span>
    <span class="dr-tx">
      <span class="dr-name"><b>${escapeHtml(t.label)}</b>${spec ? `<em>${escapeHtml(spec)}</em>` : ""}</span>
      ${site ? "" : `<span class="dr-blurb">${escapeHtml(t.blurb || t.shortDesc || "")}</span>`}
    </span>
  </button>`;
      entry = { li, btn: li.firstElementChild || li.childNodes[0], spec };
      rowCache.set(key, entry);
    }
    entry.btn.dataset.i = String(i);
    if (active) entry.btn.setAttribute("aria-current", "true");
    else entry.btn.removeAttribute("aria-current");
    entry.btn.classList.remove("kb");
    entry.btn.tabIndex = -1;
    return entry.li;
  }

  function appendList(parent, tools, startIndex) {
    const ul = document.createElement("ul");
    ul.className = "dr-list";
    const frag = document.createDocumentFragment();
    for (let j = 0; j < tools.length; j++) frag.appendChild(rowNode(tools[j], startIndex + j));
    ul.appendChild(frag);
    parent.appendChild(ul);
  }

  function renderDrawerList({ keepScroll = false, preserveSelection = false } = {}) {
    if (missing === "loading") return;
    // Moving cached buttons into the fragment drops focus before replaceChildren.
    const active = document.activeElement;
    const focused = drawerList.contains(active) && document.hasFocus() ? active.dataset : null;
    const previousCount = renderedInView;
    const prevScroll = keepScroll ? drawerList.scrollTop : 0;
    const q = state.drawerQuery.trim();
    // A directory miss must not offer its only tool for a different job.
    const live = directoryBuild && found.message ? [] : found.tools.filter((t) => toolInCategory(t, state.drawerCat));
    // Only likely tools in the chosen category count as matches.
    const rawMatched = found.message ? [] : found.tools.slice(0, found.matched).filter((t) => toolInCategory(t, state.drawerCat));
    const matchedList = q && rawMatched.length ? expandTitleMatches(q, rawMatched, live) : rawMatched;
    const matched = matchedList.length;
    // A search that got a note is reported as a miss, so unmet demand still shows.
    state.drawerMatched = found.message ? 0 : matched;

    const hasClearSearch = Boolean(q && !found.message && matched > 0);
    const catMismatch = q && state.drawerCat !== "all" && !found.message && matched === 0 && found.matched > 0
      ? `No matches in ${categoryLabel(state.drawerCat)}.` : "";
    const frag = document.createDocumentFragment();

    if (found.message) {
      const hd = document.createElement("h3");
      hd.className = "dr-sec-hd";
      hd.textContent = found.message;
      frag.appendChild(hd);
    } else if (catMismatch) {
      const hint = document.createElement("div");
      hint.className = "dr-cat-hint";
      hint.innerHTML = `<span>${escapeHtml(catMismatch)}</span>` +
        `<button type="button" class="dr-more-inline" data-cat="all">Show ${found.matched} in All</button>`;
      frag.appendChild(hint);
    }

    totalInView = live.length;
    if (hasClearSearch) {
      const matchedSet = new Set(matchedList);
      const rest = live.filter((t) => !matchedSet.has(t));
      appendList(frag, matchedList, 0);
      renderedInView = matchedList.length;
      if (rest.length > 0 && !state.drawerShowAll) {
        const more = document.createElement("button");
        more.type = "button";
        more.className = "dr-more";
        more.dataset.showAll = "true";
        const scope = state.drawerCat === "all" ? "" : `${categoryLabel(state.drawerCat)} `;
        more.textContent = `Show ${rest.length} other ${scope}${rest.length === 1 ? "tool" : "tools"}`;
        frag.appendChild(more);
      } else if (rest.length > 0) {
        const sub = document.createElement("h3");
        sub.className = "dr-sec-hd dr-sec-sub";
        sub.textContent = "Other tools";
        frag.appendChild(sub);
        const cap = Math.min(rest.length, state.drawerWindow);
        appendList(frag, rest.slice(0, cap), matchedList.length);
        renderedInView = matchedList.length + cap;
        if (cap < rest.length) {
          const more = document.createElement("button");
          more.type = "button";
          more.className = "dr-more";
          more.dataset.moreRows = "true";
          more.textContent = `Show more (${renderedInView} of ${live.length})`;
          frag.appendChild(more);
        }
      }
    } else {
      const limit = live.length <= BROWSE_WINDOW ? live.length : Math.min(live.length, state.drawerWindow);
      appendList(frag, live.slice(0, limit), 0);
      renderedInView = limit;
      if (limit < live.length) {
        const more = document.createElement("button");
        more.type = "button";
        more.className = "dr-more";
        more.dataset.moreRows = "true";
        more.textContent = `Show more (${limit} of ${live.length})`;
        frag.appendChild(more);
      }
    }

    if (missing) {
      const note = document.createElement("div");
      note.className = "dr-failed";
      note.innerHTML = '<b>The other tools didn\u2019t load.</b>Check your connection, then load them again.<button type="button" data-retry-tools>Load tools again</button>';
      frag.appendChild(note);
    }

    drawerList.replaceChildren(frag);
    drawerList.scrollTop = prevScroll;

    const countLabel = hasClearSearch
      ? (matched === 1 ? "1 matching tool" : `${matched} matching tools`)
      : (live.length === 1 ? "1 tool" : `${live.length} tools`);
    drawerCount.textContent = missing ? "The other tools didn\u2019t load." : catMismatch || [found.message, countLabel].filter(Boolean).join(" ");

    if (focused) {
      const row = rowCache.get(focused.tool)?.btn;
      if (row && drawerList.contains(row))
        return setDrawerKb(Number(row.dataset.i), { focusItem: true, scroll: !keepScroll });
      if ((focused.showAll || focused.moreRows) && renderedInView > previousCount)
        return setDrawerKb(previousCount, { focusItem: true });
      if (focused.cat && matched) return setDrawerKb(0, { focusItem: true });
      document.getElementById("drawerSearch").focus({ preventScroll: true });
    }
    // A refresh can follow an explicit arrow choice even with no matches.
    const chosen = preserveSelection && state.drawerKb >= 0;
    setDrawerKb(state.drawerKb, { scroll: false });
    if (!matched && !chosen) {
      // Nothing to suggest, so Enter opens nothing until a row is chosen.
      drawerList.querySelector(".kb")?.classList.remove("kb");
      state.drawerKb = -1;
    }
  }

  function hasMoreBrowseRows() {
    const q = state.drawerQuery.trim();
    const hasClearSearch = Boolean(q && !found?.message && state.drawerMatched > 0);
    if (hasClearSearch && !state.drawerShowAll) return false;
    return renderedInView < totalInView;
  }

  function expandWindow(minNeeded = state.drawerWindow + BROWSE_WINDOW) {
    if (!hasMoreBrowseRows()) return false;
    state.drawerWindow = Math.max(state.drawerWindow + BROWSE_WINDOW, minNeeded);
    renderDrawerList({ keepScroll: true, preserveSelection: true });
    return true;
  }

  function setDrawerKb(i, { focusItem = false, scroll = true, announce = false } = {}) {
    let items = drawerList.querySelectorAll("button.dr-item[data-tool]");
    if (i >= items.length && hasMoreBrowseRows()) {
      expandWindow(i + BROWSE_WINDOW);
      items = drawerList.querySelectorAll("button.dr-item[data-tool]");
    }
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
    const path = directoryBuild ? FALLBACK_ORIGIN + "/claude/home" : web ? "/tools" : `${FALLBACK_ORIGIN}/`;
    drawerBrowse.href = path + (state.browserQuery || "");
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
    renderDrawerLoading,
    drawerLoaded,
    syncDrawerCats,
    renderDrawerList,
    setDrawerKb,
    expandWindow,
    hasMoreBrowseRows,
    totalInView: () => totalInView,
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
  const drawerClear = document.getElementById("drawerClear");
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
    loadSearch, pendingSearch, renderDrawerCats, renderDrawerLoading, drawerLoaded, syncDrawerCats, renderDrawerList, setDrawerKb,
    expandWindow, hasMoreBrowseRows, totalInView, syncDrawerBrowse, drawerFocusables, fitDrawer, scheduleFit, cancelFit,
  } = createDrawerView(state, chatRow);

  let catalogPending = null;
  let enterVersion = 0;
  let sheetClosed;

  function openDrawer(opener = document.activeElement) {
    if (state.drawerOpen || state.modalOpen || !drawerEl) return;
    state.drawerOpen = true;
    onToggle?.(true);
    loadSearch();
    state.drawerLastFocus = opener;
    state.drawerQuery = "";
    state.drawerCat = "all";
    state.drawerShowAll = false;
    drawerSearch.value = "";
    showTools();
    sheetClosed = sheetOpened(() => closeDrawer());
    syncDrawerBrowse();
    const opened = enterVersion;
    tick(() => state.drawerOpen && opened === enterVersion);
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

  // Also runs again from Load tools again, so it keeps what was typed.
  function showTools() {
    const populate = () => {
      if (!state.drawerOpen) return;
      if (!drawerCats.childElementCount) renderDrawerCats();
      const activeIndex = Math.max(0, startingTools.findIndex((t) => t.id === state.activeTab));
      state.drawerKb = state.drawerQuery.trim() ? 0 : activeIndex;
      state.drawerWindow = Math.max(BROWSE_WINDOW, activeIndex + 4);
      syncDrawerCats();
      renderDrawerList();
      // Home has no current tool. Keep a Tab stop without preselecting a result.
      if (state.activeTab === null && !state.drawerQuery.trim()) {
        drawerList.querySelector(".kb")?.classList.remove("kb");
        state.drawerKb = -1;
      }
      // The sheet holds the focus while the list loads. Hand it to the current tool.
      const waiting = document.activeElement === drawerSheet || !drawerEl.contains(document.activeElement);
      if (!state.drawerQuery.trim() && !finePointer() && waiting) {
        (drawerList.querySelector('[aria-current="true"]') || drawerSheet).focus({ preventScroll: true });
      }
    };
    if (catalogReady()) {
      drawerLoaded(true);
      populate();
    } else {
      // Keep the query editable while the catalog loads, even on a retry.
      renderDrawerLoading();
      const loaded = (ok) => {
        drawerLoaded(ok);
        populate();
      };
      // Keys must wait for the full list to render, even if ranking loads first.
      // Without the full catalog, the public directory may still name every tool.
      const pending = ensureCatalog().then(() => loaded(true), () => loaded(startingTools.length >= startingToolsCount()));
      catalogPending = pending;
      pending.then(() => {
        if (catalogPending === pending) catalogPending = null;
      });
    }
  }

  function closeDrawer({ restoreFocus = true, focusSwitcher = false, keepStep = false } = {}) {
    if (!state.drawerOpen) return;
    state.drawerOpen = false;
    enterVersion++;
    onToggle?.(false);
    sheetClosed?.({ keepStep });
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

  function selectCategory(catId, { focusChip = false } = {}) {
    if (catId === state.drawerCat) return;
    enterVersion++;
    const chips = [...drawerCats.querySelectorAll("button[data-cat]")];
    const chip = chips.find((b) => b.dataset.cat === catId);
    if (chip) control("app.drawer_category", { index: chips.indexOf(chip) });
    tick();
    state.drawerCat = catId;
    state.drawerShowAll = false;
    state.drawerWindow = BROWSE_WINDOW;
    state.drawerKb = 0;
    syncDrawerCats();
    renderDrawerList();
    if (chip) {
      chip.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      if (focusChip) chip.focus({ preventScroll: true });
    }
  }

  function setupDrawer() {
    if (!drawerEl || !switchBtn) return;
    if (typeof __SITE_BUILD__ !== "undefined") {
      drawerEl.querySelector(".dr-esc")?.remove();
      drawerEl.querySelector(".dr-ft")?.remove();
      drawerSearch.placeholder = "Search " + startingToolsCount() + " tools";
    }
    drawerSheet.tabIndex = -1;
    if (catalogReady()) renderDrawerCats();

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
    if (site) drawerSearch.addEventListener("blur", () => { enterVersion++; });
    drawerSearch.addEventListener("input", () => {
      enterVersion++;
      state.drawerQuery = drawerSearch.value;
      state.drawerShowAll = false;
      state.drawerWindow = BROWSE_WINDOW;
      loadSearch();
      state.drawerKb = 0;
      syncDrawerCats();
      renderDrawerList();
    });

    drawerClear?.addEventListener("click", () => {
      enterVersion++;
      drawerSearch.value = "";
      state.drawerQuery = "";
      state.drawerShowAll = false;
      state.drawerWindow = BROWSE_WINDOW;
      state.drawerKb = 0;
      syncDrawerCats();
      renderDrawerList();
      drawerSearch.focus({ preventScroll: true });
    });

    drawerList.addEventListener("scroll", () => {
      // Tabbing to Show more scrolls it into view. Let the user activate it.
      if (!hasMoreBrowseRows() || document.activeElement?.dataset?.moreRows) return;
      if (drawerList.scrollTop + drawerList.clientHeight >= drawerList.scrollHeight - 160) {
        expandWindow();
      }
    }, { passive: true });

    drawerCats.addEventListener("keydown", (e) => {
      const chip = closest(e.target, "button[data-cat]");
      if (!chip || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      const chips = [...drawerCats.querySelectorAll("button[data-cat]")];
      const idx = chips.indexOf(chip);
      const next =
        e.key === "Home" ? 0
          : e.key === "End" ? chips.length - 1
            : (idx + (e.key === "ArrowRight" ? 1 : -1) + chips.length) % chips.length;
      if (chips[next]) selectCategory(chips[next].dataset.cat, { focusChip: true });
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
      if (closest(e.target, "[data-show-all]")) {
        state.drawerShowAll = true;
        renderDrawerList({ keepScroll: true });
        return;
      }
      if (closest(e.target, "[data-retry-tools]")) {
        control("app.drawer_retry");
        drawerSheet.focus({ preventScroll: true });
        showTools();
        return;
      }
      if (closest(e.target, "[data-more-rows]")) {
        expandWindow();
        return;
      }
      const cat = closest(e.target, "button[data-cat]");
      if (cat) {
        selectCategory(cat.dataset.cat);
        return;
      }
      if (drawerSearchBox.contains(e.target) && e.target !== drawerSearch && !closest(e.target, "button")) {
        drawerSearch.focus({ preventScroll: true });
      }
    });

    drawerList.addEventListener("focusin", (e) => {
      // A programmatic move already positioned the row or deliberately kept scroll.
      if (e.target.matches("button[data-tool]") && !e.target.classList.contains("kb"))
        setDrawerKb(Number(e.target.dataset.i));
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
      async (e) => {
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
          const move = e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "PageDown" || e.key === "PageUp";
          // Extending the query selection must not choose a tool for Enter.
          if (site && e.target === drawerSearch && e.shiftKey && move) return;
          // Wait for the intended row before moving or activating. Editing,
          // closing the drawer or leaving search cancels the pending key.
          const wrap = e.shiftKey && e.key === "Tab";
          if (e.target === drawerSearch && (e.key === "Enter" || (site && (move || wrap)))) {
            const search = state.drawerQuery.trim() && pendingSearch();
            if (catalogPending || search) {
              e.preventDefault();
              e.stopPropagation();
              const version = enterVersion;
              await Promise.all([search, catalogPending]);
              if (version !== enterVersion || !state.drawerOpen || document.activeElement !== drawerSearch) return;
            }
          }
          if (move) {
            e.preventDefault();
            e.stopPropagation();
            const delta = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : e.key === "PageDown" ? PAGE_STEP : -PAGE_STEP;
            const enterList = e.key === "ArrowDown" && drawerCats.contains(e.target);
            setDrawerKb(enterList ? 0 : state.drawerKb + delta, {
              focusItem: e.target !== drawerSearch, announce: e.target === drawerSearch,
            });
            return;
          }
          if ((e.key === "Home" || e.key === "End") && e.target !== drawerSearch && !drawerCats.contains(e.target)) {
            e.preventDefault();
            e.stopPropagation();
            const target = e.key === "Home" ? 0 : Math.max(0, totalInView() - 1);
            setDrawerKb(target, { focusItem: true });
            return;
          }
          if (e.key === "Enter" && e.target === drawerSearch) {
            e.preventDefault();
            e.stopPropagation();
            drawerList.querySelector("button.dr-item.kb")?.click();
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

  return {
    setupDrawer, openDrawer, closeDrawer,
    renderDrawerList: options => renderDrawerList({ ...options, preserveSelection: true }),
  };
}
