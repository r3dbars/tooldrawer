// Progressive enhancement for /tools: job-first search, live category filters,
// and keyboard/touch grid navigation over the server-rendered tool links.
import { categoriesFor, categoryId, categoryLabel, expandTitleMatches, quickMatch, toolMatchesCategory } from "../../tools/categories.js";
import { classifyIntent } from "../../tools/intent-category.js";
import { isBareFilename } from "../../tools/search-filenames.js";
import { metric, reportError } from "../metrics.js";
import { rememberReturnTool, restoreToolFocus } from "../focus.js";

const noMatch = "No clear match for this request.";

const isTextEntry = (el) =>
  Boolean(el && (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "SELECT" ||
    (el.tagName === "INPUT" && !["button", "checkbox", "radio", "range", "submit", "reset", "file", "color", "image"].includes((el.type || "").toLowerCase()))));

export function installDirectory() {
  const grid = document.getElementById("tools");
  const search = document.getElementById("dirSearch");
  const searchBox = document.getElementById("dirSearchBox");
  const clearBtn = document.getElementById("dirClear");
  const catsEl = document.getElementById("dirCats");
  const noteEl = document.getElementById("dirNote");
  const statusEl = document.getElementById("dirStatus");
  const totalEl = document.getElementById("dirTotal");
  const moreEl = document.getElementById("dirMore");
  const moreBtn = moreEl?.querySelector("[data-dir-show-all]");
  if (!grid || !search) return;

  const controls = document.getElementById("dirControls");
  if (controls && typeof IntersectionObserver === "function") {
    // One pixel past the top edge is out of view only while the search is stuck there.
    new IntersectionObserver(([entry]) => controls.classList.toggle("is-stuck", entry.intersectionRatio < 1),
      { rootMargin: "-1px 0px 0px", threshold: 1 }).observe(controls);
  }

  const cards = [...grid.querySelectorAll("a.tool")];
  const catalog = cards.map((el, index) => ({
    el,
    id: el.dataset.tool || "",
    name: el.querySelector("h2")?.textContent?.trim() || "",
    tagline: el.querySelector("p")?.textContent?.trim() || "",
    category: categoryId(el.dataset.category),
    index,
  }));
  // The shared ranker only knows published tools. Match directory-only names
  // before and after it loads, without widening search in chat.
  const aliases = new Map();
  for (const item of catalog) {
    for (const alias of item.el.dataset.dirBeta?.split("|") ?? []) aliases.set(alias, item);
  }
  const catButtons = catsEl ? [...catsEl.querySelectorAll("button[data-dir-cat]")] : [];
  const baseCounts = new Map(categoriesFor(catalog).map((c) => [c.id, c.count]));

  let order = catalog;
  let activeCat = "all";
  let showAll = false;
  let intentMod = null;
  let intentPending = null;
  let lastMatched = catalog.length;
  let lastClearMatch = null;
  let lastQuery = "";
  let enterRevision = 0, queryRevision = 0, reportedRevision = -1;

  function loadIntent() {
    if (intentMod || intentPending) return intentPending;
    intentPending = import("../../tools/intent.js").then(
      (mod) => {
        intentMod = mod;
        intentPending = null;
        if (search.value.trim()) {
          // Ranking can replace the recovery button after someone tabs to it.
          const recovering = noteEl?.contains(document.activeElement);
          render();
          if (recovering) (noteEl.querySelector("button") || search).focus({ preventScroll: true });
        }
        return mod;
      },
      (err) => {
        intentPending = null;
        reportError("network", err, { err_site: "lazy_chunk" });
        return null;
      },
    );
    return intentPending;
  }

  for (const type of ["pointerenter", "focus"]) {
    search.addEventListener(type, () => { loadIntent(); }, { passive: true, once: true });
  }

  function syncCats(found, query) {
    const clearHits = query && !found.message && found.matched > 0 ? found.tools.slice(0, found.matched) : null;
    for (const btn of catButtons) {
      const id = btn.dataset.dirCat;
      const active = id === activeCat;
      const count = clearHits
        ? (id === "all" ? clearHits.length : clearHits.filter((t) => toolMatchesCategory(t, id)).length)
        : (baseCounts.get(id) ?? 0);
      btn.setAttribute("aria-pressed", String(active));
      btn.tabIndex = active ? 0 : -1;
      btn.dataset.empty = String(Boolean(clearHits) && count === 0);
      const badge = btn.querySelector(".dir-n");
      if (badge) badge.textContent = String(count);
    }
  }

  function setNote(text, actionLabel, onAction) {
    if (!noteEl) return;
    if (!text) {
      noteEl.hidden = true;
      noteEl.replaceChildren();
      return;
    }
    noteEl.hidden = false;
    noteEl.replaceChildren();
    const p = document.createElement("p");
    p.textContent = text;
    noteEl.append(p);
    if (actionLabel && onAction) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "dir-note-btn";
      btn.textContent = actionLabel;
      btn.addEventListener("click", onAction);
      noteEl.append(btn);
    }
  }

  function matches(query) {
    if (!query) return { tools: catalog, matched: catalog.length, message: "" };
    // Reversed titles like Text to Speech and Speech to Text share every word.
    // Match the actual title before the temporary keyword ranking.
    if (query.length <= 512) {
      const title = query.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
      const exact = catalog.find(item => item.name.toLowerCase() === title);
      if (exact) return { tools: [exact, ...catalog.filter(t => t !== exact)], matched: 1, message: "" };
      const hit = aliases.get(query.toLowerCase().replace(/[-_\s]+/g, " "));
      if (hit) return { tools: [hit, ...catalog.filter(t => t !== hit)], matched: 1, message: "" };
    }
    if (intentMod) return intentMod.rankTools(query, catalog);
    // Enter can open a quick match before the full ranker loads.
    // The quick matcher treats an empty set of searchable words as browsing.
    if (!/[a-z0-9]/i.test(query) || isBareFilename(query.slice(0, 512), catalog)) return { tools: catalog, matched: 0, message: noMatch };
    return quickMatch(query, catalog);
  }

  function render() {
    const query = search.value.trim();
    if (clearBtn) clearBtn.hidden = !search.value;
    const found = matches(query);

    syncCats(found, query);

    const inCat = found.tools.filter((t) => toolMatchesCategory(t, activeCat));
    const rawMatched = found.message
      ? []
      : found.tools.slice(0, found.matched).filter((t) => toolMatchesCategory(t, activeCat));
    const matchedInCat = query && rawMatched.length ? expandTitleMatches(query, rawMatched, inCat) : rawMatched;
    const hasClearMatches = Boolean(query && !found.message && matchedInCat.length > 0);
    lastMatched = hasClearMatches ? matchedInCat.length : 0;
    lastClearMatch = hasClearMatches ? matchedInCat[0] : null;
    lastQuery = query;

    // Reorder existing SSR links in place without recreating nodes or artwork.
    const visibleSet = new Set(hasClearMatches && !showAll ? matchedInCat : inCat);
    const ordered = hasClearMatches
      ? [...matchedInCat, ...inCat.filter((t) => !matchedInCat.includes(t))]
      : inCat;
    // Hiding or moving a focused link blurs it. The ranker can finish after
    // someone has already moved into the quick results.
    const focused = cards.includes(document.activeElement) ? document.activeElement : null;
    const next = [...ordered.filter(item => visibleSet.has(item)), ...catalog.filter(item => !visibleSet.has(item))];
    for (const item of catalog) {
      const hidden = !visibleSet.has(item);
      if (item.el.hidden !== hidden) item.el.hidden = hidden;
      item.el.classList.toggle("is-top", hasClearMatches && item === matchedInCat[0]);
    }
    // The initial server order is already correct. Repeated keystrokes that
    // keep the same ranking shouldn't detach images or disturb keyboard focus.
    if (next.some((item, index) => item !== order[index])) {
      const frag = document.createDocumentFragment();
      for (const { el } of next) frag.appendChild(el);
      grid.appendChild(frag);
      order = next;
    }
    if (focused && (focused.hidden || document.activeElement !== focused)) (focused.hidden ? visibleCards()[0] || search : focused).focus();

    // Honest notes & one-tap recovery when searching.
    if (query && !hasClearMatches) {
      if (activeCat !== "all" && !found.message && found.matched > 0) {
        setNote(
          `No matches in ${categoryLabel(activeCat)}.`,
          `Show ${found.matched} ${found.matched === 1 ? "match" : "matches"} in All`,
          () => {
            activeCat = "all";
            showAll = false;
            render();
            search.focus({ preventScroll: true });
          },
        );
      } else if (found.message || query.length >= 3) {
        setNote(
          found.message || noMatch,
          "Clear search",
          () => {
            search.value = "";
            showAll = false;
            render();
            search.focus({ preventScroll: true });
          },
        );
      } else {
        setNote("");
      }
    } else {
      setNote("");
    }

    // Collapsible overflow for non-matching tools during a matched search.
    const restCount = hasClearMatches ? inCat.length - matchedInCat.length : 0;
    if (moreEl && moreBtn) {
      if (hasClearMatches && !showAll && restCount > 0) {
        moreEl.hidden = false;
        const scope = activeCat === "all" ? "" : `${categoryLabel(activeCat)} `;
        moreBtn.textContent = `Show ${restCount} other ${scope}${restCount === 1 ? "tool" : "tools"}`;
      } else {
        moreEl.hidden = true;
      }
    }

    const shown = visibleSet.size;
    const summary = hasClearMatches
      ? (matchedInCat.length === 1 ? "1 matching tool" : `${matchedInCat.length} matching tools`)
      : activeCat === "all"
        ? (shown === 1 ? "1 tool" : `${shown} tools`)
        : `${shown} ${categoryLabel(activeCat)} ${shown === 1 ? "tool" : "tools"}`;
    if (totalEl && totalEl.textContent !== summary) totalEl.textContent = summary;
    if (statusEl) {
      statusEl.textContent = [query && !hasClearMatches ? (found.message || "") : "", summary].filter(Boolean).join(" ");
    }
  }

  function visibleCards() {
    return [...grid.querySelectorAll("a.tool:not([hidden])")];
  }

  search.addEventListener("blur", () => { enterRevision++; });
  search.addEventListener("input", () => {
    enterRevision++;
    queryRevision++;
    showAll = false;
    loadIntent();
    render();
  });

  // Enter opens the match without a change event, and leaving the field later can
  // still send one. Both come here, so each typed query is reported once.
  async function reportSearch() {
    const q = search.value.trim();
    if (!q) return;
    const revision = queryRevision, category = activeCat;
    // Enter can commit a query before the lazy ranker finds its first hit.
    // A quick hit can already navigate, so report that one synchronously.
    if (!lastMatched && intentPending &&
      (!await intentPending || revision !== queryRevision || category !== activeCat || lastQuery !== q)) return;
    if (reportedRevision === revision) return;
    reportedRevision = revision;
    metric("action_taken", lastMatched ? "search_hit" : "search_empty", {
      matches: lastMatched,
      intent: classifyIntent(q),
    });
  }

  search.addEventListener("change", reportSearch);

  search.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") {
      e.preventDefault();
      reportSearch(); // Before the match opens, because opening leaves the page.
      if (lastClearMatch) {
        lastClearMatch.el.click();
      } else if (intentPending && search.value.trim()) {
        const revision = ++enterRevision;
        intentPending.then(() => {
          if (revision === enterRevision && lastClearMatch) lastClearMatch.el.click();
        });
      }
      return;
    }
    if (e.key === "ArrowDown" && !e.shiftKey) {
      const first = visibleCards()[0];
      if (first) {
        e.preventDefault();
        first.focus();
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      if (search.value) {
        search.value = "";
        showAll = false;
        render();
      } else {
        search.blur();
      }
    }
  });

  clearBtn?.addEventListener("click", () => {
    search.value = "";
    showAll = false;
    render();
    search.focus({ preventScroll: true });
  });

  searchBox?.addEventListener("click", (e) => {
    if (e.target !== search && !e.target.closest("button")) search.focus({ preventScroll: true });
  });

  moreBtn?.addEventListener("click", () => {
    showAll = true;
    render();
    visibleCards()[lastMatched]?.focus();
  });

  catsEl?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-dir-cat]");
    if (!btn) return;
    if (btn.dataset.dirCat !== activeCat) {
      activeCat = btn.dataset.dirCat;
      showAll = false;
      render();
      btn.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  });

  catsEl?.addEventListener("keydown", (e) => {
    const btn = e.target.closest("button[data-dir-cat]");
    if (!btn || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const idx = catButtons.indexOf(btn);
    const next =
      e.key === "Home" ? 0
        : e.key === "End" ? catButtons.length - 1
          : (idx + (e.key === "ArrowRight" ? 1 : -1) + catButtons.length) % catButtons.length;
    const target = catButtons[next];
    if (!target) return;
    activeCat = target.dataset.dirCat;
    showAll = false;
    render();
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  });

  // Firefox may focus a partly visible card without clearing the sticky bar.
  // Honor the card's scroll margin for both Tab and the arrow keys.
  grid.addEventListener("focusin", ({ target }) => {
    if (target.matches("a.tool:focus-visible")) target.scrollIntoView({ block: "nearest", inline: "nearest" });
  });

  grid.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const card = e.target.closest("a.tool");
    if (!card) return;
    if (e.key === "Escape") {
      e.preventDefault();
      search.focus();
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
    const vis = visibleCards();
    const idx = vis.indexOf(card);
    if (idx < 0) return;
    let next = idx;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = Math.min(vis.length - 1, idx + 1);
    else if (e.key === "ArrowLeft") next = Math.max(0, idx - 1);
    else if (e.key === "ArrowUp") next = idx - 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = vis.length - 1;
    e.preventDefault();
    if (next < 0) {
      search.focus();
      return;
    }
    vis[next]?.focus();
  });

  document.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key !== "/" || document.querySelector("dialog[open]") || isTextEntry(e.target)) return;
    e.preventDefault();
    search.focus();
    search.select();
  });

  grid.addEventListener("click", (e) => {
    const link = e.target.closest("a.tool");
    if (!link) return;
    if (!e.defaultPrevented && !e.button && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
      rememberReturnTool(link.dataset.tool);
    }
    // Directory-only tools have no accepted tool label in the collector.
    if (link.dataset.dirBeta) return;
    const vis = visibleCards();
    const rank = vis.indexOf(link) + 1;
    const extra = lastQuery ? { tool: link.dataset.tool, rank, intent: classifyIntent(lastQuery) } : { tool: link.dataset.tool, rank };
    metric("action_taken", "tool_card", extra);
  });

  render();
  document.defaultView?.addEventListener("pageshow", event => restoreToolFocus(cards, { traversal: event.persisted }));
}
