import { canCompile } from "../tools/capabilities.js";
import { downloadHint } from "../tools/studio.js";
import { TOOL_REGISTRY, toolById, toolMatchesQuery } from "../tools/registry.js";
import { intentFor } from "../tools/intent.js";
import { workflowIntent } from "../tools/workflow-intent.js";
import { el, button } from "../tools/controls.js";
import { assetBase } from "../tools/examples.js";
import { directoryBuild } from "../edition.js";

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
  if (toolById(id)) write("recent", [id, ...list("recent").filter(x => x !== id)].slice(0, 5));
}

export function library(panel, choose, copy, capabilities, clearDownloads, modelReady) {
  panel.className = "library";
  const search = el("input");
  search.type = "search";
  search.placeholder = "Search tools or describe a task";
  search.setAttribute("aria-label", "Search ToolDrawer");
  const filters = el("div", "lib-filters");
  const results = el("div", "lib-results");
  const heading = el("h2", "", "What would you like to do?");
  const privacy = el("p", "", "Choose files inside a tool to keep processing on this device.");
  if (!canCompile()) privacy.textContent = "This view blocks some local models. Try Clean Contacts without a model download, or open the tool in a browser.";
  const status = el("span", "sr-only");
  status.setAttribute("role", "status");
  let filter = "All";
  for (const label of ["All", "Favorites", "Recent"]) {
    const tab = button(label, () => { filter = label; draw(); });
    filters.append(tab);
  }
  function draw() {
    for (const tab of filters.children) tab.setAttribute("aria-pressed", String(tab.textContent === filter));
    const q = search.value.trim();
    const intent = workflowIntent(q) || intentFor(q);
    const tools = filter === "All" ? TOOL_REGISTRY : list(filter.toLowerCase()).map(toolById);
    const matches = tools.filter(t => !q || toolMatchesQuery(t, q, intent));
    results.replaceChildren();
    const picks = canCompile() ? ["transcribe", "spreadsheet", "extract"] : ["clean-contacts", "redact", "compare-estimates"];
    function section(name, rows) {
      if (!rows.length) return;
      results.append(el("h3", "", name));
      for (const tool of rows) {
        const row = el("div", "lib-row");
        const open = button("", () => choose(tool.id));
        open.className = "lib-open";
        const image = el("img");
        image.alt = "";
        image.loading = "lazy";
        image.src = assetBase + "/art/" + (tool.art || tool.icon) + ".webp";
        image.onerror = () => image.hidden = true;
        const label = el("span");
        label.append(el("strong", "", tool.label), el("small", "", tool.blurb));
        const hint = modelReady(tool.id) ? "Model ready on this device" : downloadHint(tool);
        if (hint) label.append(el("small", "lib-size", hint));
        open.append(image, label);
        const star = button("★", () => {
          const ids = list("favorites");
          write("favorites", ids.includes(tool.id) ? ids.filter(id => id !== tool.id) : [...ids, tool.id]);
          const y = results.scrollTop;
          draw();
          results.scrollTop = y;
          (results.querySelector('[data-pin="' + tool.id + '"]') || search).focus({ preventScroll: true });
        });
        star.className = "lib-star";
        star.dataset.pin = tool.id;
        star.setAttribute("aria-label", "Favorite " + tool.label);
        star.setAttribute("aria-pressed", String(list("favorites").includes(tool.id)));
        row.append(open, star);
        results.append(row);
      }
    }
    if (filter === "All" && !q) {
      section("Start here", picks.map(toolById).filter(Boolean));
      section("More tools", matches.filter(t => !picks.includes(t.id)));
    } else section(filter, matches);
    if (!matches.length) results.append(el("p", "", q ? "No matches. Try another word." :
      filter === "Favorites" ? "Select the star next to a tool to keep it here." : "Tools you open will appear here."));
    status.textContent = matches.length + " tools";
    results.scrollTop = 0;
  }
  search.oninput = draw;
  search.onkeydown = e => {
    if (e.key === "Enter" && !e.isComposing) results.querySelector(".lib-open")?.click();
  };
  const settings = el("details");
  const details = el("pre");
  const report = button("Copy diagnostics", async () => {
    report.textContent = await copy(details.textContent) ? "Copied" : "Select the text above to copy";
  });
  const clear = button("Clear recent tools", () => { write("recent", []); draw(); });
  const storage = el("div");
  storage.setAttribute("role", "status");
  const remove = button("Clear downloads", async () => {
    const message = await clearDownloads(remove);
    if (message) storage.textContent = message;
    draw();
  });
  settings.append(el("summary", "", "Device & privacy"), details, report, clear,
    el("p", "", "Favorites and recent tools store only tool IDs. Models download on first use." +
      (directoryBuild ? "" : " Clearing downloads also discards unsaved Voice audio.")),
    storage, remove);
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
  return { onActivate: draw };
}
