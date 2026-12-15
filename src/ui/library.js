import { metric, offerPanelMetrics } from "../ui/metrics.js";
import { canCompile } from "../tools/capabilities.js";
import { downloadHint } from "../tools/studio.js";
import { TOOL_REGISTRY, toolById } from "../tools/registry.js";
import { intentFor } from "../tools/intent.js";
import { workflowIntent } from "../tools/workflow-intent.js";
import { classifyIntent } from "../tools/intent-category.js";
import { el, button } from "../tools/controls.js";
import { assetBase } from "../tools/examples.js";
import { directoryBuild } from "../edition.js";

// Keep the task and the deliverable together. Other tools already have
// action-oriented blurbs in the shared registry.
const featured = {
  voice: ["Make a voiceover from a script", "8 voices · WAV"],
  cutout: ["Remove a photo background", "Transparent PNG"],
  "clean-audio": ["Clean up a noisy recording", "WAV"],
  transcribe: ["Turn a recording into text", "TXT"],
  spreadsheet: ["Turn receipts into a spreadsheet", "Editable CSV"],
  redact: ["Hide private details before sharing", "Text, image or PDF"],
};

const prefix = directoryBuild ? "tooldrawer:focused:" : "tooldrawer:";
function read(key) {
  try {
    const ids = JSON.parse(localStorage.getItem(prefix + key));
    return Array.isArray(ids) ? [...new Set(ids.filter(id => typeof id === "string" && toolById(id)))] : [];
  } catch { return []; }
}
let favorites, recent;
function list(key) {
  return key === "favorites" ? favorites ??= read(key) : recent ??= read(key);
}
function write(key, ids) {
  if (key === "favorites") favorites = ids;
  else recent = ids;
  try { localStorage.setItem(prefix + key, JSON.stringify(ids)); } catch { /* Session only. */ }
}
export function remember(id) {
  // Standalone routes use the site catalog and never mount this panel.
  if (typeof __SITE_BUILD__ !== "undefined") return;
  const cur = list("recent");
  if (cur[0] === id || !toolById(id)) return;
  write("recent", [id, ...cur.filter(x => x !== id)].slice(0, 5));
}

export function library(panel, choose, copy, capabilities, clearDownloads, modelReady) {
  panel.className = "library";
  const search = el("input");
  search.type = "search";
  search.placeholder = !canCompile() ? "Try “clean contacts”" : directoryBuild ? "Try “receipts to CSV”" : "Try “make a voiceover”";
  search.setAttribute("aria-label", "Search ToolDrawer");
  const filters = el("div", "lib-filters");
  const results = el("div", "lib-results");
  const heading = el("h2", "", "What would you like to do?");
  const privacy = el("p", "", "No extra subscription. Choose files here to process them on your device.");
  if (!canCompile()) privacy.textContent = "This view blocks some local models. Try Clean Contacts without a model download, or open the tool in a browser.";
  const status = el("span", "sr-only");
  status.setAttribute("role", "status");
  let filter = "All", pickRank = false, matchCount = 0, firstOpen = null;
  const filterBtns = [];
  for (const label of ["All", "Favorites", "Recent"]) {
    const tab = button(label, () => {
      if (filter !== label) search.value = "";
      metric("action_taken", "library_filter", {target:label.toLowerCase()});
      filter = label;
      draw();
    });
    filters.append(tab);
    filterBtns.push({ label, tab, pressed: null });
  }
  const indexById = new Map();
  const allEntries = TOOL_REGISTRY.map(tool => {
    const entry = {
      tool,
      low: tool.label.toLowerCase(),
      hay: [tool.label, tool.title, tool.blurb, tool.shortDesc, tool.model, tool.category, ...(tool.tags || [])]
        .filter(Boolean).join(" ").toLowerCase(),
      task: featured[tool.id]?.join(" ").toLowerCase() || "",
    };
    indexById.set(tool.id, entry);
    return entry;
  });
  const pickIds = !canCompile() ? ["clean-contacts", "redact", "compare-estimates"]
    : directoryBuild ? ["transcribe", "spreadsheet", "redact"] : ["voice", "cutout", "clean-audio"];
  const pickEntries = pickIds.map(id => indexById.get(id)).filter(Boolean);
  const startHd = el("h3", "", "Start here");
  const moreHd = el("h3", "", "More tools");
  const filterHd = el("h3", "", "");
  const emptyEl = el("p", "", "");
  const visibleStars = new Map();
  let lastNodes = [];

  function ensureRow(entry) {
    if (entry.row) return entry;
    const tool = entry.tool;
    const row = el("div", "lib-row");
    const open = el("button", "lib-open");
    open.type = "button";
    open.onclick = () => {
      // Rank of the first pick after a search: 1-based among listed rows.
      if (pickRank && search.value.trim()) {
        const rank = entry.rank;
        if (Number.isInteger(rank) && rank > 0 && rank <= 1000) metric("action_taken", "tool_card", {tool:tool.id, rank});
        pickRank = false;
      }
      choose(tool.id);
    };
    const image = Object.assign(el("img"), { alt: "", loading: "lazy", decoding: "async", src: assetBase + "/art/grid/" + tool.id + ".webp" });
    image.onerror = () => image.hidden = true;
    const label = el("span");
    const [task, output] = featured[tool.id] || [tool.blurb];
    label.append(el("strong", "", task), el("small", "", [tool.label, output].filter(Boolean).join(" · ")));
    open.append(image, label);
    const star = el("button", "lib-star", "★");
    star.type = "button";
    star.onclick = () => {
      const ids = list("favorites");
      metric("action_taken", ids.includes(tool.id) ? "unfavorite" : "favorite", {tool:tool.id});
      write("favorites", ids.includes(tool.id) ? ids.filter(id => id !== tool.id) : [...ids, tool.id]);
      const y = results.scrollTop;
      draw(true);
      if (results.scrollTop !== y) results.scrollTop = y;
      (visibleStars.get(tool.id) || search).focus({ preventScroll: true });
    };
    star.dataset.pin = tool.id;
    star.setAttribute("aria-label", "Favorite " + tool.label);
    row.append(open, star);
    return Object.assign(entry, { row, open, label, star });
  }

  function matchesEntry(e, q, words, intent) {
    const t = e.tool;
    return q === t.id || q === t.mcpToolName || q === e.low || intent === t.id ||
      words.every(w => e.hay.includes(w)) || (!!e.task && words.every(w => e.task.includes(w)));
  }

  function draw(preserveScroll = false) {
    for (const fb of filterBtns) {
      const on = fb.label === filter;
      if (fb.pressed !== on) fb.tab.setAttribute("aria-pressed", String(fb.pressed = on));
    }
    const q = search.value.trim(), qLow = q.toLowerCase();
    const intent = q ? (workflowIntent(q) || intentFor(q)) : null;
    const words = q ? qLow.split(/\s+/) : null;
    const source = filter === "All" ? allEntries : list(filter.toLowerCase()).map(id => indexById.get(id)).filter(Boolean);
    const matches = !q ? source : source.filter(e => matchesEntry(e, qLow, words, intent));
    const favSet = new Set(list("favorites"));
    const nextNodes = [];
    visibleStars.clear();
    firstOpen = null;
    let rank = 0;

    function section(hd, rows) {
      if (!rows.length) return;
      nextNodes.push(hd);
      for (const r of rows) {
        const entry = ensureRow(r), tool = entry.tool;
        entry.rank = ++rank;
        firstOpen ??= entry.open;
        visibleStars.set(tool.id, entry.star);
        const hint = modelReady(tool.id) ? "Model ready on this device" : downloadHint(tool);
        if (hint !== entry.hintText) {
          entry.hintText = hint;
          if (hint) {
            if (!entry.hintEl) entry.label.append(entry.hintEl = el("small", "lib-size", hint));
            else entry.hintEl.textContent = hint;
          } else if (entry.hintEl) {
            entry.hintEl.remove();
            entry.hintEl = null;
          }
        }
        const pinned = favSet.has(tool.id);
        if (entry.pressed !== pinned) entry.star.setAttribute("aria-pressed", String(entry.pressed = pinned));
        nextNodes.push(entry.row);
      }
    }
    if (filter === "All" && !q) {
      section(startHd, pickEntries);
      section(moreHd, matches.filter(e => !pickIds.includes(e.tool.id)));
    } else {
      filterHd.textContent = filter;
      section(filterHd, matches);
    }
    if (!matches.length) {
      emptyEl.textContent = q ? "No matches. Try another word." :
        filter === "Favorites" ? "Select the star next to a tool to keep it here." : "Tools you open will appear here.";
      nextNodes.push(emptyEl);
    }
    let same = nextNodes.length === lastNodes.length;
    for (let i = 0; same && i < nextNodes.length; i++) if (nextNodes[i] !== lastNodes[i]) same = false;
    if (!same) {
      lastNodes = nextNodes;
      const frag = document.createDocumentFragment();
      frag.append(...nextNodes);
      results.replaceChildren(frag);
    }
    matchCount = matches.length;
    status.textContent = matchCount + " tools";
    if (!preserveScroll && results.scrollTop !== 0) results.scrollTop = 0;
  }
  search.oninput = () => { pickRank = true; draw(); };
  search.onchange = () => {
    if (search.value.trim()) metric("action_taken", matchCount ? "search_hit" : "search_empty", {matches: matchCount, intent: classifyIntent(search.value)});
  };
  search.onkeydown = e => {
    if (e.key === "Enter" && !e.isComposing) firstOpen?.click();
  };
  const settings = el("details");
  const details = el("pre");
  const report = button("Copy diagnostics", async () => {
    report.textContent = await copy(details.textContent) ? "Copied" : "Select the text above to copy";
  });
  const clear = button("Clear recent tools", () => { write("recent", []); metric("action_taken", "recent_clear"); draw(); });
  const storage = el("div");
  storage.setAttribute("role", "status");
  const remove = button("Clear downloads", async () => {
    const message = await clearDownloads(remove);
    if (message) storage.textContent = message;
    draw();
  });
  settings.append(el("summary", "", "Device & privacy"), details, report, clear,
    el("p", "", "Favorites and recent tools store only tool IDs. Models download on first use." +
      (directoryBuild ? "" : " Clearing downloads also discards unsaved Text to Speech audio.")),
    storage, remove);
  offerPanelMetrics(settings);
  settings.ontoggle = () => {
    if (settings.open) {
      details.textContent = capabilities();
      storage.textContent = "";
      navigator.storage?.estimate?.().then(({ usage }) => {
        if (!storage.textContent && Number.isFinite(usage)) storage.textContent = "Site storage · " + (usage / 1e6).toFixed(1) + " MB";
      }).catch(() => {});
      report.textContent = "Copy diagnostics";
    }
  };
  panel.append(heading, privacy, search, filters, results, status, settings);
  return { onActivate() {
    search.value = "";
    filter = "All";
    draw();
  } };
}
