import { metric, offerPanelMetrics, control, reportError } from "../ui/metrics.js";
import { canCompile } from "../tools/capabilities.js";
import { downloadHint } from "../tools/studio.js";
import { TOOL_REGISTRY, startingTools, toolById, toolMatchesQuery } from "../tools/registry.js";
import { intentFor } from "../tools/intent.js";
import { workflowIntent } from "../tools/workflow-intent.js";
import { classifyIntent } from "../tools/intent-category.js";
import { el, button } from "../tools/controls.js";
import { assetBase } from "../tools/asset-base.js";
import { directoryBuild } from "../edition.js";
import { websiteIcon } from "../website.js";
import { listRecent as list, writeRecent as write, remember } from "./recent-tools.js";
export { remember };

// Keep the task and the deliverable together. Other tools already have
// action-oriented blurbs in the shared registry.
const featured = {
  voice: ["Make a voiceover from a script", "8 voices · WAV"],
  cutout: ["Remove a photo background", "Transparent PNG"],
  "clean-audio": ["Clean up a noisy recording", "WAV"],
  youtube: ["Search video captions", "TXT"],
  upscale: ["Enlarge a small photo", "PNG"],
  transcribe: ["Turn a recording into text", "TXT"],
  spreadsheet: ["Turn receipts into a spreadsheet", "Editable CSV"],
  redact: ["Hide private details before sharing", "Text, image or PDF"],
};

export function library(panel, choose, copy, capabilities, clearDownloads, modelReady) {
  panel.className = "library";
  const search = el("input");
  search.type = "search";
  search.placeholder = directoryBuild ? (!canCompile() ? "Try “clean contacts”" : "Try “receipts to CSV”") : "Search all " + TOOL_REGISTRY.length + " tools";
  search.setAttribute("aria-label", "Search ToolDrawer");
  const filters = el("div", "lib-filters");
  const results = el("div", "lib-results");
  const heading = el("h2", "", "What would you like to do?");
  const privacy = el("p", "", "No extra subscription. Choose files here to process them on your device.");
  if (!canCompile()) privacy.textContent = "This view blocks some local models. If a tool cannot run here, open it in your browser.";
  const status = el("span", "sr-only");
  status.setAttribute("role", "status");
  let filter = "All";
  let iconReported = false;
  for (const label of ["All", "Favorites", "Recent"]) {
    const tab = button(label, () => {
      if (filter !== label) search.value = "";
      metric("action_taken", "library_filter", {target:label.toLowerCase()});
      control("library.filter_" + label.toLowerCase());
      filter = label;
      draw();
    });
    filters.append(tab);
  }
  function draw() {
    for (const tab of filters.children) tab.setAttribute("aria-pressed", String(tab.textContent === filter));
    const q = search.value.trim();
    const intent = workflowIntent(q) || intentFor(q);
    const tools = filter === "All" ? (q ? TOOL_REGISTRY : startingTools) : list(filter.toLowerCase()).map(toolById);
    const words = q.toLowerCase().split(/\s+/);
    const matches = tools.filter(t => {
      if (!q || toolMatchesQuery(t, q, intent)) return true;
      const task = featured[t.id]?.join(" ").toLowerCase();
      return task && words.every(word => task.includes(word));
    });
    results.replaceChildren();
    const picks = !canCompile() ? ["clean-contacts", "redact", "compare-estimates"]
      : ["transcribe", "spreadsheet", "redact"];
    function section(name, rows) {
      if (!rows.length) return;
      results.append(el("h3", "", name));
      for (const tool of rows) {
        const row = el("div", "lib-row");
        const open = button("", () => {
          // Rank of the first pick after a search: 1-based among listed rows.
          if (pickRank && search.value.trim()) {
            const rank = [...results.querySelectorAll(".lib-open")].indexOf(open) + 1;
            if (Number.isInteger(rank) && rank > 0 && rank <= 1000) metric("action_taken", "tool_card", {tool:tool.id, rank});
            pickRank = false;
          }
          // Position among listed rows and how many were listed. Never the query.
          const rows = [...results.querySelectorAll(".lib-open")];
          control("library.open_tool", {tool:tool.id, index:rows.indexOf(open) + 1, count:rows.length});
          choose(tool.id);
        });
        open.className = "lib-open";
        const image = el("img");
        image.alt = "";
        image.loading = "lazy";
        image.decoding = "async";
        // Same flat icon set as the website; chat hosts load it from the site origin.
        image.src = assetBase + websiteIcon(tool.id);
        image.onerror = () => {
          image.hidden = true;
          // An event carries no error object. One report per library: a blocked
          // asset origin fails every icon at once.
          if (!iconReported) reportError("network", new Error("Tool icon failed to load"), {tool:tool.id, err_site:"tool_icon"});
          iconReported = true;
        };
        const label = el("span");
        const [task, output] = featured[tool.id] || [tool.blurb];
        label.append(el("strong", "", task), el("small", "", [tool.label, output].filter(Boolean).join(" · ")));
        const hint = modelReady(tool.id) ? "Model ready on this device" : downloadHint(tool);
        if (hint) label.append(el("small", "lib-size", hint));
        open.append(image, label);
        const star = button("★", () => {
          const ids = list("favorites");
          metric("action_taken", ids.includes(tool.id) ? "unfavorite" : "favorite", {tool:tool.id});
          control("library.favorite", {tool:tool.id, on:!ids.includes(tool.id)});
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
    if (directoryBuild && filter === "All" && !q) {
      section("Start here", picks.map(toolById).filter(Boolean));
      section("More tools", matches.filter(t => !picks.includes(t.id)));
    } else section(filter === "All" ? (q ? "Search results" : "Start here") : filter, matches);
    if (!matches.length) results.append(el("p", "", q ? "No matches. Try another word." :
      filter === "Favorites" ? "Select the star next to a tool to keep it here." : "Tools you open will appear here."));
    status.textContent = matches.length + " tools";
    results.scrollTop = 0;
  }
  let pickRank = false;
  search.oninput = () => { pickRank = true; draw(); };
  search.onchange = () => {
    const matches = parseInt(status.textContent, 10);
    if (!search.value.trim()) return;
    metric("action_taken", matches ? "search_hit" : "search_empty", {matches, intent: classifyIntent(search.value)});
    // Length and result count only, never the words.
    control("library.search", {chars:search.value.trim().length, count:Number.isFinite(matches) ? matches : 0});
  };
  search.onkeydown = e => {
    if (e.key === "Enter" && !e.isComposing) results.querySelector(".lib-open")?.click();
  };
  const settings = el("details");
  const details = el("pre");
  const report = button("Copy diagnostics", async () => {
    const copied = !!await copy(details.textContent);
    control("library.copy_diagnostics", {on:copied});
    report.textContent = copied ? "Copied" : "Select the text above to copy";
  });
  const clear = button("Clear recent tools", () => { write("recent", []); metric("action_taken", "recent_clear"); control("library.recent_clear"); draw(); });
  const storage = el("div");
  storage.setAttribute("role", "status");
  const remove = button("Clear downloads", async () => {
    control("library.clear_downloads");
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
    control("library.settings", {on:settings.open});
    if (settings.open) {
      details.textContent = capabilities();
      storage.textContent = "";
      navigator.storage?.estimate?.().then(({ usage }) => {
        if (!storage.textContent && Number.isFinite(usage)) storage.textContent = "Site storage · " + (usage / 1e6).toFixed(1) + " MB";
      }).catch(err => reportError("storage", err, { err_site: "storage_estimate" }));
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
